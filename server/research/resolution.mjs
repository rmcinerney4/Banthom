// Resolution analysis: how a market will be decided, and what in its wording could make a correct view lose.
//
// Reads the venue's own rules (Kalshi rules_primary / rules_secondary, Polymarket's description and
// resolution source) for phrases that leave room for judgment, revision, delay or early closure, and for
// the named source of truth. The result is a list of flags with the sentence each came from, and a level:
// low, medium or high ambiguity. It is a reading aid with fixed rules, not a legal opinion.
const FLAGS = [
  ['discretion', /\b(sole|absolute) discretion\b|\bat (its|the) discretion\b|\bin (its|the) judgment\b|\bdetermined by (the )?(market|exchange|kalshi|polymarket) (team|staff)?\b/i, 'high', 'The venue can decide the outcome by its own judgment.'],
  ['dispute', /\b(uma|optimistic oracle|dispute|proposer|challenge period)\b/i, 'medium', 'Outcome is proposed and can be disputed (UMA oracle) before it is final.'],
  ['revision', /\b(revis(ed|ion|ions)|preliminary|initial (release|estimate|print)|subsequent(ly)? revis|advance estimate)\b/i, 'medium', 'The figure can be revised; check which release counts.'],
  ['delay', /\b(delay(ed)?|postpone(d|ment)?|cancel(l)?ed|not (be )?(released|published)|shutdown|lapse in appropriations)\b/i, 'medium', 'Rules cover a delayed, postponed or cancelled event; timing can change the outcome.'],
  ['early', /\b(close early|early close|closes? early|can close early)\b/i, 'low', 'The market can close before its scheduled time.'],
  ['ambiguous-terms', /\b(including but not limited to|substantially|materially|credible reporting|consensus of credible|widely reported|officially (announced|confirmed))\b/i, 'medium', 'Uses open-ended wording that needs interpretation.'],
  ['tie', /\b(tie|tied|draw|dead heat|50-50)\b/i, 'low', 'Rules mention ties or draws; check how they resolve.'],
  ['fallback', /\b(if .{0,40} (is|are) unavailable|fallback|alternative source|another source)\b/i, 'medium', 'Names a fallback source if the primary one is unavailable.'],
  ['void', /\b(void|refund|resolve(s|d)? (to )?(50|0\.5)|n\/a|invalid)\b/i, 'medium', 'The market can be voided or resolve at a split price.'],
];
const sentences = (t) => String(t || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);

export function analyzeRules({ venue, rulesPrimary = '', rulesSecondary = '', description = '', resolutionSource = '', canCloseEarly = false, earlyCloseCondition = null, sources = [] }) {
  const text = [rulesPrimary, rulesSecondary, description].filter(Boolean).join(' ');
  if (!text.trim()) return { level: 'unknown', score: null, flags: [], source: null, note: 'The venue returned no rules text for this market.' };
  const flags = [];
  const ss = sentences(text);
  for (const [key, re, weight, why] of FLAGS) {
    const s = ss.find((x) => re.test(x));
    if (s) flags.push({ key, weight, why, quote: s.length > 260 ? `${s.slice(0, 257)}…` : s });
  }
  if (canCloseEarly && !flags.some((f) => f.key === 'early')) flags.push({ key: 'early', weight: 'low', why: 'The market can close before its scheduled time.', quote: earlyCloseCondition || 'Can close early.' });
  const srcNamed = resolutionSource || (sources && sources[0] && (sources[0].url || sources[0].name)) || (/\b(according to|as (reported|published) by|source(s)? (is|are|will be))\b[^.]{0,120}/i.exec(text) || [])[0] || null;
  if (!srcNamed) flags.push({ key: 'no-source', weight: 'medium', why: 'No single source of truth is named.', quote: null });
  const pts = flags.reduce((a, f) => a + (f.weight === 'high' ? 3 : f.weight === 'medium' ? 1.5 : 0.5), 0);
  const level = flags.some((f) => f.weight === 'high') || pts >= 4.5 ? 'high' : pts >= 2 ? 'medium' : 'low';
  return { level, score: Math.min(1, pts / 6), flags, source: srcNamed, rules: (rulesPrimary || description).slice(0, 1200), venue };
}
