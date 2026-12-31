// Deterministic consistency checks between contracts on one game. No model and no language model: set
// relations on the interpreted contracts (contracts.mjs) and arithmetic.
//
// For two contracts on the same outcome variable (same game, period and overtime basis):
//   A ⊆ B             → P(A) ≤ P(B)          e.g. wins by 10+ ⊆ wins by 3+ ⊆ wins ⊆ covers +7.5
//   A ∩ B = ∅         → P(A) + P(B) ≤ 1      e.g. Baltimore wins, Cincinnati wins by 3+
//   A ∪ B = everything and A ∩ B = ∅ → P(A) + P(B) = 1
// Applied three ways:
//   1. to DIINE's own probabilities: any violation blocks every recommendation on the game;
//   2. to an estimate against the market's prices for related contracts: an estimate that only holds if
//      the market is badly wrong elsewhere (43% for "wins by 3+" against 17% for "wins") requires an
//      investigation before anything is published;
//   3. to the market's own prices: a violation larger than fees is a structural arbitrage.
import { subset, disjoint } from './contracts.mjs';
import { round } from '../research/math.mjs';

const covers = (a, b) => (a[0] === -Infinity || b[0] === -Infinity) && (a[1] === Infinity || b[1] === Infinity) && Math.max(a[0], b[0]) <= Math.min(a[1], b[1]) + 1;
const fmtSet = (c) => c.text || c.ticker;

// Pairs of interpreted contracts that a relation binds. items: [{ c, ... }]
export function relations(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      const a = items[i].c; const b = items[j].c;
      // Contracts relate only on the same game, variable and a known overtime basis.
      if (!a.ok || !b.ok || a.gameKey !== b.gameKey || a.variable !== b.variable || a.overtime === 'unknown') continue;
      if (subset(a.set, b.set) && !(subset(b.set, a.set) && i > j)) out.push({ type: 'subset', i, j });
      if (i < j && disjoint(a.set, b.set)) out.push({ type: 'disjoint', i, j, exhaustive: covers(a.set, b.set) });
    }
  }
  return out;
}

// 1. A set of probabilities (DIINE's) must satisfy every relation. tol in probability.
export function checkProbabilities(items, { tol = 0.005 } = {}) {
  const v = [];
  for (const r of relations(items)) {
    const A = items[r.i]; const B = items[r.j];
    if (A.p == null || B.p == null) continue;
    if (r.type === 'subset' && A.p > B.p + tol) v.push({ rule: 'subset', a: A.c.market, b: B.c.market, text: `P(${fmtSet(A.c)}) = ${pct(A.p)} is above P(${fmtSet(B.c)}) = ${pct(B.p)}, but the first can only happen if the second does.` });
    if (r.type === 'disjoint' && A.p + B.p > 1 + tol) v.push({ rule: 'disjoint', a: A.c.market, b: B.c.market, text: `P(${fmtSet(A.c)}) + P(${fmtSet(B.c)}) = ${pct(A.p + B.p)}, over 100%, but they can’t both happen.` });
    if (r.type === 'disjoint' && r.exhaustive && A.p + B.p < 1 - tol) v.push({ rule: 'exhaustive', a: A.c.market, b: B.c.market, text: `P(${fmtSet(A.c)}) + P(${fmtSet(B.c)}) = ${pct(A.p + B.p)}, under 100%, but one of them must happen.` });
  }
  return { ok: !v.length, violations: v };
}

// 2. An estimate for one contract against market prices (mid, in cents) of related contracts. Returns the
// bounds the related prices imply and whether the estimate breaks them by more than `margin`.
export function checkAgainstMarket(target, p, related, { margin = 0.05 } = {}) {
  let upper = 1; let lower = 0; const why = [];
  for (const r of related) {
    const b = r.c;
    if (!b.ok || r.mid == null || b.market === target.market || b.gameKey !== target.gameKey || b.variable !== target.variable) continue;
    const q = r.mid / 100;
    if (subset(target.set, b.set) && q < upper) { upper = q; why.push({ bound: 'upper', by: b.market, text: `${fmtSet(target)} can only happen if ${fmtSet(b)} does, which the market prices at ${pct(q)}.` }); }
    if (subset(b.set, target.set) && q > lower) { lower = q; why.push({ bound: 'lower', by: b.market, text: `${fmtSet(b)} implies ${fmtSet(target)}, and the market prices it at ${pct(q)}.` }); }
    if (disjoint(target.set, b.set) && 1 - q < upper) { upper = 1 - q; why.push({ bound: 'upper', by: b.market, text: `${fmtSet(target)} and ${fmtSet(b)} can’t both happen, and the market prices the second at ${pct(q)}.` }); }
  }
  const breach = p > upper + margin ? round(p - upper, 4) : p < lower - margin ? round(lower - p, 4) : 0;
  return { upper: round(upper, 4), lower: round(lower, 4), breach, ok: !breach, reasons: why.filter((w) => (p > upper + margin ? w.bound === 'upper' : p < lower - margin ? w.bound === 'lower' : false)) };
}

// 3. Market prices that break a relation by more than the fees: structural arbitrage at the top of book.
// items: [{ c, bid, ask, bidSize, askSize }] in Yes cents; fee(contracts, cents) → { usd } per side.
export function priceViolations(items, { feeCents = () => 0 } = {}) {
  const out = [];
  for (const r of relations(items)) {
    const A = items[r.i]; const B = items[r.j];
    if (r.type === 'subset' && A.bid != null && B.ask != null && A.bid > B.ask) {
      // Buy Yes on the larger set and No on the smaller: pays at least $1 in every outcome.
      const cost = B.ask + (100 - A.bid) + feeCents(B.ask) + feeCents(100 - A.bid);
      out.push({ rule: 'subset', legs: [{ market: B.c.market, ticker: B.c.ticker, label: B.c.text, side: 'yes', price: B.ask, size: B.askSize }, { market: A.c.market, ticker: A.c.ticker, label: A.c.text, side: 'no', price: round(100 - A.bid, 2), size: A.bidSize }], netCents: round(100 - cost, 2), text: `${fmtSet(A.c)} is bid at ${A.bid}¢ while ${fmtSet(B.c)}, which happens whenever it does, is offered at ${B.ask}¢.` });
    }
    if (r.type === 'disjoint' && A.bid != null && B.bid != null && A.bid + B.bid > 100) {
      const cost = (100 - A.bid) + (100 - B.bid) + feeCents(100 - A.bid) + feeCents(100 - B.bid);
      out.push({ rule: 'disjoint', legs: [{ market: A.c.market, ticker: A.c.ticker, label: A.c.text, side: 'no', price: round(100 - A.bid, 2), size: A.bidSize }, { market: B.c.market, ticker: B.c.ticker, label: B.c.text, side: 'no', price: round(100 - B.bid, 2), size: B.bidSize }], netCents: round(100 - cost, 2), text: `${fmtSet(A.c)} and ${fmtSet(B.c)} can’t both happen, yet their bids add up to ${round(A.bid + B.bid, 1)}¢.` });
    }
    if (r.type === 'disjoint' && r.exhaustive && A.ask != null && B.ask != null && A.ask + B.ask < 100) {
      const cost = A.ask + B.ask + feeCents(A.ask) + feeCents(B.ask);
      out.push({ rule: 'exhaustive', legs: [{ market: A.c.market, ticker: A.c.ticker, label: A.c.text, side: 'yes', price: A.ask, size: A.askSize }, { market: B.c.market, ticker: B.c.ticker, label: B.c.text, side: 'yes', price: B.ask, size: B.askSize }], netCents: round(100 - cost, 2), text: `One of ${fmtSet(A.c)} and ${fmtSet(B.c)} must happen, yet both together cost ${round(A.ask + B.ask, 1)}¢.` });
    }
  }
  return out.sort((a, b) => b.netCents - a.netCents);
}

// A cheaper contract that pays whenever this one does: a superset priced at or below this contract's ask.
export function dominatedBy(target, ask, related) {
  for (const r of related) {
    const b = r.c;
    if (!b.ok || b.market === target.market || b.variable !== target.variable || b.gameKey !== target.gameKey || r.ask == null) continue;
    if (subset(target.set, b.set) && r.ask <= ask) return { market: b.market, text: `${fmtSet(b)} pays in every case where ${fmtSet(target)} does and costs ${r.ask}¢ (vs ${ask}¢).` };
  }
  return null;
}
const pct = (p) => `${round(p * 100, 1)}%`;
