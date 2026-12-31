// The sports sanity checker: ten questions every sports estimate must answer before anything is published,
// and the "Sports Intelligence Verification" rows shown with it. Deterministic code only: no language
// model takes part, and a critical failure suppresses the recommendation.
//
// Required evidence grows with disagreement. Against the reference price (sportsbook consensus when
// configured, else the coherent fit of the venue's own prices for the game):
//   up to 3 points      a validated model is enough;
//   3 to 8 points       a validated model with at least 200 graded predictions in this league and market type;
//   8 to 15 points      also an independent second source (the sportsbook consensus) on the same side;
//   over 15 points      never published automatically: DIINE opens an investigation into the discrepancy.
// A large discrepancy is treated first as a sign that DIINE is wrong (misread contract, stale or missing
// data, a programming error), not as an opportunity.
import { checkProbabilities, checkAgainstMarket, dominatedBy, priceViolations } from './consistency.mjs';
import { canEvaluate } from './live.mjs';
import { round } from '../research/math.mjs';

export const SANITY = { relatedMargin: 0.05, staleQuoteMin: 15, staleBooksMin: 60, investigateAbove: 0.15, tiers: [0.03, 0.08, 0.15], minGradedStrong: 200 };
const pct = (p) => (p == null ? '—' : `${round(p * 100, 1)}%`);
const pts = (d) => `${round(Math.abs(d) * 100, 1)} points`;

// input: {
//   c: interpretation of the contract, p: DIINE's probability of Yes (null when it has none), side,
//   model: { name, status, graded, games, record } (the model behind p), quote: { bid, ask, mid, observedAt },
//   items: every interpreted contract on the game with quotes, own: [{ c, p }] DIINE's probabilities for the
//   game's contracts from the same model, fit: fitGame() result, phase: gamePhase() result,
//   book: { p, books, at } sportsbook consensus for this exact contract or null, booksStatus, now }
export function evaluate(input) {
  const { c, p, side = 'yes', model = null, quote = {}, items = [], own = [], fit = null, phase, book = null, booksStatus = null, now = Date.now() } = input;
  const Q = [];
  const ask = (key, q, verdict, finding, { critical = true, detail = null } = {}) => Q.push({ key, q, verdict, critical, finding, detail });
  const pSide = p == null ? null : side === 'yes' ? p : 1 - p;
  const ref = book && book.p != null ? { p: book.p, label: `sportsbook consensus (${book.books} book${book.books === 1 ? '' : 's'}, margin removed)`, kind: 'sportsbook' } : fit && fit.probs && fit.probs.get(c.market) ? { p: fit.probs.get(c.market).q, label: `the coherent fit of this game’s ${items.length} prices on the venue`, kind: 'venue' } : null;
  const disagreement = p != null && ref ? p - ref.p : null;

  // 1. Mathematical sense.
  const math = checkProbabilities(own.filter((x) => x.p != null));
  if (p == null) ask('math', 'Does the probability make mathematical sense?', 'na', 'DIINE has no probability of its own for this contract.');
  else if (!(p >= 0 && p <= 1)) ask('math', 'Does the probability make mathematical sense?', 'fail', `The probability ${p} is outside 0–1.`);
  else ask('math', 'Does the probability make mathematical sense?', math.ok ? 'pass' : 'fail', math.ok ? `Consistent with DIINE’s probabilities for the game’s ${own.length} contracts (every “wins by more” ≤ “wins”, every pair of incompatible outcomes ≤ 100%).` : math.violations.map((v) => v.text).join(' '), { detail: { checked: own.length, violations: math.violations } });

  // 2. Exact contract.
  const uncertain = (c.reasons || []).filter((r) => /could not|not one DIINE|unknown|not interpreted|but the rules say/i.test(r));
  const ruleRead = !!c.rulesRead;
  ask('contract', 'Does DIINE understand the exact contract being evaluated?', c.ok && !uncertain.length && ruleRead ? 'pass' : 'fail',
    c.ok ? `${c.text}: ${describeSet(c)}.${ruleRead ? ' Rules text read.' : ' The rules text could not be read.'}${(c.reasons || []).length ? ` Notes: ${c.reasons.join(' ')}` : ''}` : `Not understood: ${(c.reasons || []).join(' ') || 'unknown contract.'}`,
    { detail: { variable: c.variable, set: c.set, period: c.period, overtime: c.overtime, team: c.team, line: c.line, gameKey: c.gameKey, ticker: c.ticker } });

  // 3 and 4. Game state.
  const live = phase && phase.phase !== 'pregame';
  ask('status', 'Is the event already in progress?', phase && canEvaluate(phase) ? 'pass' : 'fail', phase ? (phase.phase === 'pregame' ? `Not started: ${phase.basis}.` : phase.phase === 'live' ? `In progress (${phase.basis}). ${phase.note || ''}`.trim() : phase.phase === 'over' ? `Over (${phase.basis}).` : `Unknown: ${phase.basis}. ${phase.note || ''}`.trim()) : 'Game status unknown.');
  ask('state', 'Are the current score and game state accurate?', live ? 'fail' : phase ? 'na' : 'fail', live ? 'DIINE has no live-score feed, so it can’t see the score, clock, possession or in-game injuries. Live recommendations on this game are suspended.' : 'Not needed before the game starts.');

  // 5. Related markets.
  const rel = p == null ? null : checkAgainstMarket(c, p, items, { margin: SANITY.relatedMargin });
  ask('related', 'Are related markets consistent with this estimate?', p == null ? 'na' : rel.ok ? 'pass' : 'fail',
    p == null ? 'No estimate to check.' : rel.ok ? `The game’s other prices bound this contract to ${pct(rel.lower)}–${pct(rel.upper)}; ${pct(p)} is inside (with a ${pts(SANITY.relatedMargin)} tolerance).` : `${pct(p)} is outside the ${pct(rel.lower)}–${pct(rel.upper)} the game’s other prices allow: ${rel.reasons.map((r) => r.text).join(' ')}`,
    { detail: rel });

  // 6. Sportsbook consensus.
  const bookAge = book && book.at ? (now - book.at) / 60e3 : null;
  if (!book) ask('sportsbook', 'How does the estimate compare with sportsbook consensus?', 'fail', booksStatus && !booksStatus.enabled ? 'No sportsbook consensus: the odds feed is off (needs ODDS_API_KEY). DIINE publishes no sports recommendation without it.' : 'No sportsbook prices this exact contract (same team, line, period and overtime basis).');
  else {
    const d = p == null ? null : p - book.p;
    const stale = bookAge != null && bookAge > SANITY.staleBooksMin;
    ask('sportsbook', 'How does the estimate compare with sportsbook consensus?', stale ? 'fail' : d == null || Math.abs(d) <= SANITY.tiers[1] ? 'pass' : 'fail',
      `Consensus ${pct(book.p)} across ${book.books} book${book.books === 1 ? '' : 's'} (margin removed by the power method)${bookAge != null ? `, ${Math.round(bookAge)} min old` : ''}${d != null ? `; DIINE is ${pts(d)} ${d > 0 ? 'higher' : 'lower'}` : ''}.${stale ? ' Too old to rely on.' : ''}`, { detail: book });
  }

  // 7 and 8. Why the market would be wrong, and support for it.
  const validated = model && model.status === 'validated';
  ask('why', 'Why would the market be wrong?', p == null ? 'na' : validated && disagreement != null && Math.abs(disagreement) > 0.005 ? 'pass' : 'fail',
    p == null ? 'No estimate.' : validated ? `${model.label} has beaten the market price out of sample in ${model.league} ${model.kind} markets (${model.graded} graded predictions on ${model.games} games; Brier difference ${model.record ? `${round(model.record.diff, 4)}, 90% interval ${round(model.record.lo, 4)} to ${round(model.record.hi, 4)}` : '—'}). That record is the only reason DIINE gives for disagreeing with the market.` : `${model ? `${model.label} is ${model.statusLabel || model.status}` : 'No model'}: without an out-of-sample record against the market there is no reason to believe the market is wrong.`);
  const sources = [];
  if (quote.observedAt) sources.push({ label: 'Venue quote', at: quote.observedAt });
  if (book && book.at) sources.push({ label: 'Sportsbook consensus', at: book.at });
  if (model && model.record) sources.push({ label: `${model.label} track record`, at: model.record.at || null });
  ask('support', 'Is there verifiable information supporting it?', p == null ? 'na' : validated && sources.length >= 2 ? 'pass' : 'fail', p == null ? 'No estimate.' : validated ? `Track record and data with timestamps: ${sources.map((s) => `${s.label}${s.at ? ` (${new Date(s.at).toISOString().slice(0, 16).replace('T', ' ')} UTC)` : ''}`).join(', ')}.` : 'No validated record and no injury, lineup or news source to support a different number.', { detail: { sources } });

  // 9. Programming or data error.
  const errs = [];
  const qAge = quote.observedAt ? (now - quote.observedAt) / 60e3 : null;
  if (qAge != null && qAge > SANITY.staleQuoteMin) errs.push(`The venue quote is ${Math.round(qAge)} minutes old.`);
  if (quote.bid != null && quote.ask != null && quote.bid > quote.ask) errs.push('The quote is crossed (bid above ask).');
  if (!math.ok) errs.push('DIINE’s own probabilities on this game contradict each other: the model or the mapping of contracts to it is wrong.');
  if (rel && !rel.ok && fit && fit.ok && fit.margin && fit.margin.rmse != null && fit.margin.rmse < 0.12) errs.push(`The venue’s ${items.length} prices on this game agree with each other (fit error ${round(fit.margin.rmse, 3)} in probit units) while DIINE’s estimate disagrees with them: DIINE’s number is the outlier.`);
  if (disagreement != null && Math.abs(disagreement) > SANITY.investigateAbove) errs.push(`DIINE is ${pts(disagreement)} away from ${ref.label}, more than DIINE ever publishes without an investigation.`);
  ask('error', 'Could this result from a programming or data error?', p == null ? 'na' : errs.length ? 'fail' : 'pass', p == null ? 'No estimate.' : errs.length ? errs.join(' ') : 'No stale quote, crossed book, internal contradiction or outsized disagreement.', { detail: { quoteAgeMin: qAge == null ? null : round(qAge, 1) } });

  // 10. A cheaper contract that pays whenever this one does.
  const sideAsk = side === 'yes' ? quote.ask : quote.bid != null ? 100 - quote.bid : null;
  const dom = side === 'yes' && sideAsk != null ? dominatedBy(c, sideAsk, items) : null;
  ask('cheaper', 'Is there a cheaper contract that pays in every winning scenario?', dom ? 'fail' : 'pass', dom ? dom.text : side === 'yes' ? 'No related contract that pays in every case this one does is cheaper.' : 'Checked for Yes positions; for No, the same relation is checked through the related-markets test.');

  // Evidence required by the size of the disagreement.
  let tierNote = null;
  if (disagreement != null) {
    const a = Math.abs(disagreement);
    if (a > SANITY.tiers[2]) tierNote = `A ${pts(a)} disagreement is never published automatically.`;
    else if (a > SANITY.tiers[1] && !(book && Math.sign(p - (quote.mid ?? 50) / 100) === Math.sign(book.p - (quote.mid ?? 50) / 100))) tierNote = `A ${pts(a)} disagreement needs the sportsbook consensus on the same side as DIINE.`;
    else if (a > SANITY.tiers[0] && !(validated && model.graded >= SANITY.minGradedStrong)) tierNote = `A ${pts(a)} disagreement needs a validated model with at least ${SANITY.minGradedStrong} graded predictions.`;
  }
  const failed = Q.filter((x) => x.critical && x.verdict === 'fail');
  const needsInvestigation = p != null && ((rel && !rel.ok) || !math.ok || (disagreement != null && Math.abs(disagreement) > SANITY.investigateAbove));
  const status = !math.ok ? 'blocked' : needsInvestigation ? 'investigate' : failed.length || tierNote ? 'abstain' : 'pass';
  const investigation = needsInvestigation ? diagnose({ c, p, rel, math, fit, items, quote, qAge, book, ref, disagreement }) : null;
  return {
    ok: status === 'pass', status, statusLabel: STATUS_LABEL[status], questions: Q, failed: failed.map((x) => x.key), tierNote, investigation,
    reference: ref ? { p: ref.p, label: ref.label, kind: ref.kind, disagreement: disagreement == null ? null : round(disagreement, 4) } : null,
    pSide: pSide == null ? null : round(pSide, 4),
    verification: verificationRows({ Q, c, phase, book, booksStatus, items, rel, math, model, quote, qAge, fit, now }),
  };
}
export const STATUS_LABEL = { pass: 'All checks passed', blocked: 'Blocked: mathematically inconsistent', investigate: 'Held for investigation', abstain: 'DIINE abstains' };

function describeSet(c) {
  const [lo, hi] = c.set || [];
  const v = String(c.variable || '').split(':')[0];
  const name = v === 'margin' ? `margin (${c.teamsCode ? `${teamA(c)} minus ${teamB(c)}` : 'team A minus team B'})` : v === 'total' ? 'combined score' : v === 'teamtotal' ? `${c.team} score` : v === 'winner' ? 'winner' : v;
  const range = lo === -Infinity || lo == null ? `≤ ${hi}` : hi === Infinity || hi == null ? `≥ ${lo}` : lo === hi ? `= ${lo}` : `${lo} to ${hi}`;
  return `${name} ${range}${c.period && c.period !== 'game' ? `, ${c.period} only` : ''}, overtime ${c.overtime || 'unknown'}`;
}
const teamA = (c) => (c.teams ? c.teams[0] : 'A');
const teamB = (c) => (c.teams ? c.teams[1] : 'B');

// Where does a discrepancy come from? Checked in order of how often each cause is the real one.
export function diagnose({ c, p, rel, math, fit, items, qAge, book, ref, disagreement }) {
  const steps = [];
  if (!math.ok) steps.push({ finding: 'DIINE’s own probabilities break the containment between contracts.', origin: 'model', text: 'The estimates were not drawn from one distribution of game outcomes, or contracts were mapped to the wrong team or line (the original Baltimore error: one team’s “wins by over” strikes were read as the other team’s ladder).' });
  const interpOk = items.filter((x) => x.c.gameKey === c.gameKey);
  const unread = interpOk.filter((x) => !x.c.ok).length;
  if (unread) steps.push({ finding: `${unread} contract${unread === 1 ? '' : 's'} on this game could not be interpreted.`, origin: 'interpretation', text: 'The relations used for the check may be incomplete.' });
  const marketArbs = priceViolations(interpOk);
  if (marketArbs.length) steps.push({ finding: `The venue’s own prices break ${marketArbs.length} relation${marketArbs.length === 1 ? '' : 's'} on this game.`, origin: 'market', text: 'Part of the discrepancy may be the venue’s: checked as a structural opportunity on live books, separately from this estimate.' });
  else if (fit && fit.ok) steps.push({ finding: `The venue’s prices on this game are consistent with each other${fit.margin && fit.margin.rmse != null ? ` (fit error ${round(fit.margin.rmse, 3)})` : ''}.`, origin: 'estimate', text: `So the estimate (${pct(p)}) is the odd one out${ref ? `; the coherent reference is ${pct(ref.p)}` : ''}.` });
  if (qAge != null && qAge > SANITY.staleQuoteMin) steps.push({ finding: `Quotes are ${Math.round(qAge)} minutes old.`, origin: 'data', text: 'A stale quote can look like a discrepancy.' });
  if (book && Math.abs(p - book.p) > SANITY.tiers[1]) steps.push({ finding: `Sportsbooks price it at ${pct(book.p)}.`, origin: 'estimate', text: 'Books disagree with DIINE too, which points to DIINE.' });
  const origin = steps.find((s) => s.origin === 'model') ? 'model' : steps.find((s) => s.origin === 'estimate') ? 'estimate' : steps.find((s) => s.origin === 'interpretation') ? 'interpretation' : steps.find((s) => s.origin === 'market') ? 'market' : steps.find((s) => s.origin === 'data') ? 'data' : 'unknown';
  return {
    question: `Why does DIINE’s ${pct(p)} for “${c.text}” disagree with ${rel && !rel.ok ? `the ${pct(rel.lower)}–${pct(rel.upper)} the game’s other prices allow` : ref ? ref.label : 'the market'}?`,
    disagreement: disagreement == null ? null : round(disagreement, 4), steps, likelyOrigin: origin,
    conclusion: origin === 'market' ? 'Possibly the venue’s inconsistency; the estimate is held until a structural check confirms it on live books.' : 'Treated as DIINE’s error until shown otherwise: nothing is published.',
  };
}

function verificationRows({ Q, c, phase, book, booksStatus, items, rel, math, model, quote, qAge, fit, now }) {
  const v = (k) => Q.find((x) => x.key === k);
  const row = (key, label, status, text, detail = null) => ({ key, label, status, text, detail });
  const st = (x) => (x.verdict === 'pass' ? 'pass' : x.verdict === 'na' ? 'na' : 'fail');
  const related = items.filter((x) => x.c.gameKey === c.gameKey && x.c.market !== c.market && x.c.ok).map((x) => ({ market: x.c.market, ticker: x.c.ticker, text: x.c.text, bid: x.bid, ask: x.ask, mid: x.mid, observedAt: x.observedAt, relation: relationOf(c, x.c) }));
  return [
    row('contract', 'Contract interpretation', st(v('contract')), v('contract').finding, v('contract').detail),
    row('status', 'Game status', phase && phase.phase === 'pregame' ? 'pass' : 'fail', v('status').finding, phase),
    row('injuries', 'Injury reports', book ? 'indirect' : 'unavailable', book ? 'No direct injury or lineup feed. Sportsbook lines, which move on injury news, are the only coverage, so DIINE stays close to them.' : 'No injury or lineup feed, and no sportsbook lines that would reflect them. DIINE can’t account for absences, so it abstains on independent estimates.'),
    row('related', 'Related market consistency', st(v('related')), v('related').finding, { bounds: rel, related }),
    row('sportsbook', 'Sportsbook comparison', st(v('sportsbook')), v('sportsbook').finding, { consensus: book, feed: booksStatus }),
    row('math', 'Mathematical consistency', st(v('math')), v('math').finding, math),
    row('freshness', 'Data freshness', qAge != null && qAge <= SANITY.staleQuoteMin ? 'pass' : 'fail', `Venue quote ${qAge == null ? 'time unknown' : `${round(qAge, 1)} min old`}${quote.observedAt ? ` (${new Date(quote.observedAt).toISOString().slice(11, 16)} UTC)` : ''}${book && book.at ? `; sportsbook consensus ${Math.round((now - book.at) / 60e3)} min old` : ''}.`, { quoteAt: quote.observedAt || null, booksAt: book ? book.at : null }),
    row('validation', 'Model validation', model && model.status === 'validated' ? 'pass' : 'fail', model ? `${model.label}: ${model.statusLabel || model.status}${model.graded != null ? ` (${model.graded} graded predictions on ${model.games} games)` : ''}.` : 'No model.', { model, fit: fit && fit.ok ? { method: fit.method, margin: fit.margin, total: fit.total } : null }),
  ];
}
function relationOf(a, b) {
  if (a.variable !== b.variable) return 'different variable';
  const [a0, a1] = a.set; const [b0, b1] = b.set;
  if (a0 >= b0 && a1 <= b1) return 'this ⊆ that';
  if (b0 >= a0 && b1 <= a1) return 'that ⊆ this';
  if (a1 < b0 || b1 < a0) return 'can’t both happen';
  return 'overlap';
}
