// The research assistant: questions about DIINE's own record, answered from the record. By default it
// recognizes the question and answers with figures pulled from the database, citing the decisions,
// reports and investigations they come from; it never states a figure it did not read. An optional
// conversational mode uses Claude with the same lookups as tools; it is off unless the owner sets both
// ANTHROPIC_API_KEY and DIINE_LAB_LLM=on, because each question then costs API usage.
import { round } from '../research/math.mjs';
import { RULES, ruleText } from './models.mjs';

const env = process.env;
const BASE = (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
const MODEL = env.DIINE_LLM_MODEL || 'claude-sonnet-5-5';
export const llmEnabled = () => !!env.ANTHROPIC_API_KEY && /^(on|1|true|yes)$/i.test(env.DIINE_LAB_LLM || '');

const pct = (x, d = 1) => (x == null ? '—' : `${x < 0 ? '−' : ''}${Math.abs(round(x * 100, d))}%`);
const usd = (x) => `${x < 0 ? '−' : ''}$${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ci = (m) => (m && m.lo != null ? ` (90% interval ${pct(m.lo)} to ${pct(m.hi)})` : '');
// Lower case, thousands separators dropped ("$94,500" → "$94500") so numbers match titles.
export const norm = (t) => String(t || '').toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/[^a-z0-9 .$%-]/g, ' ');
const STOP = new Set('why did you do does the a an of on in for to is it this that what which recommend recommended pick buy market markets about tell me explain your yes no will be'.split(' '));

export function parseRule(text, { categories = [] } = {}) {
  const t = String(text || '').toLowerCase();
  let m;
  const num = (w) => ({ one: 1, two: 2, three: 3, four: 4, five: 5 }[w] ?? Number(w));
  for (const c of categories) if (c && new RegExp(`\\b(skip|avoid|exclude|no|without)\\b[^.]*\\b${c.toLowerCase().replace(/[^a-z0-9 ]/g, '.')}\\b`).test(t)) return { template: 'category_exclude', params: { category: c } };
  if ((m = /(long ?shots?|below|under|less than|cheaper than)\D{0,12}(\d{1,2})\s*(¢|c\b|cents?)/.exec(t))) return { template: 'extreme_price', params: { min: Number(m[2]) } };
  if ((m = /(clos\w*|resolv\w*|lock\w*|last\w*)\D{0,30}(more than|over|beyond|longer than)\s*(\d+)\s*(day|week|month)/.exec(t))) return { template: 'long_lockup', params: { hours: Number(m[3]) * (m[4] === 'day' ? 24 : m[4] === 'week' ? 168 : 720) } };
  if ((m = /(require|need|at least|minimum of)\s*(\d|one|two|three|four|five)\s*(independent )?(famil|signal|source|line)/.exec(t))) return { template: 'min_families', params: { n: num(m[2]) } };
  if ((m = /(depth|liquidity|book)\D{0,30}(below|under|less than)\s*\$?\s*(\d[\d,]*)/.exec(t)) || (m = /(less than|under)\s*\$?\s*(\d[\d,]*)\D{0,20}(depth|liquidity|offered)/.exec(t))) return { template: 'thin_depth', params: { usd: Number(String(m[3] && /\d/.test(m[3]) ? m[3] : m[2]).replace(/,/g, '')) } };
  if (/recycled|old news|stale news/.test(t)) return { template: 'recycled_news', params: {} };
  if (/single (source|outlet)|one (source|outlet)/.test(t)) return { template: 'single_source_news', params: {} };
  if ((m = /already moved\D{0,10}(\d+)?/.exec(t))) return { template: 'already_moved', params: { cents: m[1] ? Number(m[1]) : 5 } };
  if (/already (reacted|priced)|priced[- ]in/.test(t)) return { template: 'news_reacted', params: {} };
  if (/contradict|disagree|evidence against/.test(t)) return { template: 'contradiction', params: {} };
  if (/ambiguous|unclear (rules|resolution|wording)/.test(t)) return { template: 'resolution_medium', params: {} };
  if ((m = /edge\D{0,20}(at least|above|over|of)\s*(\d+)/.exec(t))) return { template: 'min_edge', params: { cents: Number(m[2]) } };
  if ((m = /(skip|avoid|exclude|without)\D{0,12}(official.facts|ladder.curve|crypto.model|cross.venue|calibration|smart.money|news)/.exec(t))) return { template: 'engine_exclude', params: { engine: m[2].replace(/\W/, '-') } };
  return null;
}

const INTENTS = [
  ['why', /\bwhy\b[^?]*\b(recommend|pick|buy|like|choose|flag|publish|suggest)|\bwhat('s| is) the (case|thesis)\b/i],
  ['change', /change your mind|what would (make|change)|invalidat|prove you wrong|what could go wrong/i],
  ['lost', /\b(lose|lost|losing|loss|losses|down)\b[^?]*\b(money|yesterday|today|week)\b|\bwhy\b[^?]*\b(loss|lose|lost)\b/i],
  ['learned', /\blearn(ed|t|ing)?\b|\bwhat('s| has| is) (new|changed)\b|\bdiscover/i],
  ['weakness', /\bweak(ness|est|nesses)?\b|\bworst at\b|\bblind spot|\brecurring mistake|\bbiggest mistake/i],
  ['best', /\bbest\b[^?]*\b(strategy|engine|model|approach)|\bperforming (best|well)|\bwhich (strategy|engine)\b|\bwhat works\b/i],
  ['accurate', /\b(more|less) accurate\b|\bgetting (better|worse)\b|\bimprov(ing|ed|ement)\b|\baccuracy\b|\bcalibrat/i],
  ['missed', /\bmiss(ed|ing)? (opportunit|out)|\bopportunit[^?]*\bmiss(ed)?\b|\bpassed (on|up)\b|\bdidn'?t (take|recommend)\b|\bleft on the table\b|\brejected\b.*\b(won|win|profit)/i],
  ['assumptions', /\bassumptions?\b|\bam i (wrong|right)\b|\bmy (feedback|calls|judg|instincts)/i],
  ['shock', /\bshock\b|\bcrash\b|\brecession\b|\bstress\b|\bworst case\b|\bblack swan\b|\bwhat (would|will) happen (if|during)\b/i],
  ['test', /\btest\b[^?]*\b(strategy|idea|rule|hypothesis|this)\b|\bwhat if (you|we|i|diine)\b|\bbacktest\b|\bwould it help to\b/i],
  ['status', /\bhow are (you|we) doing\b|\bportfolio\b|\bstatus\b|\bsummary\b|\boverview\b/i],
];

export function createAssistant(ctx) {
  function findDecision(text, contextId) {
    if (contextId) { const d = ctx.decision(contextId); if (d) return d; }
    const q = (/"([^"]+)"|“([^”]+)”/.exec(text) || []).slice(1).find(Boolean);
    const words = norm(q || text).split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
    return words.length ? ctx.searchDecision(words) : null;
  }
  const answers = {
    why(text, o) {
      const d = findDecision(text, o.decisionId);
      if (!d) return { answer: 'Which recommendation? Open it and ask from there, or put part of its title in quotes.', citations: [] };
      const op = d.opening || {};
      const f = op.features || d.features || {};
      const lines = [];
      lines.push(`${d.title} (${d.side === 'yes' ? 'Yes' : 'No'}), first evaluated ${new Date(d.opened_at).toISOString().slice(0, 16).replace('T', ' ')} UTC; DIINE's verdict was ${d.best_tier === 'top' ? 'Top opportunity' : d.best_tier === 'developing' ? 'Developing (watch, not trade)' : 'rejected'}.`);
      if (op.thesis) lines.push(op.thesis);
      lines.push(`Probability: ${f.pSide != null ? `DIINE ${pct(f.pSide)}` : f.qSide != null ? `experimental estimate ${pct(f.qSide)} (no validated engine)` : 'no estimate of its own'} against the market's ${pct(d.pm0 != null ? (d.side === 'yes' ? d.pm0 : 1 - d.pm0) : null)}, at ${d.cost0 != null ? `${round(d.cost0, 1)}¢ all-in` : 'no executable price'}.`);
      if ((f.families || []).length) lines.push(`Evidence families that agreed: ${f.families.join(', ')}${f.against ? `; ${f.against} pointed the other way` : ''}.`);
      if ((f.failedGates || []).length) lines.push(`Gates it did not pass: ${f.failedGates.join(', ')}.`);
      if ((f.rejects || []).length) lines.push(`Automatic rejections: ${f.rejects.join(', ')}.`);
      if (op.counterargument) lines.push(`Strongest argument against: ${op.counterargument}`);
      if (d.status !== 'open') lines.push(`Outcome: resolved ${String(d.outcome).toUpperCase()}${d.sim_return != null ? `, simulated return ${pct(d.sim_return)}` : ''}.`);
      return { answer: lines.join('\n\n'), citations: [{ type: 'decision', id: d.id, label: d.title }, ...((op.sources || []).slice(0, 4).map((s) => ({ type: 'source', url: s.url, label: s.label })))] };
    },
    change(text, o) {
      const d = findDecision(text, o.decisionId);
      if (!d) return { answer: 'Which recommendation? Open it and ask from there.', citations: [] };
      const op = d.opening || {};
      const inv = op.invalidation || [];
      const worst = op.sensitivity && op.sensitivity.cases ? [...op.sensitivity.cases].sort((a, b) => (a.ev ?? 0) - (b.ev ?? 0))[0] : null;
      return { answer: `${inv.length ? `What would change DIINE's mind about ${d.title}:\n${inv.map((x) => `• ${x}`).join('\n')}` : 'No invalidation conditions were recorded for this decision.'}${worst ? `\n\nThe least favourable case DIINE tested was “${worst.label}”, which left ${pct(worst.ev)} per dollar.` : ''}`, citations: [{ type: 'decision', id: d.id, label: d.title }] };
    },
    learned(text) {
      const days = /month/i.test(text) ? 30 : /today|day/i.test(text) ? 1 : 7;
      const x = ctx.learnedSince(Date.now() - days * 86400e3);
      const parts = [];
      parts.push(`In the last ${days === 1 ? 'day' : `${days} days`}: ${x.resolved} decisions resolved and were reviewed (${x.postmortems.good} sound, ${x.postmortems.bad} with weaknesses visible at the time, ${x.postmortems.held} held back).`);
      if (x.knowledge.length) parts.push(`Validated or settled findings:\n${x.knowledge.map((k) => `• ${k.statement}`).join('\n')}`);
      else parts.push('No hypothesis reached a verdict in this period; findings need decisions made after a hypothesis is raised, so they take time.');
      if (x.opened.length) parts.push(`New hypotheses under test:\n${x.opened.map((i) => `• ${i.title} (${i.source})`).join('\n')}`);
      return { answer: parts.join('\n\n'), citations: [...x.knowledge.map((k) => ({ type: 'knowledge', id: k.id, label: k.statement.slice(0, 60) })), ...x.opened.map((i) => ({ type: 'investigation', id: i.id, label: i.title }))] };
    },
    weakness() {
      const w = ctx.weaknesses();
      if (!w.length) return { answer: 'No weakness stands out yet: there are too few resolved decisions with reviews to rank them.', citations: [] };
      return { answer: `Ranked by how often they appear in losing decisions DIINE published:\n${w.slice(0, 5).map((x) => `• ${x.label}: ${x.losses} losing decision${x.losses === 1 ? '' : 's'} of ${x.n} with this trait${x.investigation ? ` — ${x.investigationStatus.toLowerCase()}` : ''}`).join('\n')}\n\nThese are counts, not proof: each one becomes a test on decisions made from now on.`, citations: w.slice(0, 5).filter((x) => x.investigation).map((x) => ({ type: 'investigation', id: x.investigation, label: x.label })) };
    },
    best() {
      const s = ctx.strategies();
      const rows = s.byOrigin.filter((x) => x.n >= 1).sort((a, b) => (b.meanReturn.lo ?? -9) - (a.meanReturn.lo ?? -9));
      const lines = rows.slice(0, 6).map((x) => `• ${x.origin}: ${x.n} resolved published decision${x.n === 1 ? '' : 's'}, mean simulated return ${pct(x.meanReturn.mean)}${ci(x.meanReturn)}`);
      const models = s.models.map((m) => `• ${m.name} (${m.role}): paper value ${usd(m.value)}, ${pct(m.totalReturn, 2)} since ${new Date(m.since).toISOString().slice(0, 10)}`);
      return { answer: `${rows.length ? `By engine:\n${lines.join('\n')}` : 'No engine has resolved published decisions yet.'}\n\nPaper portfolios:\n${models.join('\n')}\n\n${rows.some((x) => x.meanReturn.lo != null && x.meanReturn.lo > 0) ? '' : 'No engine’s return interval is clear of zero yet, so none can be called the best with confidence.'}`.trim(), citations: [] };
    },
    lost(text) {
      const days = /week/i.test(text) ? 7 : /today/i.test(text) ? 0 : 1;
      const x = ctx.losses(days);
      if (!x.items.length) return { answer: `No paper position closed at a loss ${days === 0 ? 'today' : days === 1 ? 'yesterday' : 'in the last week'} (Eastern time).`, citations: [] };
      return { answer: `${days === 1 ? 'Yesterday' : days === 0 ? 'Today' : 'In the last week'}, ${x.items.length} paper position${x.items.length === 1 ? '' : 's'} lost a total of ${usd(-x.total)}:\n${x.items.slice(0, 8).map((p) => `• ${p.title} (${p.side.toUpperCase()}, ${p.model}): ${usd(p.pnl)}; ${p.quadrant ? p.quadrant.toLowerCase() : 'review pending'}${p.reason ? ` — ${p.reason}` : ''}`).join('\n')}`, citations: x.items.slice(0, 8).map((p) => ({ type: 'decision', id: p.decision, label: p.title })) };
    },
    accurate() {
      const w = ctx.intelligence();
      const r = w.windows.find((x) => x.days === 30) || w.windows[0];
      const b = r.metrics.brier;
      return { answer: `Last ${r.days} days against the ${r.days} before: ${r.metrics.resolved.current} vs ${r.metrics.resolved.prior} resolved published decisions. Brier difference against the market: ${b.current.mean ?? '—'} now vs ${b.prior.mean ?? '—'} before (negative is better than the market).${r.notes.length ? `\n\n${r.notes.join(' ')}` : ''}`, citations: [] };
    },
    missed() {
      const m = ctx.missed();
      if (!m.priced) return { answer: 'None of the candidates DIINE passed on has resolved yet.', citations: [] };
      return { answer: `DIINE passed on ${m.total} candidates that have since resolved; ${m.priced} had a price to buy at. Taking all of them would have returned ${pct(m.all.mean)} per dollar${ci(m.all)}.\n\nBy reason:\n${m.byReason.slice(0, 6).map((r) => `• ${r.label}: ${r.priced} priced, mean ${pct(r.meanReturn.mean)}${ci(r.meanReturn)}. ${r.verdict}`).join('\n')}`, citations: [] };
    },
    assumptions(text, o) {
      if (!o.owner) return { answer: 'Your feedback and how it has fared are private: sign in with the owner password to ask about them.', citations: [] };
      const r = ctx.ownerRecord();
      if (!r.n) return { answer: 'There is no resolved decision with your feedback on it yet, so DIINE cannot say which of your assumptions hold.', citations: [] };
      return { answer: `On ${r.n} resolved decisions you gave a view on, your call matched the outcome ${pct(r.accuracy.rate, 0)} of the time${r.accuracy.lo != null ? ` (90% interval ${pct(r.accuracy.lo, 0)} to ${pct(r.accuracy.hi, 0)})` : ''}; DIINE's own verdicts on the same decisions matched ${pct(r.diine.rate, 0)}.${r.byConcern.length ? `\n\nBy what you said:\n${r.byConcern.map((c) => `• “${c.label}”: the decision lost ${c.lost} of ${c.n} times`).join('\n')}` : ''}${r.n < 20 ? '\n\nWith so few cases this is anecdote, not a pattern.' : ''}`, citations: [] };
    },
    shock() {
      const s = ctx.stress();
      if (!s.positions) return { answer: 'The champion portfolio holds no open positions, so a shock would not touch it; it is all cash.', citations: [] };
      return { answer: `Champion portfolio, ${s.positions} open position${s.positions === 1 ? '' : 's'} costing ${usd(s.cost)} (equity ${usd(s.equity)}):\n${s.scenarios.map((x) => `• ${x.label}: ${x.pnl >= 0 ? '+' : ''}${usd(x.pnl)} (${x.pctOfEquity >= 0 ? '+' : '−'}${Math.abs(round(x.pctOfEquity, 1))}% of equity)`).join('\n')}\n\nMonte Carlo of settlement (positions in the same correlated group move together): 5th percentile ${s.mc.p5 >= 0 ? '+' : ''}${usd(s.mc.p5)}, chance of a loss ${pct(s.mc.pLoss, 0)}. These use DIINE's own probabilities; the shock case lowers every one by 10 points.`, citations: [] };
    },
    test(text, o) {
      const rule = parseRule(text, { categories: ctx.categories() });
      if (!rule) return { answer: `Describe the rule in one of the forms DIINE can test, for example: “skip Crypto markets”, “skip long shots below 10¢”, “skip markets closing in more than 30 days”, “require 3 independent families”, “skip when the book has less than $1,000 within 2¢”, “skip recycled news”, “skip when the price already moved 5¢”. Available rule types: ${Object.values(RULES).map((r) => r.label.toLowerCase()).join('; ')}.`, citations: [] };
      const p = ctx.preview(rule);
      let opened = null;
      if (o.owner && o.confirm) opened = ctx.openInvestigation(rule, 'assistant');
      return { answer: `Rule: ${ruleText(rule)}.\n\nWhat the record shows so far (in-sample, not a test): ${p.matched} resolved published decisions match it and ${p.kept} don't${p.notApplicable ? ` (${p.notApplicable} lack the data)` : ''}. Mean simulated return ${pct(p.matchedMean)} for the ones it would skip, ${pct(p.keptMean)} for the rest${p.lo != null ? `; difference ${pct(p.diff)} (90% interval ${pct(p.lo)} to ${pct(p.hi)})` : ''}.\n\n${opened ? `Opened investigation ${opened.id}: it will be judged only on decisions DIINE makes from now on, and if it holds it becomes a challenger model, which needs your approval to replace the champion.` : o.owner ? 'Ask again with “test it” confirmed (the Test button) to open it as an investigation.' : 'Only the owner can open it as an investigation.'}`, citations: opened ? [{ type: 'investigation', id: opened.id, label: opened.title }] : [], rule, canOpen: !!o.owner && !opened };
    },
    status() {
      const s = ctx.status();
      return { answer: `Autonomy level ${s.autonomy.level} (${s.autonomyName}). ${s.decisions} decisions recorded, ${s.resolved} resolved, ${s.openInvestigations} hypotheses under test, ${s.knowledge} findings settled. Champion paper portfolio: ${usd(s.champion.value)} (${pct(s.champion.totalReturn, 2)}), ${s.champion.open} open position${s.champion.open === 1 ? '' : 's'}. Decision record: ${s.integrity.ok ? 'verified' : 'FAILED its integrity check'}.`, citations: [] };
    },
  };
  function ask(question, o = {}) {
    const text = String(question || '').slice(0, 800);
    const intent = (INTENTS.find(([, re]) => re.test(text)) || [null])[0];
    if (!intent) return { intent: null, mode: 'record', answer: 'DIINE answers questions about its own record. Try: why it recommended something, what would change its mind, what it learned this week, its biggest weakness, which strategy is doing best, why it lost money yesterday, whether it is getting more accurate, which opportunities it missed, which of your assumptions hold up, what a shock would do to the portfolio, or “test a rule: skip long shots below 10¢”.', citations: [] };
    try { return { intent, mode: 'record', ...answers[intent](text, o) }; } catch (err) { return { intent, mode: 'record', answer: `DIINE could not answer that from the record: ${err.message}`, citations: [] }; }
  }

  // Conversational mode (optional, owner only): Claude with read-only lookups as tools.
  const TOOLS = [
    { name: 'record_answer', description: 'Answer a question about DIINE from its own record using the deterministic lookups. Returns text with figures and citations.', input_schema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } },
    { name: 'decision', description: 'Full record of one decision by id: what DIINE knew at the time, revisions, outcome, postmortem and feedback.', input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'search_decisions', description: 'Find decisions whose market title contains these words.', input_schema: { type: 'object', properties: { words: { type: 'array', items: { type: 'string' } } }, required: ['words'] } },
  ];
  async function askLLM(question, o = {}) {
    if (!llmEnabled()) return { ...ask(question, o), note: 'Conversational mode is off (it needs ANTHROPIC_API_KEY and DIINE_LAB_LLM=on); answered from the record.' };
    const messages = [{ role: 'user', content: String(question).slice(0, 2000) }];
    const system = 'You are DIINE’s research assistant. Answer only from tool results about DIINE’s own record; never add outside facts or figures. Cite decision ids in brackets. State sample sizes and say plainly when the data is too thin for a conclusion. Be brief.';
    const cited = [];
    for (let round_ = 0; round_ < 4; round_++) {
      const res = await fetch(`${BASE}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: MODEL, max_tokens: 900, system, tools: TOOLS, messages }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw Object.assign(new Error(`The AI service answered ${res.status}`), { status: 502 });
      messages.push({ role: 'assistant', content: body.content });
      const uses = (body.content || []).filter((c) => c.type === 'tool_use');
      if (!uses.length || body.stop_reason !== 'tool_use') return { intent: 'conversation', mode: 'llm', model: body.model || MODEL, answer: (body.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim(), citations: cited };
      const results = uses.map((u) => {
        let out;
        try {
          if (u.name === 'record_answer') { out = ask(u.input.question, o); cited.push(...(out.citations || [])); }
          else if (u.name === 'decision') { const d = ctx.decision(u.input.id); out = d ? ctx.decisionDetail(d.id) : { error: 'not found' }; if (d) cited.push({ type: 'decision', id: d.id, label: d.title }); }
          else if (u.name === 'search_decisions') out = ctx.searchDecisions(u.input.words || []).slice(0, 10);
        } catch (err) { out = { error: err.message }; }
        return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out).slice(0, 12000) };
      });
      messages.push({ role: 'user', content: results });
    }
    return { intent: 'conversation', mode: 'llm', answer: 'The assistant needed more steps than allowed; ask a narrower question.', citations: cited };
  }
  return { ask, askLLM, intents: INTENTS.map(([k]) => k) };
}
