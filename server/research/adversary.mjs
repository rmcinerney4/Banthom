// Adversarial review: before anything is published, DIINE argues against it. Each challenge is a fixed,
// mechanical test with a verdict (pass, concern, fail) and the finding behind it. A failed challenge keeps
// a candidate out of Top Opportunities; concerns are shown on the card.
import { combine, expectedValue, TRUSTED, FAMILY_LABEL } from './score.mjs';
import { round } from './math.mjs';
import { GATES } from './qualify.mjs';

const pct = (x) => `${round(x * 100, 1)}%`;

export function sensitivity(cand, s) {
  const trusted = s.modelConfidence.level !== 'experimental';
  const pm = cand.market.mid / 100;
  const ests = trusted ? cand.estimates.filter((e) => TRUSTED.has(e.status)) : cand.estimates.filter((e) => Number.isFinite(e.q));
  const base = trusted ? s.probability : { p: s.experimental.q, lo: s.experimental.q, hi: s.experimental.q };
  const fav = cand.side === 'yes' ? 'lo' : 'hi';
  const asExp = (list) => (trusted ? list : list.map((e) => ({ ...e, status: 'validated', publishWeight: 1, weightRange: [1, 1] })));
  const evAt = (prob, exec = cand.execution) => expectedValue(prob, cand.side, exec);
  const worse = (exec, cents, feeMult = 1) => {
    if (!exec || !exec.fill || !exec.fill.ok) return exec;
    const fee = exec.fill.allInCents - exec.fill.avgCents;
    return { ...exec, fill: { ...exec.fill, avgCents: exec.fill.avgCents + cents, allInCents: exec.fill.avgCents + cents + fee * feeMult } };
  };
  const cases = [];
  const push = (label, prob, exec) => { const ev = evAt(prob, exec); cases.push({ label, p: prob.p, ev: ev ? ev.perDollar : null, edge: ev ? ev.edgeCents : null }); };
  push('As estimated', base);
  push('Each engine at the unfavourable end of its interval', combine(pm, asExp(ests.map((e) => ({ ...e, q: e[fav] ?? e.q })))));
  if (trusted) push('Shrinkage weights at the low end of their fitted range', combine(pm, ests.map((e) => ({ ...e, publishWeight: e.weightRange ? e.weightRange[0] : e.publishWeight }))));
  push('Entry 1¢ worse', base, worse(cand.execution, 1));
  push('Fees doubled', base, worse(cand.execution, 0, 2));
  const fams = [...new Set(ests.map((e) => e.family))];
  if (fams.length > 1) for (const f of fams) push(`Without ${FAMILY_LABEL[f] || f}`, combine(pm, asExp(ests.filter((e) => e.family !== f))));
  const evs = cases.map((c) => c.ev).filter((x) => x != null);
  const worst = evs.length ? Math.min(...evs) : null;
  return { cases, worstEV: worst, robust: worst != null && worst > 0, holdsThreshold: worst != null && worst >= GATES.minEV };
}

export function review(cand, s, { efficiency = null, now = Date.now() } = {}) {
  const ch = [];
  const add = (key, question, verdict, finding) => ch.push({ key, question, verdict, finding });
  const m = cand.market;
  const sideWord = cand.side === 'yes' ? (m.names && m.names.yes) || 'Yes' : (m.names && m.names.no) || 'No';
  // 1. Has the market already reacted?
  const reacted = (cand.news || []).filter((n) => n.reaction && n.reaction.known);
  const priced = reacted.filter((n) => n.reaction.verdict === 'priced');
  const partly = reacted.filter((n) => n.reaction.verdict === 'partly');
  if (priced.length) add('reacted', 'Has the market already reacted?', 'fail', `After “${priced[0].title.slice(0, 90)}” the price covered ${Math.round(priced[0].reaction.incorporated * 100)}% of the distance to the implied outcome.`);
  else if (partly.length) add('reacted', 'Has the market already reacted?', 'concern', `Partly: ${Math.round(partly[0].reaction.incorporated * 100)}% of the implied move has happened since the first report; ${round(Math.abs(partly[0].reaction.remaining), 1)}¢ remain.`);
  else if (reacted.length) add('reacted', 'Has the market already reacted?', 'pass', `Moves since the linked reports: ${reacted.slice(0, 3).map((n) => `${n.reaction.move > 0 ? '+' : ''}${n.reaction.move}¢`).join(', ')}.`);
  else add('reacted', 'Has the market already reacted?', cand.origin === 'news' || cand.origin === 'facts' ? 'concern' : 'pass', cand.origin === 'news' || cand.origin === 'facts' ? 'No price from before the report to compare with.' : 'The thesis does not rest on a news event.');
  // 2. Repeated sources.
  const stories = cand.news || [];
  const recycled = stories.filter((n) => n.freshness === 'recycled');
  if (stories.length && recycled.length === stories.length) add('recycled', 'Is the news new?', cand.origin === 'news' ? 'fail' : 'concern', `Every linked story was first reported more than a day before DIINE saw it (${recycled.length}).`);
  else if (stories.some((n) => n.repeats > 3 && n.sources <= 1)) add('recycled', 'Is one source being counted many times?', 'concern', 'A story appears several times from a single outlet.');
  else if (stories.length) add('recycled', 'Is the news new?', 'pass', `${stories.length} distinct stor${stories.length === 1 ? 'y' : 'ies'}, ${stories.filter((n) => n.freshness === 'new').length} new.`);
  // 3. Independence of the evidence.
  const fam = s.evidence.families;
  add('independence', 'Are the supporting signals independent?', fam.length >= 2 ? 'pass' : fam.length === 1 ? 'concern' : 'fail', fam.length ? `Families that agree: ${fam.map((f) => FAMILY_LABEL[f.family] || f.family).join(', ')}. Engines within one family are counted once.` : 'No signal supports this side.');
  // 4. Evidence against.
  if (s.evidence.against.length) add('contradiction', 'Does anything point the other way?', s.evidence.against.some((a) => a.trusted) ? 'fail' : 'concern', s.evidence.against.map((a) => `${FAMILY_LABEL[a.family] || a.family}: ${a.text || a.engine}`).slice(0, 3).join(' · '));
  else add('contradiction', 'Does anything point the other way?', 'pass', 'No engine or signal disagrees.');
  // 5. Smart money: hedging and other explanations.
  const sm = (cand.signals || []).filter((x) => x.family === 'smart-money');
  if (sm.length) add('hedging', 'Could the trades be hedging, market making or rebalancing?', sm.some((x) => x.explained) ? 'fail' : sm.some((x) => x.caveats && x.caveats.length) ? 'concern' : 'pass', sm.map((x) => x.explained || (x.caveats || []).join('; ') || 'No sign of offsetting positions in the trades DIINE can see.').join(' · '));
  // 6. Resolution language.
  const r = cand.resolution;
  if (!r || r.level === 'unknown') add('resolution', 'Could the wording decide it differently?', 'concern', r ? r.note : 'Rules were not available.');
  else add('resolution', 'Could the wording decide it differently?', r.level === 'high' ? 'fail' : r.level === 'medium' ? 'concern' : 'pass', r.flags.length ? r.flags.map((f) => f.why).slice(0, 3).join(' ') : `Source of truth: ${r.source || 'named in the rules'}; no ambiguous phrases found.`);
  // 7. Sensitivity.
  const sens = sensitivity(cand, s);
  add('sensitivity', 'Does the conclusion survive small changes?', sens.worstEV == null ? 'concern' : sens.worstEV <= 0 ? 'fail' : sens.holdsThreshold ? 'pass' : 'concern', sens.worstEV == null ? 'Could not be computed.' : `Worst case: ${pct(sens.worstEV)} per dollar (${sens.cases.find((c) => c.ev === sens.worstEV).label.toLowerCase()}).`);
  // 8. Related contracts and the other venue.
  if (cand.pair && cand.pair.otherMid != null) {
    const agree = Math.sign(cand.pair.otherMid - m.mid) === (cand.side === 'yes' ? 1 : -1) || Math.abs(cand.pair.otherMid - m.mid) < 1;
    add('other-venue', `What does ${cand.pair.otherVenueLabel} say?`, agree ? 'pass' : 'concern', `${cand.pair.otherVenueLabel} prices the same question at ${round(cand.pair.otherMid, 1)}¢ (this market ${round(m.mid, 1)}¢).`);
  }
  // 9. Why the market may be right.
  const vol = m.usd24 != null ? `$${Math.round(m.usd24).toLocaleString('en-US')}` : null;
  let why = `The price is the consensus of everyone trading it${vol ? ` (${vol} in the last 24 hours)` : ''}; DIINE's case rests on ${fam.map((f) => f.engine).join(' and ') || 'no validated engine'}.`;
  if (efficiency && efficiency.n >= 100) why += ` Historically, ${m.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} ${efficiency.category} prices have been ${efficiency.ece <= 0.03 ? 'well calibrated' : 'somewhat miscalibrated'} (calibration error ${round(efficiency.ece * 100, 1)} points over ${efficiency.n} samples).`;
  add('efficiency', 'Why might the market be right?', efficiency && efficiency.n >= 100 && efficiency.ece <= 0.02 && s.modelConfidence.level === 'experimental' ? 'concern' : 'pass', why);
  // 10. What's missing.
  const missing = cand.missing || [];
  if (missing.length) add('missing', 'What information is missing?', missing.length > 2 ? 'concern' : 'pass', missing.join(' · '));
  // 11. Time.
  const hours = m.closes ? (m.closes - now) / 3600e3 : null;
  if (hours != null && hours < 3) add('time', 'Is there time to act?', 'concern', `${round(hours, 1)} hours to close.`);

  const failed = ch.filter((c) => c.verdict === 'fail');
  const concerns = ch.filter((c) => c.verdict === 'concern');
  const strongest = failed[0] || concerns.sort((a, b) => order(a.key) - order(b.key))[0] || null;
  const worstCase = sens.cases.find((c) => c.ev === sens.worstEV);
  const counter = strongest ? `${strongest.question.replace(/\?$/, '')}: ${strongest.finding}`
    : `No challenge failed, so the risk is the model itself: it disagrees with ${vol ? `${vol} of trading` : 'everyone trading this market'}, and its record is a backtest, not live results.${worstCase ? ` The least favourable case tested (${worstCase.label.toLowerCase()}) still returns ${pct(sens.worstEV)} per dollar.` : ''}`;
  const invalidation = [...new Set([...(cand.invalidation || []), `The ${sideWord} price rises above ${round(cand.side === 'yes' ? 100 * (s.probability.moved ? s.probability.p : (s.experimental ? s.experimental.q : m.mid / 100)) : 100 * (1 - (s.probability.moved ? s.probability.p : (s.experimental ? s.experimental.q : m.mid / 100))), 0)}¢ (the edge is gone).`, 'A new official or tier-1 report contradicts the thesis.', `The spread widens beyond ${GATES.maxSpread}¢ or depth falls below $${GATES.minDepthUsd}.`])];
  return { challenges: ch, passed: !failed.length, failed: failed.map((c) => c.key), concerns: concerns.map((c) => c.key), counterargument: counter, whyMarketRight: why, invalidation, sensitivity: sens };
}
const ORDER = ['contradiction', 'reacted', 'sensitivity', 'resolution', 'hedging', 'independence', 'recycled', 'other-venue', 'efficiency', 'missing', 'time'];
const order = (k) => { const i = ORDER.indexOf(k); return i < 0 ? 99 : i; };
