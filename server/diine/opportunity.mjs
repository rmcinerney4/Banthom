// DIINE opportunity engine: pure functions, no I/O.
//
// Fee models (checked against the venues' published schedules, Dec 2026):
// - Kalshi: taker fee = round up(M × 0.07 × C × P × (1 − P)) to the next cent, where P is the price in
//   dollars, C the contracts and M the series fee_multiplier (1 unless the series says otherwise).
//   Series with fee_type "flat" use a separate table that DIINE does not model.
// - Polymarket: taker fee = C × rate × (p × (1 − p))^exponent in USDC, rounded to 5 decimals, from the
//   market's feeSchedule (Gamma API). Makers pay no fee. When a market has no feeSchedule, DIINE uses
//   the published category rate and marks the fee as estimated.
// Deposit, withdrawal, network and currency-conversion costs are not modeled.

const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

export function kalshiTakerFee(contracts, priceCents, fee = {}) {
  const { multiplier = 1, type = 'quadratic' } = fee;
  if (type === 'flat') return { usd: null, modeled: false };
  if (!(contracts > 0)) return { usd: 0, modeled: true };
  const p = priceCents / 100;
  const raw = multiplier * 0.07 * contracts * p * (1 - p);
  return { usd: Math.ceil(raw * 100 - 1e-9) / 100, modeled: true };
}

// Published Polymarket taker rates by category (docs.polymarket.com/trading/fees), keyed by
// Banthom's Polymarket sections. Used only when a market carries no feeSchedule of its own.
export const POLYMARKET_CATEGORY_RATE = {
  Crypto: 0.07, Sports: 0.05, Esports: 0.05, Finance: 0.04, Earnings: 0.04, Politics: 0.04, Elections: 0.04,
  Economy: 0.05, Culture: 0.05, 'Climate & Science': 0.05, Tech: 0.04, Mentions: 0.04, Geopolitics: 0, World: 0, Other: 0.05,
};

export function polymarketTakerFee(shares, priceCents, fee = {}) {
  const { rate = 0, exponent = 1, enabled = true } = fee;
  if (!enabled || !rate || !(shares > 0)) return { usd: 0, modeled: true };
  const p = priceCents / 100;
  return { usd: Math.round(shares * rate * Math.pow(p * (1 - p), exponent) * 1e5) / 1e5, modeled: true };
}

export const feeFor = (venue, fee) => (venue === 'kalshi'
  ? (c, p) => kalshiTakerFee(c, p, fee)
  : (c, p) => polymarketTakerFee(c, p, fee));

// The price, in cents, paid to buy one unit of `side` from a Yes order book.
// Buying Yes lifts the Yes asks; buying No hits the Yes bids at 100 − bid.
export function levelsToBuy(book, side) {
  if (!book) return [];
  if (side === 'yes') return (book.asks || []).map((l) => ({ price: l.price, size: l.size })).sort((a, b) => a.price - b.price);
  return (book.bids || []).map((l) => ({ price: Math.round((100 - l.price) * 1e4) / 1e4, size: l.size })).sort((a, b) => a.price - b.price);
}

// Walks several order books at once, buying one unit from each leg per "set", for as long as a set
// costs less than its guaranteed payout after taker fees. legs: [{ levels, fee: (contracts, cents) => {usd, modeled} }].
// payoutCents: what one complete set is guaranteed to pay (100 for a hedged pair).
export function basketDepth(legs, payoutCents = 100, { maxSets = 100000 } = {}) {
  if (!legs.length || legs.some((l) => !l.levels.length)) return { sets: 0, reason: 'A leg has no orders to buy from.' };
  const idx = legs.map(() => 0);
  const left = legs.map((l) => l.levels[0].size);
  const fills = legs.map(() => []);
  let sets = 0;
  for (;;) {
    if (legs.some((l, i) => idx[i] >= l.levels.length)) break;
    const prices = legs.map((l, i) => l.levels[idx[i]].price);
    // Marginal fee per unit at these prices, before rounding.
    const unitFee = legs.reduce((s, l, i) => s + unitFeeRaw(l, prices[i]), 0);
    const unitCost = prices.reduce((a, b) => a + b, 0) + unitFee * 100;
    if (unitCost >= payoutCents) break;
    const q = Math.min(...left, maxSets - sets);
    if (!(q > 0)) break;
    legs.forEach((l, i) => {
      const f = fills[i];
      const last = f[f.length - 1];
      if (last && last.price === prices[i]) last.size += q; else f.push({ price: prices[i], size: q });
      left[i] -= q;
      if (left[i] <= 1e-9) { idx[i]++; if (idx[i] < l.levels.length) left[i] = l.levels[idx[i]].size; }
    });
    sets += q;
    if (sets >= maxSets) break;
  }
  if (!sets) return { sets: 0, reason: 'No set of orders costs less than the payout after fees.' };
  // Exact fees on what was filled: one charge per price level per leg (conservative for Kalshi's rounding).
  let cost = 0;
  let fees = 0;
  let feesModeled = true;
  const legOut = legs.map((l, i) => {
    const c = fills[i].reduce((s, x) => s + x.size * x.price / 100, 0);
    let fl = 0;
    for (const x of fills[i]) {
      const r = l.fee(x.size, x.price);
      if (r.usd == null) feesModeled = false; else fl += r.usd;
    }
    cost += c;
    fees += fl;
    const qty = fills[i].reduce((s, x) => s + x.size, 0);
    return { fills: fills[i], qty: round(qty, 4), costUsd: round(c, 4), feeUsd: round(fl, 4), avgPrice: round((c / qty) * 100, 3) };
  });
  const payout = sets * payoutCents / 100;
  return { sets: round(sets, 4), payoutUsd: round(payout, 2), costUsd: round(cost, 2), feesUsd: round(fees, 2), feesModeled, grossUsd: round(payout - cost, 2), netUsd: round(payout - cost - fees, 2), legs: legOut };
}
function unitFeeRaw(leg, cents) {
  // Fee for one unit before any rounding, used only to decide where to stop walking.
  if (leg.unitFee) return leg.unitFee(cents);
  const r = leg.fee(1000, cents);
  return r.usd == null ? 0 : r.usd / 1000;
}

// ---------------------------------------------------------------- Opportunity types
// Three classes. Only "arbitrage" is a fully hedged, verified set that is positive after fees, spreads and
// depth and earns more than the cost of tying up the capital. Unusual trading is reported by the activity
// scanner, never here.
export const CLASSES = {
  arbitrage: 'Arbitrage (modeled)',
  unconfirmed: 'Arbitrage, unconfirmed',
  mispricing: 'Potential mispricing',
  value: 'Directional value (modeled)',
};
// Old class names, still accepted by the API filter.
export const CLASS_ALIASES = { executable: 'arbitrage', potential: 'unconfirmed', statistical: 'mispricing' };

// Annual return on 3-month US Treasury bills, the yardstick for whether an arbitrage is worth its
// lockup (about 4.3% in early December 2026; set DIINE_RISK_FREE_RATE, in percent, to update it).
export const RISK_FREE = (() => { const v = Number(process.env.DIINE_RISK_FREE_RATE); return Number.isFinite(v) && v >= 0 && v < 50 ? v / 100 : 0.043; })();
export const MIN_NET_USD = (() => { const v = Number(process.env.DIINE_MIN_ARB_USD); return Number.isFinite(v) && v >= 0 ? v : 1; })();

// Signs that a suggested pair's two contracts pay on opposite outcomes (for example "Before Dec 31" against
// "No release by December 31"): prices that add up to about $1 while far apart, or one title phrased as the
// negation of the other. Such pairs show huge "gaps" that are not arbitrage.
const NEG = /(^|[^a-z])(no|not|won['’]t|will not|none|never|fails?|without|neither)([^a-z]|$)/i;
export function pairPolarity(pair) {
  const k = pair.k;
  const p = pair.p;
  if (!k || !p || k.mid == null || p.mid == null) return { suspect: false };
  const total = k.mid + p.mid;
  const gap = Math.abs(k.mid - p.mid);
  const spreads = (k.ask != null && k.bid != null ? k.ask - k.bid : 4) + (p.ask != null && p.bid != null ? p.ask - p.bid : 4);
  const complementary = Math.abs(total - 100) <= Math.max(4, spreads);
  const textOf = (r) => `${r.multi ? r.label : r.eventTitle || r.label || ''}`;
  const negation = NEG.test(textOf(k)) !== NEG.test(textOf(p));
  const suspect = complementary && (gap >= 40 || (negation && gap >= 20));
  return {
    suspect, complementary, negation, sumCents: round(total, 1), gapPp: round(gap, 1),
    reason: suspect ? `Prices add up to ${round(total, 1)}¢ while ${round(gap, 1)} pp apart${negation ? ', and one title reads as the negation of the other' : ''}: these contracts probably pay on opposite outcomes.` : null,
  };
}

export const RESTRICTIONS = [
  'Polymarket (international) does not accept orders from the United States and several other countries; see its geoblock list.',
  'Kalshi accepts only verified account holders in the jurisdictions it serves.',
  'Kalshi settles in US dollars; Polymarket settles in USDC on Polygon. Moving money between them takes time and can cost fees not modeled here.',
];

const DAYMS = 86400e3;
const lockupDays = (closes, now) => (closes == null ? null : Math.max(0, (closes - now) / DAYMS));

// A Kalshi–Polymarket pair: buy Yes on one venue and No on the other. If the two contracts settle the
// same way, exactly one leg pays $1 per set. pair: { id, status ('verified'|'suggested'), k: row, p: row }.
// books: { kalshi, polymarket }; fees: { kalshi: {multiplier,type}, polymarket: {rate,exponent,enabled,estimated} }.
export function evaluatePair(pair, books, fees, { now = Date.now(), staleMs = 120e3 } = {}) {
  const kFee = feeFor('kalshi', fees.kalshi || {});
  const pFee = feeFor('polymarket', fees.polymarket || {});
  const strategies = [
    { name: 'Buy Yes on Kalshi, No on Polymarket', legs: [{ venue: 'kalshi', side: 'yes' }, { venue: 'polymarket', side: 'no' }] },
    { name: 'Buy No on Kalshi, Yes on Polymarket', legs: [{ venue: 'kalshi', side: 'no' }, { venue: 'polymarket', side: 'yes' }] },
  ].map((s) => {
    const legs = s.legs.map((l) => ({ ...l, levels: levelsToBuy(books[l.venue], l.side), fee: l.venue === 'kalshi' ? kFee : pFee }));
    const topCost = legs.every((l) => l.levels.length) ? legs.reduce((a, l) => a + l.levels[0].price, 0) : null;
    // Cost of one set at the best prices including the taker fee per unit (before per-order rounding).
    const allIn = legs.every((l) => l.levels.length) ? legs.reduce((a, l) => a + l.levels[0].price + unitFeeRaw(l, l.levels[0].price) * 100, 0) : null;
    const depth = basketDepth(legs, 100);
    return { ...s, topCostCents: topCost, allInCents: round(allIn, 2), ...depth, legs: legs.map((l, i) => ({ venue: l.venue, side: l.side, best: l.levels[0] ? l.levels[0].price : null, ...(depth.legs ? depth.legs[i] : {}) })) };
  });
  const best = strategies.reduce((a, b) => ((b.netUsd ?? -Infinity) > (a.netUsd ?? -Infinity) ? b : a));
  const gapPp = pair.k.mid != null && pair.p.mid != null ? round(pair.k.mid - pair.p.mid, 1) : null;
  const fresh = ['kalshi', 'polymarket'].every((v) => books[v] && now - books[v].observedAt <= staleMs);
  const feesOk = best.feesModeled !== false && !(fees.polymarket && fees.polymarket.estimated);
  const closes = Math.max(pair.k.closes || 0, pair.p.closes || 0) || null;
  const days = lockupDays(closes, now);
  const positive = (best.netUsd || 0) > 0 && best.sets >= 1;
  const capital = best.sets ? round(best.costUsd + best.feesUsd, 2) : null;
  const econ = economics(best.sets ? best.netUsd : null, capital, days);
  let cls;
  const reasons = [];
  if (positive && pair.status === 'verified' && fresh && feesOk && econ.worthIt) cls = 'arbitrage';
  else if (positive) {
    cls = 'unconfirmed';
    if (pair.status !== 'verified') reasons.push('The pair is suggested from titles and has not been verified as the same contract.');
    if (!fresh) reasons.push('One of the order books is more than two minutes old.');
    if (!feesOk) reasons.push('A fee could not be modeled exactly.');
    if (!econ.worthIt) reasons.push(econ.why);
  } else if (gapPp != null && Math.abs(gapPp) >= 3) {
    cls = 'mispricing';
    reasons.push('The midpoints differ, but no set of orders is profitable after crossing the spread and paying fees.');
  } else cls = null;
  return {
    kind: 'pair', class: cls, classLabel: cls ? CLASSES[cls] : null, reasons,
    gapPp, best: best.sets ? best : null, strategies,
    capitalUsd: capital, netUsd: best.sets ? best.netUsd : null,
    returnPct: capital ? round((best.netUsd / capital) * 100, 2) : null,
    lockupDays: days == null ? null : round(days, 1),
    annualizedPct: econ.annualizedPct,
    beatsRiskFree: econ.beatsRiskFree,
    maxLossIfDifferentUsd: capital, // if the contracts settle differently, both legs can lose
    booksFresh: fresh, feesModeled: feesOk,
    compatibility: pair.status === 'verified' ? 'Verified by a reviewer as the same question' : 'Suggested from matching titles, numbers and dates; not verified',
  };
}

// Whether a positive set is worth doing: a net of at least MIN_NET_USD and an annualized return above
// Treasury bills over the same lockup (capital tied up until the latest close earns nothing else).
export function economics(net, capital, days) {
  const annualizedPct = capital && days != null ? round((net / capital) * (365 / Math.max(days, 1)) * 100, 1) : null;
  const beatsRiskFree = annualizedPct == null ? null : annualizedPct > RISK_FREE * 100;
  let why = null;
  if (net != null && net < MIN_NET_USD) why = `The net at this depth is under $${MIN_NET_USD}, less than the cost of placing and settling the orders.`;
  else if (beatsRiskFree === false) why = `It earns ${annualizedPct}% a year over the lockup, less than ${round(RISK_FREE * 100, 1)}% on 3-month Treasury bills.`;
  return { annualizedPct, beatsRiskFree, worthIt: net != null && !why, why };
}

// One venue, one mutually exclusive event. Buying No on every outcome pays $1 for each outcome that
// does not happen: at least n − 1 dollars per set if at most one outcome resolves Yes. That holds
// whether or not the listed outcomes cover every possibility, but relies on the venue's
// "mutually exclusive" flag. Buying Yes on every outcome pays $1 only if exactly one resolves Yes,
// which also needs the outcome list to be exhaustive, so it is never classed as executable.
export function evaluateBasket(event, rows, books, fee, { venue, now = Date.now(), staleMs = 120e3 } = {}) {
  const feeFn = feeFor(venue, fee || {});
  const n = rows.length;
  const make = (side) => rows.map((r) => ({ id: r.id, label: r.label, levels: levelsToBuy(books[r.id], side), fee: feeFn }));
  const allInOf = (legs) => (legs.every((l) => l.levels.length) ? round(legs.reduce((a, l) => a + l.levels[0].price + unitFeeRaw(l, l.levels[0].price) * 100, 0), 2) : null);
  const allNo = { ...basketDepth(make('no'), 100 * (n - 1)), allInCents: allInOf(make('no')), payoutCents: 100 * (n - 1) };
  const allYes = { ...basketDepth(make('yes'), 100), allInCents: allInOf(make('yes')), payoutCents: 100 };
  const sumBids = rows.every((r) => r.bid != null) ? round(rows.reduce((a, r) => a + r.bid, 0), 2) : null;
  const sumAsks = rows.every((r) => r.ask != null) ? round(rows.reduce((a, r) => a + r.ask, 0), 2) : null;
  const fresh = rows.every((r) => books[r.id] && now - books[r.id].observedAt <= staleMs);
  const closes = Math.max(...rows.map((r) => r.closes || 0)) || null;
  const days = lockupDays(closes, now);
  const pick = (allNo.netUsd || 0) >= (allYes.netUsd || 0) ? { name: `Buy No on all ${n} outcomes`, ...allNo, needsExhaustive: false } : { name: `Buy Yes on all ${n} outcomes`, ...allYes, needsExhaustive: true };
  const positive = (pick.netUsd || 0) > 0 && pick.sets >= 1;
  const capital = pick.sets ? round(pick.costUsd + pick.feesUsd, 2) : null;
  const econ = economics(pick.sets ? pick.netUsd : null, capital, days);
  const reasons = [];
  let cls = null;
  // An outcome set rests on the venue's rules (exclusivity, and for "all Yes" exhaustiveness), which DIINE
  // can't verify, so it is never classed as confirmed arbitrage.
  if (positive) {
    cls = 'unconfirmed';
    if (!pick.needsExhaustive && event.exclusive) reasons.push('Relies on the venue’s “mutually exclusive” flag: if two outcomes can both resolve Yes, the set can lose money. Read the event rules.');
    if (pick.needsExhaustive) reasons.push('Pays only if exactly one listed outcome resolves Yes, so the outcome list must cover every possibility.');
    if (!fresh) reasons.push('Some order books are more than two minutes old.');
    if (pick.feesModeled === false || (fee && fee.estimated)) reasons.push('A fee could not be modeled exactly.');
    if (!econ.worthIt) reasons.push(econ.why);
  } else if ((sumAsks != null && sumAsks < 99) || (sumBids != null && sumBids > 101)) {
    cls = 'mispricing';
    reasons.push(`Top-of-book prices across outcomes sum to ${sumAsks != null && sumAsks < 99 ? `${sumAsks}¢ (asks)` : `${sumBids}¢ (bids)`}, but no set is profitable after depth and fees.`);
  }
  return {
    kind: 'basket', class: cls, classLabel: cls ? CLASSES[cls] : null, reasons,
    outcomes: n, sumBidsCents: sumBids, sumAsksCents: sumAsks,
    best: pick.sets ? pick : null, strategies: [{ name: `Buy No on all ${n} outcomes`, ...allNo }, { name: `Buy Yes on all ${n} outcomes`, ...allYes }],
    capitalUsd: capital, netUsd: pick.sets ? pick.netUsd : null,
    returnPct: capital ? round((pick.netUsd / capital) * 100, 2) : null,
    lockupDays: days == null ? null : round(days, 1),
    annualizedPct: econ.annualizedPct, beatsRiskFree: econ.beatsRiskFree,
    maxLossIfDifferentUsd: capital,
    booksFresh: fresh, feesModeled: pick.feesModeled !== false && !(fee && fee.estimated),
    compatibility: event.exclusive ? 'The venue marks these outcomes as mutually exclusive' : 'The venue does not mark these outcomes as mutually exclusive',
  };
}

// ---------------------------------------------------------------- Plain-English summaries
const VN = { kalshi: 'Kalshi', polymarket: 'Polymarket' };
const c = (x) => (x == null ? '—' : `${Math.abs(x - Math.round(x)) < 0.05 ? Math.round(x) : x.toFixed(1)}¢`);
const usd2 = (x) => (x == null ? '—' : `${x < 0 ? '−' : ''}$${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const days = (d) => (d == null ? null : d < 1 ? `${Math.max(1, Math.round(d * 24))} hours` : `${d < 10 ? d.toFixed(1) : Math.round(d)} days`);

// One paragraph: what the trade would be, what it nets after fees at the depth shown, whether that beats
// the cost of capital, and what is unconfirmed. Built only from the evaluation's own numbers.
export function describeOpportunity(ev, { kind, markets = [] } = {}) {
  if (!ev) return 'This opportunity could not be evaluated.';
  const best = ev.best;
  const tail = [];
  if (ev.lockupDays != null && best) tail.push(`Capital is tied up for about ${days(ev.lockupDays)}${ev.annualizedPct != null ? ` (${ev.annualizedPct}% a year${ev.beatsRiskFree === false ? `, below the ${round(RISK_FREE * 100, 1)}% on Treasury bills` : ''})` : ''}.`);
  if (ev.reasons && ev.reasons.length) tail.push(...ev.reasons);
  if (kind === 'pair') {
    if (best) {
      const legs = best.legs.map((l) => `${l.side === 'yes' ? 'Yes' : 'No'} on ${VN[l.venue]} at ${c(l.avgPrice)}`);
      const avgSum = best.legs.reduce((a, l) => a + (l.avgPrice || 0), 0);
      return [`Buying ${legs.join(' and ')} costs ${c(avgSum)} for a set that pays $1 if both venues settle the question the same way.`,
        `At the depth in the books the set fills ${Math.floor(best.sets).toLocaleString('en-US')} times: ${usd2(best.costUsd)} plus ${usd2(best.feesUsd)} in modeled taker fees, netting ${usd2(best.netUsd)} (${ev.returnPct}%).`, ...tail].join(' ');
    }
    const cheapest = (ev.strategies || []).filter((s) => s.allInCents != null).sort((a, b) => a.allInCents - b.allInCents)[0];
    const k = markets.find((m) => m.venue === 'kalshi');
    const p = markets.find((m) => m.venue === 'polymarket');
    return [`The venues price this ${Math.abs(ev.gapPp ?? 0).toFixed(1)} pp apart${k && p ? ` (Kalshi ${c(k.mid)}, Polymarket ${c(p.mid)})` : ''}.`,
      cheapest ? `The cheapest hedged set (${cheapest.name.toLowerCase()}) costs ${c(cheapest.allInCents)} per $1 after spreads and fees, so no pricing discrepancy survives costs.` : 'An order book was empty on one side, so no hedged set could be priced.',
      ...tail].join(' ');
  }
  if (kind === 'basket') {
    if (best) {
      return [`${best.name} costs ${c((best.costUsd / best.sets) * 100)} per set before fees and pays at least ${usd2((best.payoutCents || (best.name.includes('No') ? (ev.outcomes - 1) * 100 : 100)) / 100)} if at most one outcome resolves Yes.`,
        `The books fill ${Math.floor(best.sets).toLocaleString('en-US')} sets: ${usd2(best.costUsd)} plus ${usd2(best.feesUsd)} in fees, netting ${usd2(best.netUsd)} (${ev.returnPct}%).`, ...tail].join(' ');
    }
    const opts = (ev.strategies || []).filter((s) => s.allInCents != null).map((s) => `${s.name.toLowerCase()} costs ${c(s.allInCents)} per set for a ${c(s.payoutCents)} payout`);
    return [`Best prices across the ${ev.outcomes} outcomes add up to ${c(ev.sumAsksCents)} (asks) and ${c(ev.sumBidsCents)} (bids).`, opts.length ? `After fees, ${opts.join('; ')}, so no set is profitable.` : '', ...tail].filter(Boolean).join(' ');
  }
  if (kind === 'lag') return (ev.reasons || []).join(' ') + ' Not a hedged trade: one leg only, so the full stake is at risk.';
  return (ev.reasons || []).join(' ');
}

// A move on one venue that has not reached the paired market on the other.
export function propagationLag(pair, { minMove = 5, maxOther = 1 } = {}) {
  const a = pair.k.ch24;
  const b = pair.p.ch24;
  if (a == null || b == null) return null;
  const [moved, still, mv] = Math.abs(a) >= minMove && Math.abs(b) <= maxOther ? ['kalshi', 'polymarket', a] : Math.abs(b) >= minMove && Math.abs(a) <= maxOther ? ['polymarket', 'kalshi', b] : [null];
  if (!moved) return null;
  return {
    kind: 'lag', class: 'mispricing', classLabel: CLASSES.mispricing,
    reasons: [`${moved === 'kalshi' ? 'Kalshi' : 'Polymarket'} moved ${mv > 0 ? '+' : ''}${mv} pp in 24h while ${still === 'kalshi' ? 'Kalshi' : 'Polymarket'} moved ${still === 'kalshi' ? a : b} pp.`, 'Different venues can price the same question differently for lasting reasons (fees, access, settlement currency).'],
    moved, still, movePp: mv,
  };
}
