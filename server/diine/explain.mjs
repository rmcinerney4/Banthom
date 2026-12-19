// Optional AI-written explanation of a DIINE analysis, using Anthropic's Messages API.
// Off unless ANTHROPIC_API_KEY is set. The model sees only the evidence DIINE collected for the market
// (classification, evidence lines, ordinary explanations checked, numbers and numbered sources) and must
// cite those sources; nothing else is sent.
const env = process.env;
const BASE = (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
const MODEL = env.DIINE_LLM_MODEL || 'claude-sonnet-5-5';

export const llmConfigured = () => !!env.ANTHROPIC_API_KEY;

const SYSTEM = `You explain findings from DIINE, a prediction-market research tool, to a professional reader.
Rules:
- Use only the evidence in the user's JSON. Do not add facts, news, names or events that are not in it.
- Cite sources with their numbers in square brackets, e.g. [2], after each claim that uses them.
- Describe a research finding, never an accusation: do not say or imply that anyone traded on inside information, broke a rule or is identifiable. Wallets are pseudonymous addresses; never guess who controls them.
- The dimension scores are indices for ranking evidence. Never describe them, or anything else, as a probability or likelihood that anyone did something.
- Say which ordinary explanations were checked and how they came out, and what data is missing.
- 120–220 words, plain prose, no headings, no bullet points.`;

const cache = new Map();

export async function explainWithLLM(analysis) {
  if (!llmConfigured()) { const e = new Error('AI explanations are not configured on this server.'); e.status = 503; throw e; }
  const key = `${analysis.id}|${analysis.analyzedAt}`;
  if (cache.has(key)) return cache.get(key);
  const f = analysis.finding;
  const ex = f.pick ? analysis.analysis[f.pick] : null;
  const lines = (o) => Object.values(o || {}).filter((l) => l.available).map((l) => ({ check: l.label, strength: l.strength, detail: l.text }));
  const evidence = {
    market: { venue: analysis.venue, id: analysis.ticker, question: analysis.row ? `${analysis.row.eventTitle}${analysis.row.multi ? `: ${analysis.row.label}` : ''}` : analysis.ticker, yesPriceCents: f.mid },
    classification: f.classLabel, pattern: f.patternLabel, headline: f.headline, rulesSummary: f.summary,
    dimensions: { ...f.dims, note: 'Indices from 0 to 100 for ranking evidence; not probabilities.' },
    analyzedAt: new Date(analysis.analyzedAt).toISOString(),
    evidenceLines: ex ? lines(ex.lines) : [], ordinaryExplanationsChecked: ex ? lines(ex.fp) : [],
    marketState: f.state, risks: f.risks, pricingCheck: analysis.pricing ? analysis.pricing.text : null,
    sources: analysis.sources.map((s) => ({ n: s.n, source: s.label, fetchedAt: new Date(s.fetchedAt).toISOString() })),
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 700, system: SYSTEM, messages: [{ role: 'user', content: `Evidence (JSON):\n${JSON.stringify(evidence)}` }] }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) { const e = new Error(`The AI service answered ${res.status}${body && body.error ? `: ${body.error.message}` : ''}`); e.status = 502; throw e; }
    const text = ((body && body.content) || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
    const out = { text, model: body.model || MODEL, generatedAt: Date.now(), sources: evidence.sources };
    cache.set(key, out);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return out;
  } finally {
    clearTimeout(timer);
  }
}
