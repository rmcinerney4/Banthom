// The owner's feedback. Every comment is kept as written (append-only) and interpreted into concerns
// DIINE can check. DIINE does not take feedback as true: it checks each concern against what it recorded
// at the time and against similar past decisions, says where the data disagrees, and turns whatever it
// can test into a hypothesis. A hypothesis changes nothing until it holds on decisions made after the
// feedback (prospective test), a challenger model built on it beats the champion, and the owner approves.
import { round } from '../research/math.mjs';
import { ruleText } from './models.mjs';

export const QUICK = [
  { key: 'strong', label: 'Strong recommendation', stance: 1, concerns: [] },
  { key: 'weak', label: 'Weak recommendation', stance: -1, concerns: ['weak'] },
  { key: 'agree', label: 'I agree with the thesis', stance: 1, concerns: [] },
  { key: 'disagree', label: 'I disagree with the thesis', stance: -1, concerns: ['thesis'] },
  { key: 'priced', label: 'Already priced in', stance: -1, concerns: ['priced-in'] },
  { key: 'outdated', label: 'Outdated information', stance: -1, concerns: ['stale-info'] },
  { key: 'missing', label: 'Missing important information', stance: -1, concerns: ['missing-info'] },
  { key: 'misread-news', label: 'Misinterpreted news', stance: -1, concerns: ['news-interpretation'] },
  { key: 'bad-probability', label: 'Incorrect probability estimate', stance: -1, concerns: ['probability'] },
  { key: 'risk', label: 'Excessive risk', stance: -1, concerns: ['risk'] },
  { key: 'evidence', label: 'Insufficient evidence', stance: -1, concerns: ['evidence'] },
  { key: 'misread-market', label: 'Incorrect market interpretation', stance: -1, concerns: ['resolution'] },
  { key: 'exceptional', label: 'Exceptional opportunity', stance: 1, concerns: [] },
  // Sports: the report names one of the sports engine's categories (CONTEXT_CATEGORIES) and becomes a
  // permanent regression case.
  { key: 'contextual', label: 'Contextual error (sports)', stance: -1, concerns: ['context'], sports: true },
];
const QUICK_BY = new Map(QUICK.map((q) => [q.key, q]));
export const CONCERNS = {
  weak: 'The case is weaker than DIINE presents it',
  thesis: 'The thesis itself is wrong',
  'priced-in': 'The information is already in the price',
  'stale-info': 'The information is old',
  'missing-info': 'Important information is missing',
  'news-interpretation': 'The news was misread',
  probability: 'The probability is wrong',
  overconfidence: 'DIINE is giving one input too much weight',
  underconfidence: 'DIINE is giving one input too little weight',
  risk: 'The risk is too high',
  evidence: 'Not enough evidence',
  resolution: 'The market’s rules were misread',
  liquidity: 'The market is too thin to trade',
  'single-source': 'It rests on one source',
  contradiction: 'Evidence against it was ignored',
  'historical-check': 'Check history before treating this as new',
  context: 'DIINE misunderstood the sporting context',
};
const TEXT_RULES = [
  [/\b(already|previously|earlier) (priced|known|expected|indicated|signall?ed|telegraphed|announced|guided|disclosed)\b|\bpriced[- ]in\b|\bbaked in\b|\bno (real )?surprise\b|\bnot (new|news)\b/i, ['priced-in', 'stale-info']],
  [/\b(previous|prior|last|earlier) (earnings|call|guidance|statement|meeting|report|release)\b|\bhistorical guidance\b|\bcheck (the )?(history|historical|past)\b|\blook at (past|history|previous)\b/i, ['historical-check', 'stale-info']],
  [/\bold news\b|\boutdated\b|\bstale\b|\b(weeks?|months?) ago\b|\brecycled\b/i, ['stale-info']],
  [/\bover-?weight(ing|ed)?\b|\btoo much weight\b|\bover-?confident\b|\btoo (sure|confident)\b|\boverreact/i, ['overconfidence', 'probability']],
  [/\bunder-?weight(ing|ed)?\b|\btoo little weight\b|\bnot enough weight\b|\bunder-?confident\b|\bunderreact/i, ['underconfidence', 'probability']],
  [/\bresolution\b|\brules?\b|\bwording\b|\bsettle(s|ment)?\b|\bcriteria\b|\bresolves? (on|to|by)\b/i, ['resolution']],
  [/\bliquidity\b|\bthin\b|\bspread\b|\bslippage\b|\bcan'?t (get )?fill\b|\bdepth\b|\billiquid\b/i, ['liquidity']],
  [/\brisk(y)?\b|\btoo (big|large)\b|\boversized\b|\bposition size\b|\bexposure\b|\bcorrelat/i, ['risk']],
  [/\bsingle source\b|\bone (source|outlet)\b|\bunconfirmed\b|\brumou?r\b|\bunverified\b/i, ['single-source']],
  [/\bcontradict|\bevidence against\b|\bother way\b|\bignor(ed|ing|es)\b/i, ['contradiction']],
  [/\bmissing\b|\bdidn'?t (consider|account|include)\b|\bleft out\b|\bnot (considered|included)\b/i, ['missing-info']],
  [/\bmisread\b|\bmisinterpret|\bwrong (reading|interpretation)\b/i, ['news-interpretation']],
];

export function classifyText(text) {
  const out = new Set();
  for (const [re, keys] of TEXT_RULES) if (re.test(text || '')) for (const k of keys) out.add(k);
  return [...out];
}

// What the record at the time says about each concern: agrees (true), disagrees (false) or can't tell (null).
function check(concern, f, d, opening) {
  const r = (agrees, finding) => ({ concern, label: CONCERNS[concern] || concern, agrees, finding });
  if (!f) return r(null, 'DIINE has no record of what it knew for this item.');
  switch (concern) {
    case 'priced-in': {
      if (f.reaction === 'priced' || f.reaction === 'partly') return r(true, `Yes: the market had ${f.reaction === 'priced' ? 'already' : 'partly'} reacted to the linked news when DIINE looked.`);
      if (f.preMove24 != null && f.preMove24 >= 3) return r(true, `Partly: the price had already moved ${round(f.preMove24, 1)}¢ toward the side in the 24 hours before.`);
      if (f.reaction === 'not yet' || (f.preMove24 != null && f.preMove24 < 1)) return r(false, `${f.reaction === 'not yet' ? 'The market had not yet reacted to the linked news' : `The price had moved only ${round(f.preMove24 ?? 0, 1)}¢ toward the side in the 24 hours before`} DIINE looked. If the information was public earlier through a source DIINE doesn't read, that would explain it; DIINE can't see that.`);
      return r(null, 'No price history around the news to check.');
    }
    case 'stale-info':
      if (f.newsFreshness === 'recycled') return r(true, 'Yes: every linked story had first been reported more than a day before DIINE saw it.');
      if (f.newsFreshness === 'new') return r(false, `As far as DIINE can see, the linked stor${f.newsCount === 1 ? 'y was' : 'ies were'} first reported within six hours of DIINE seeing ${f.newsCount === 1 ? 'it' : 'them'}. An earlier source outside DIINE’s feeds (an earnings call, say) would not show up here.`);
      return r(null, f.newsCount ? 'The news was a day old or less; DIINE can’t date it more precisely.' : 'No news was involved, so freshness doesn’t apply; the case rested on prices and models.');
    case 'historical-check':
      return r(null, 'DIINE has no source for company guidance or earnings-call transcripts, so it cannot check what was said before. It records this as a missing data source and tests the closest thing it can measure: whether the information had already moved the price.');
    case 'probability': case 'overconfidence': case 'underconfidence': {
      const p = f.pSide ?? f.qSide;
      const basis = f.modelConfidence === 'structural' ? 'from an official figure read against the market’s wording' : f.modelConfidence === 'experimental' ? 'experimental engines only' : 'validated engines';
      return r(null, p == null ? 'DIINE published no probability of its own.' : `DIINE had ${round(p * 100, 1)}% against the market’s ${round((d && d.pm0 != null ? (d.side === 'yes' ? d.pm0 : 1 - d.pm0) : f.pm) * 100, 1)}% (${basis}). Whether the probability was wrong can only be judged when the market resolves, and fairly only over many cases.`);
    }
    case 'weak': case 'thesis': {
      const tier = (d && d.best_tier) || f.tier;
      if (tier === 'top') return r(null, `DIINE rated it Top: it passed every gate and its own review${(f.families || []).length ? ` with ${f.families.length} independent families agreeing` : ''}. The outcome, and similar cases over time, will show who was right.`);
      return r(true, `DIINE itself held back: it was ${tier === 'developing' ? 'Developing (watch, not trade)' : 'rejected'}${(f.failedGates || []).length ? `, failing ${f.failedGates.join(', ')}` : ''}${(f.rejects || []).length ? `; rejected for ${f.rejects.join(', ')}` : ''}.`);
    }
    case 'risk': {
      const flags = [];
      if (f.sidePrice != null && f.sidePrice < 10) flags.push(`a long shot at ${round(f.sidePrice, 1)}¢`);
      if (f.hoursToClose != null && f.hoursToClose > 720) flags.push(`${Math.round(f.hoursToClose / 24)} days to close`);
      if (f.depth2cUsd != null && f.depth2cUsd < 1000) flags.push(`only $${Math.round(f.depth2cUsd)} offered within 2¢`);
      if ((f.families || []).length < 2) flags.push('one family of evidence');
      return flags.length ? r(true, `The record shows ${flags.join(', ')}.`) : r(false, 'Nothing in the record marks it as unusually risky: the price, time to close and depth were all within normal ranges, and any position would be sized by the fixed limits (at most 5% of equity).');
    }
    case 'evidence':
      return (f.families || []).length < 2 ? r(true, `Yes: ${(f.families || []).length} family of evidence supported it.`) : r(false, `${f.families.length} independent families supported it (${f.families.join(', ')}).`);
    case 'resolution':
      return f.resolutionLevel === 'medium' || f.resolutionLevel === 'high' ? r(true, `DIINE rated the wording’s ambiguity ${f.resolutionLevel}${(f.resolutionFlags || []).length ? ` (${f.resolutionFlags.join(', ')})` : ''}.`) : f.resolutionLevel === 'low' ? r(false, 'DIINE read the rules as clear (no ambiguous phrases found). Its reading is mechanical, so a misreading is possible; this is worth a closer look.') : r(null, 'DIINE could not read the rules.');
    case 'liquidity':
      return f.depth2cUsd != null && f.depth2cUsd < 1000 ? r(true, `Only $${Math.round(f.depth2cUsd)} was offered within 2¢${f.spread != null ? `, spread ${f.spread}¢` : ''}.`) : f.depth2cUsd != null ? r(false, `$${Math.round(f.depth2cUsd)} was offered within 2¢${f.spread != null ? `, spread ${f.spread}¢` : ''}.`) : r(null, 'No order book read.');
    case 'single-source':
      return f.newsCount ? (f.newsSources <= 1 ? r(true, 'Yes: the linked news came from one outlet.') : r(false, `${f.newsSources} outlets reported it.`)) : r(null, 'No news was involved.');
    case 'contradiction':
      return (f.against || 0) > 0 ? r(true, `${f.against} signal${f.against === 1 ? '' : 's'} pointed the other way and DIINE went ahead.`) : r(false, 'Nothing DIINE could see pointed the other way.');
    case 'news-interpretation':
      return r(null, opening && opening.fact ? `DIINE read “${opening.fact.title}” as implying ${opening.fact.implied === 'yes' ? 'Yes' : 'No'}. The outcome will show whether the reading was right.` : 'DIINE’s news engine is experimental; how it reads a story is shown on the recommendation. The outcome will be checked against your reading.');
    case 'missing-info':
      return r(null, 'DIINE can’t tell what is missing. If you name the source, it is recorded as a data-source request.');
    default:
      return r(null, 'Recorded.');
  }
}

// Concerns → testable rules, with parameters taken from the decision.
function rulesFor(concern, f) {
  const out = [];
  if (!f) return out;
  if (concern === 'priced-in') { out.push({ template: 'already_moved', params: { cents: 3 } }); out.push({ template: 'news_reacted', params: {} }); }
  if (concern === 'stale-info' || concern === 'historical-check') out.push({ template: 'recycled_news', params: {} });
  if (concern === 'single-source') out.push({ template: 'single_source_news', params: {} });
  if (concern === 'resolution') out.push({ template: 'resolution_medium', params: {} });
  if (concern === 'liquidity') out.push({ template: 'thin_depth', params: { usd: 1000 } });
  if (concern === 'evidence') out.push({ template: 'min_families', params: { n: Math.max(2, (f.families || []).length + 1) } });
  if (concern === 'contradiction') out.push({ template: 'contradiction', params: {} });
  if (concern === 'risk') {
    if (f.sidePrice != null && f.sidePrice < 10) out.push({ template: 'extreme_price', params: { min: 10 } });
    if (f.hoursToClose != null && f.hoursToClose > 720) out.push({ template: 'long_lockup', params: { hours: 720 } });
    if (f.depth2cUsd != null && f.depth2cUsd < 1000) out.push({ template: 'thin_depth', params: { usd: 1000 } });
  }
  if ((concern === 'probability' || concern === 'overconfidence' || concern === 'news-interpretation' || concern === 'thesis' || concern === 'weak') && f.origin && f.category) out.push({ template: 'engine_category_exclude', params: { engine: f.origin, category: f.category } });
  return out;
}

export function interpretFeedback({ tags = [], text = '', features = null, decision = null, opening = null }) {
  const quick = tags.map((t) => QUICK_BY.get(t)).filter(Boolean);
  const fromText = classifyText(text);
  const concerns = [...new Set([...quick.flatMap((q) => q.concerns), ...fromText])];
  const stances = quick.map((q) => q.stance).filter((x) => x);
  let stance = stances.length ? Math.sign(stances.reduce((a, b) => a + b, 0)) : 0;
  if (!stance && fromText.length) stance = -1; // concerns raised in writing without a quick tag read as doubt
  const checks = [];
  for (const c of concerns) { const x = check(c, features, decision, opening); if (!checks.some((y) => y.finding === x.finding)) checks.push(x); }
  const seen = new Set();
  const rules = [];
  for (const c of concerns) for (const r of rulesFor(c, features)) { const k = JSON.stringify(r); if (!seen.has(k)) { seen.add(k); rules.push({ ...r, concern: c, text: ruleText(r) }); } }
  const disagree = checks.filter((x) => x.agrees === false);
  const agree = checks.filter((x) => x.agrees === true);
  const summary = !concerns.length ? (stance > 0 ? 'Recorded as agreement. DIINE will track how your agreement compares with outcomes.' : 'Recorded.')
    : `DIINE read this as: ${concerns.map((c) => { const t = CONCERNS[c] || c; return /^[A-Z][A-Z]/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1); }).join('; ')}.${agree.length ? ` The record at the time supports ${agree.length === 1 ? 'one of these' : `${agree.length} of these`}.` : ''}${disagree.length ? ` It disagrees on ${disagree.length === 1 ? 'one' : disagree.length}: ${disagree.map((x) => x.finding).join(' ')}` : ''}`;
  return { stance, concerns, fromText, checks, rules, summary, dataRequests: concerns.includes('historical-check') || concerns.includes('missing-info') ? [concerns.includes('historical-check') ? 'Company guidance and earnings-call transcripts' : 'A source the owner named in feedback'] : [] };
}
