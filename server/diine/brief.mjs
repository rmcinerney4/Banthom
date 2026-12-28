// The opportunity brief: everything a reader needs to judge an opportunity in a few seconds, built only
// from the evaluation's own numbers and DIINE's own records (no invented figures):
//   what was detected · why it matters · the market's probability · a fair probability when the calibration
//   test supports one · net return after fees · liquidity · confidence (a checklist, not a probability) and
//   the evidence for it · risks · time sensitivity (how long DIINE has seen it, how fresh the books are, how
//   long similar opportunities have lasted) · steps to evaluate or execute it · links.
import { round } from './stats.mjs';

const VN = { kalshi: 'Kalshi', polymarket: 'Polymarket' };
const c = (x) => (x == null ? '—' : `${Math.abs(x - Math.round(x)) < 0.05 ? Math.round(x) : x.toFixed(1)}¢`);
const usd = (x) => (x == null ? '—' : `${x < 0 ? '−' : ''}$${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const mins = (m) => (m == null ? null : m < 1 ? 'under a minute' : m < 90 ? `${Math.round(m)} min` : m < 48 * 60 ? `${(m / 60).toFixed(m < 600 ? 1 : 0)} h` : `${Math.round(m / 1440)} days`);
const sideName = (s) => (s === 'yes' ? 'Yes' : 'No');
const titleOf = (m) => (m.multi ? `${m.eventTitle}: ${m.label}` : m.eventTitle || m.label);

// Median lifetime of finished opportunities of the same kind and class in DIINE's records.
export function lifetimeStats(history, kind, cls) {
  const xs = (history || []).filter((h) => h.kind === kind && h.class === cls).map((h) => h.minutes).sort((a, b) => a - b);
  if (xs.length < 5) return { n: xs.length, median: null };
  return { n: xs.length, median: round(xs[xs.length >> 1], 1), p25: round(xs[Math.floor(xs.length * 0.25)], 1), p75: round(xs[Math.floor(xs.length * 0.75)], 1) };
}

function timeOf(o, { now, seen, history, bookAges }) {
  const s = seen || { firstSeen: o.evaluatedAt, checks: 1 };
  const persisted = (now - s.firstSeen) / 60e3;
  const closesIn = o.lockupDays != null ? o.lockupDays * 24 : null;
  const life = lifetimeStats(history, o.kind, o.class);
  const ages = (bookAges || []).filter((a) => a != null);
  const oldest = ages.length ? Math.max(...ages) : (now - o.evaluatedAt) / 1000;
  let urgency = 'Low';
  if (o.class === 'arbitrage' || o.class === 'unconfirmed') urgency = life.median != null && persisted >= life.median ? 'High' : 'Medium';
  if (o.kind === 'value') urgency = closesIn != null && closesIn < 24 ? 'High' : 'Medium';
  if (o.kind === 'lag') urgency = 'High';
  const bits = [`First seen ${mins(persisted)} ago, in ${s.checks} ${s.checks === 1 ? 'check' : 'checks'}.`];
  bits.push(`Order books read ${oldest < 90 ? `${Math.round(oldest)} s` : mins(oldest / 60)} ago${o.live ? ' (Polymarket leg live)' : ''}.`);
  if (life.median != null) bits.push(`Similar ${o.kind === 'basket' ? 'outcome-set' : o.kind} opportunities in DIINE’s records lasted a median of ${mins(life.median)} (${life.n} seen).`);
  else bits.push('Not enough finished opportunities of this kind yet to say how long they usually last.');
  if (closesIn != null) bits.push(`The market closes in ${mins(closesIn * 60)}.`);
  return { firstSeenAt: s.firstSeen, checks: s.checks, persistedMinutes: round(persisted, 1), bookAgeSeconds: Math.round(oldest), closesInHours: closesIn == null ? null : round(closesIn, 1), typicalLifeMinutes: life.median, typicalLifeN: life.n, urgency, text: bits.join(' ') };
}

function pairChecks(o, seen) {
  const d = o.detail || {};
  return [
    { ok: o.pairStatus === 'verified', text: o.pairStatus === 'verified' ? 'A reviewer verified the two contracts as the same question.' : 'The pair is matched from titles, numbers and dates, not verified by a reviewer.' },
    { ok: !!d.booksFresh, text: d.booksFresh ? 'Both order books were read within two minutes.' : 'An order book is more than two minutes old.' },
    { ok: !!d.feesModeled, text: d.feesModeled ? 'Both taker fees come from the venues’ published schedules for these markets.' : 'A fee had to be estimated.' },
    { ok: (seen ? seen.checks : 1) >= 2, text: (seen ? seen.checks : 1) >= 2 ? `Still there after ${seen.checks} checks.` : 'Seen in one check so far.' },
    { ok: o.beatsRiskFree !== false && (o.netUsd || 0) >= 1, text: o.beatsRiskFree === false ? 'Returns less than Treasury bills over the lockup.' : (o.netUsd || 0) < 1 ? 'Nets under $1 at the depth available.' : 'Nets at least $1 and beats Treasury bills over the lockup.' },
  ];
}

export function confidenceOf(checks) {
  const fails = checks.filter((x) => !x.ok).length;
  return fails === 0 ? 'High' : fails === 1 ? 'Medium' : 'Low';
}

export function briefFor(o, ctx = {}) {
  const now = ctx.now || Date.now();
  const d = o.detail || {};
  const best = d.best || null;
  const links = [];
  for (const m of o.markets || []) {
    if (m.url) links.push({ label: `${VN[m.venue]}: ${titleOf(m)}`, href: m.url, external: true });
  }
  const time = timeOf(o, { now, seen: ctx.seen, history: ctx.history, bookAges: ctx.bookAges });
  const b = { kind: o.kind, class: o.class, links, time, fair: null, evidence: [], risks: [...(o.risks || [])] };

  if (o.kind === 'pair') {
    const k = o.markets.find((m) => m.venue === 'kalshi');
    const p = o.markets.find((m) => m.venue === 'polymarket');
    b.marketProb = { kalshi: k ? k.mid : null, polymarket: p ? p.mid : null, text: `Kalshi ${c(k && k.mid)}, Polymarket ${c(p && p.mid)} (Yes midpoints)` };
    const checks = pairChecks(o, ctx.seen);
    b.confidence = { label: confidenceOf(checks), checks, basis: 'A checklist of verifiable conditions, not a probability.' };
    if (best) {
      const perSet = best.legs.reduce((a, l) => a + (l.avgPrice || 0), 0) + (best.feesUsd / best.sets) * 100;
      const thin = best.legs.reduce((a, l) => ((l.fills && l.fills[0] && (!a || l.fills[0].size < a.fills[0].size)) ? l : a), null);
      b.what = `${sideName(best.legs[0].side)} on ${VN[best.legs[0].venue]} plus ${sideName(best.legs[1].side)} on ${VN[best.legs[1].venue]} costs ${c(perSet)} all-in for a set that pays $1.`;
      b.why = o.class === 'arbitrage' ? `A hedged set that pays $1 whichever way the question resolves, for less than $1 after fees: ${usd(o.netUsd)} on ${usd(o.capitalUsd)} (${o.returnPct}%).` : `On paper the set is profitable after fees (${usd(o.netUsd)}), but ${checks.filter((x) => !x.ok).map((x) => x.text.charAt(0).toLowerCase() + x.text.slice(1).replace(/\.$/, '')).join('; ')}.`;
      b.net = { usd: o.netUsd, pct: o.returnPct, annualizedPct: o.annualizedPct, perSetCents: round(perSet, 2), beatsRiskFree: o.beatsRiskFree };
      b.liquidity = { sets: best.sets, capitalUsd: o.capitalUsd, text: `The books fill ${Math.floor(best.sets).toLocaleString('en-US')} sets before the next one would cost more than it pays${thin ? `; the thinnest leg is ${VN[thin.venue]} ${sideName(thin.side)} with ${Math.floor(thin.fills[0].size).toLocaleString('en-US')} at its best price` : ''}.` };
      b.evidence = best.legs.map((l) => `${VN[l.venue]} ${sideName(l.side)}: ${Math.floor(l.qty).toLocaleString('en-US')} at an average ${c(l.avgPrice)}, ${usd(l.costUsd)} plus ${usd(l.feeUsd)} fee.`);
      const first = thin || best.legs[0];
      const other = best.legs.find((l) => l !== first) || best.legs[1];
      b.steps = [
        `Read both rulebooks and confirm they settle the same question: deadline, data source and edge cases (postponement, ties, revisions).${o.pairStatus === 'verified' ? ' A reviewer has verified this pair, but rules can change.' : ''}`,
        `Refresh both order books. The set works while ${VN[best.legs[0].venue]} ${sideName(best.legs[0].side)} plus ${VN[best.legs[1].venue]} ${sideName(best.legs[1].side)} cost under $1 together after fees; at the last check that was ${c(perSet)}.`,
        `Size to at most ${Math.floor(best.sets).toLocaleString('en-US')} sets (about ${usd(o.capitalUsd)}), and less if the books have thinned.`,
        `Place the thinner leg first (${VN[first.venue]} ${sideName(first.side)}, limit ${c(first.fills && first.fills.length ? first.fills[first.fills.length - 1].price : first.best)}), then the other at once (${VN[other.venue]} ${sideName(other.side)}, limit ${c(other.fills && other.fills.length ? other.fills[other.fills.length - 1].price : other.best)}). If the second leg doesn’t fill, the first is an open directional position: decide in advance whether to unwind it.`,
        'Hold both legs to settlement. Kalshi settles in US dollars and Polymarket in USDC; account for the cost and time of moving money between them.',
      ];
    } else {
      const cheapest = (d.strategies || []).filter((s) => s.allInCents != null).sort((a, x) => a.allInCents - x.allInCents)[0];
      b.what = `The venues price this ${Math.abs(o.priceDiffPp ?? 0).toFixed(1)} pp apart.`;
      b.why = cheapest ? `The cheapest hedged set costs ${c(cheapest.allInCents)} per $1 after spreads and fees, so the gap doesn’t survive costs. A gap this size can mean the venues disagree, or that the contracts differ.` : 'An order book was empty on one side, so no hedged set could be priced.';
      b.net = { usd: null, pct: null };
      b.liquidity = { sets: 0, capitalUsd: null, text: 'No profitable depth.' };
      b.steps = ['Not executable as a hedge at current prices.', 'Compare the two rulebooks: a persistent gap often means the contracts settle on different terms.', 'Watch whether the gap narrows or widens over the next checks.'];
    }
  } else if (o.kind === 'basket') {
    const checks = [
      { ok: false, text: 'Relies on the venue’s rules that the outcomes are mutually exclusive (and, for “all Yes”, exhaustive); DIINE can’t verify that.' },
      { ok: !!d.booksFresh, text: d.booksFresh ? 'All order books were read within two minutes.' : 'Some order books are more than two minutes old.' },
      { ok: !!d.feesModeled, text: d.feesModeled ? 'Fees from the venue’s published schedule.' : 'A fee had to be estimated.' },
      { ok: (ctx.seen ? ctx.seen.checks : 1) >= 2, text: (ctx.seen ? ctx.seen.checks : 1) >= 2 ? `Still there after ${ctx.seen.checks} checks.` : 'Seen in one check so far.' },
    ];
    b.confidence = { label: confidenceOf(checks), checks, basis: 'A checklist of verifiable conditions, not a probability.' };
    b.marketProb = { sumAsks: d.sumAsksCents ?? null, sumBids: d.sumBidsCents ?? null, text: `Best Yes prices across ${d.outcomes} outcomes sum to ${c(d.sumAsksCents)} (asks) and ${c(d.sumBidsCents)} (bids).` };
    if (best) {
      b.what = `${best.name} costs ${c((best.costUsd / best.sets) * 100)} per set before fees.`;
      b.why = `${best.needsExhaustive ? 'Pays $1 if exactly one outcome resolves Yes' : `Pays at least ${usd((best.payoutCents || 100) / 100)} if at most one outcome resolves Yes`}: ${usd(o.netUsd)} net on ${usd(o.capitalUsd)} at the depth available.`;
      b.net = { usd: o.netUsd, pct: o.returnPct, annualizedPct: o.annualizedPct, beatsRiskFree: o.beatsRiskFree };
      b.liquidity = { sets: best.sets, capitalUsd: o.capitalUsd, text: `${Math.floor(best.sets).toLocaleString('en-US')} sets at the depth in the books.` };
      b.steps = [
        `Read the event’s rules: confirm only one outcome can resolve Yes${best.needsExhaustive ? ', and that the listed outcomes cover every possibility' : ''}.`,
        'Refresh every outcome’s order book; the set needs all legs at or below the prices shown.',
        `Size to at most ${Math.floor(best.sets).toLocaleString('en-US')} sets and buy each leg with a limit order.`,
        'An unfilled leg leaves the rest as directional positions: decide in advance how to handle it.',
        'Hold to settlement.',
      ];
    } else {
      b.what = 'Outcome prices don’t add up to $1.';
      b.why = 'No set is profitable after depth and fees, so this is a pricing inconsistency, not arbitrage.';
      b.net = { usd: null };
      b.liquidity = { sets: 0, text: 'No profitable depth.' };
      b.steps = ['Not executable as a set at current prices.', 'Check the event rules for outcomes that can both resolve Yes, or an outcome not listed.'];
    }
  } else if (o.kind === 'lag') {
    b.confidence = { label: 'Low', checks: [{ ok: false, text: 'One leg only: a price move that hasn’t reached the other venue is a directional bet, not a hedge.' }], basis: 'A checklist of verifiable conditions, not a probability.' };
    b.what = (o.detail && o.detail.reasons && o.detail.reasons[0]) || 'One venue moved; the other didn’t.';
    b.why = 'The slower venue may catch up, or the two may price the question differently for lasting reasons.';
    b.marketProb = { text: o.markets.map((m) => `${VN[m.venue]} ${c(m.mid)}`).join(', ') };
    b.net = { usd: null };
    b.liquidity = { text: 'Not evaluated: not a hedged trade.' };
    b.steps = ['Check what moved the first venue (news, a result).', 'Compare the rulebooks: the contracts may differ.', 'Any position is directional: the full stake is at risk.'];
  } else if (o.kind === 'value') {
    const v = o.value;
    const cal = o.calibration || {};
    const checks = [
      { ok: true, text: `The calibration model beat the raw price out of sample on ${cal.oosMarkets} resolved ${VN[o.venues[0]]} markets (Brier ${cal.brierMarket} → ${cal.brierModel}).` },
      { ok: cal.returnsLo > 0, text: `Simulated bets under the same rule returned ${(cal.meanReturn * 100).toFixed(1)}% per dollar out of sample (90% interval ${(cal.returnsLo * 100).toFixed(1)}% to ${(cal.returnsHi * 100).toFixed(1)}%, ${cal.bets} bets).` },
      { ok: v.edgeLo > 0, text: v.edgeLo > 0 ? `The modeled edge stays positive across the model’s 90% interval (${c(v.edgeLo)} to ${c(v.edgeHi)}).` : `The modeled edge’s 90% interval reaches ${c(v.edgeLo)}.` },
      { ok: (ctx.seen ? ctx.seen.checks : 1) >= 2, text: (ctx.seen ? ctx.seen.checks : 1) >= 2 ? `Still there after ${ctx.seen.checks} checks.` : 'Seen in one check so far.' },
    ];
    b.confidence = { label: confidenceOf(checks), checks, basis: 'A checklist of verifiable conditions; the fair probability is a model estimate with its interval, not a certainty.' };
    const m = o.markets[0];
    b.marketProb = { cents: m.mid, text: `${c(m.mid)} Yes midpoint (bid ${c(m.bid)}, ask ${c(m.ask)})` };
    b.fair = { cents: v.fair.q, lo: v.fair.lo, hi: v.fair.hi, basis: `Logistic recalibration of ${VN[o.venues[0]]} prices, fitted on ${cal.markets} resolved markets; 90% interval from the parameter uncertainty.` };
    b.what = `${sideName(v.side)} costs ${c(v.costCents)} after the taker fee; the calibration model puts its fair value at ${c(v.side === 'yes' ? v.fair.q : 100 - v.fair.q)}.`;
    b.why = `Prices like this one have, in ${VN[o.venues[0]]}’s resolved markets, resolved ${v.side === 'yes' ? 'Yes' : 'No'} more often than the price implies. Modeled edge ${c(v.edgeCents)} per contract (${v.returnPct}% of the cost); in ${Math.round(v.posteriorPositive * 100)}% of draws from the model’s uncertainty the edge is positive.`;
    b.net = { usd: null, perContractCents: v.edgeCents, pct: v.returnPct, expected: true };
    b.liquidity = { text: o.depthText || 'Depth not read.', depthUsd: o.depthUsd ?? null };
    b.evidence = [`Fair value ${c(v.fair.q)} Yes (90% ${c(v.fair.lo)}–${c(v.fair.hi)}) against ${c(m.mid)} on the market.`, `Cost ${c(v.priceCents)} plus ${c(v.feeCents)} taker fee per contract.`];
    b.risks = [`Directional: if ${sideName(v.side)} loses, the whole stake is lost.`, 'The model knows only the price and the time to close: it has no view of news or of this market’s specifics, and any edge is small and statistical, across many markets.', 'Past calibration may not hold in future markets.', ...(o.risks || [])];
    b.steps = [
      'Treat this as one of many small statistical bets, not a call on this question.',
      `Check for news since the price was read: the model can’t see it.`,
      `Use a limit order at or below ${c(v.priceCents)} for ${sideName(v.side)}; above ${c(v.side === 'yes' ? v.fair.q - v.feeCents : 100 - v.fair.q - v.feeCents)} the modeled edge is gone.`,
      'Keep size small relative to the depth near the price.',
    ];
  }
  if (!b.confidence) b.confidence = { label: 'Low', checks: [], basis: 'Not evaluated.' };
  return b;
}
