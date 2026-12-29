// DIINE calibration: does a venue's price, at a given time before close, mean what it says? And can a
// simple correction of it be trusted to say more? Pure functions plus the daily sampling job.
//
// The method (literature: favourite–longshot bias studies of Kalshi and Polymarket, which fit a logistic
// recalibration of price on outcome):
//   1. Samples. For recently resolved, liquid markets, the Yes price at 6, 24, 72 and 168 hours before close,
//      read from the venue's own hourly history, and how the market resolved. Only prices from before
//      each horizon are used, so nothing known later leaks into a sample.
//   2. Model. Per venue, a Bayesian logistic recalibration: logit(fair) = a + b·logit(price) + c·logit(price)·h + d·h,
//      where h is log hours-to-close scaled to 0–1. The prior is centred on "the price is right" (a = 0, b = 1,
//      c = d = 0), so with little data the model stays at the market price. Fitted by Newton's method to the
//      posterior mode; the Laplace approximation gives the parameter uncertainty.
//   3. Weighting. Samples from one market, and markets from one event, are not independent: each market's
//      samples share a weight of 1, and each event's markets a total weight of √(markets).
//   4. Out of sample, in time order. Markets are split into five blocks by close time. Each block is
//      predicted by a model fitted only on markets that closed at least a day before it began. Brier score,
//      log loss and calibration error are compared with the raw price on the same samples, with intervals
//      from resampling whole events (bootstrap).
//   5. A fair probability is shown for a venue only when the correction beat the raw price out of sample with
//      the interval clear of zero. Directional "value" opportunities additionally need a positive simulated
//      net return after spreads and fees, out of sample, with its interval clear of zero.
// Nothing here is used when those tests are not passed; the reasons are reported instead.
import fs from 'node:fs';
import path from 'node:path';
import { round, sum, wilson } from './stats.mjs';
import { POLYMARKET_CATEGORY_RATE } from './opportunity.mjs';

const HOUR = 3600e3;
const DAY = 24 * HOUR;

export const CAL = {
  horizons: [6, 24, 72, 168],
  hScale: Math.log1p(168),
  priorMean: [0, 1, 0, 0],
  priorSd: [0.5, 0.35, 0.5, 0.5],
  folds: 5,
  embargoMs: DAY,
  minTrainMarkets: 80,
  minTestMarkets: 150,
  minTestEvents: 60,
  minBets: 40,
  bootstrap: 400,
  marginCents: 2, // a simulated bet needs this much modeled edge after spread and fee
  halfSpreadCents: 1, // when the history has no bid and ask (Polymarket)
  domainHours: [3, 240], // fair values are given only inside the horizons the model was fitted on (with margin)
  domainCents: [2, 98],
  perEvent: 4,
};

// ---------------------------------------------------------------- Small linear algebra (4×4)
function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    if (Math.abs(d) < 1e-14) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function inverse(A) {
  const n = A.length;
  const cols = [];
  for (let j = 0; j < n; j++) { const e = Array(n).fill(0); e[j] = 1; const x = solve(A, e); if (!x) return null; cols.push(x); }
  return A.map((_, i) => cols.map((c) => c[i]));
}
export function cholesky(A) {
  const n = A.length;
  const L = A.map(() => Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) { if (s <= 0) return null; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
    }
  }
  return L;
}

// ---------------------------------------------------------------- Probability helpers
export const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const clipP = (p) => Math.min(1 - 1e-6, Math.max(1e-6, p));
export const logitP = (p) => { const q = Math.min(0.995, Math.max(0.005, p)); return Math.log(q / (1 - q)); };
export const features = (pCents, hours) => {
  const x = logitP(pCents / 100);
  const h = Math.min(1.2, Math.log1p(Math.max(0, hours)) / CAL.hScale);
  return [1, x, x * h, h];
};
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
export const brier = (q, y) => (q - y) ** 2;
export const logLoss = (q, y) => -(y * Math.log(clipP(q)) + (1 - y) * Math.log(clipP(1 - q)));

// Seeded random numbers (mulberry32), so a report is reproducible from the same data.
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => { let u = 0; while (u === 0) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); };

// ---------------------------------------------------------------- Weights
// Each market's samples share a weight of 1; each event's markets share √(markets in the event).
export function weightSamples(samples) {
  const perMarket = new Map();
  const perEvent = new Map();
  for (const s of samples) perMarket.set(s.market, (perMarket.get(s.market) || 0) + 1);
  const eventMarkets = new Map();
  for (const s of samples) { const set = eventMarkets.get(s.event) || new Set(); set.add(s.market); eventMarkets.set(s.event, set); }
  for (const [e, set] of eventMarkets) perEvent.set(e, set.size);
  return samples.map((s) => ({ ...s, w: (1 / perMarket.get(s.market)) * (Math.sqrt(perEvent.get(s.event)) / perEvent.get(s.event)) }));
}

// ---------------------------------------------------------------- Fit
// Posterior mode and Laplace covariance of the recalibration, by Newton's method.
export function fit(samples, { priorMean = CAL.priorMean, priorSd = CAL.priorSd } = {}) {
  const rows = samples.map((s) => ({ f: s.f || features(s.p, s.hours), y: s.y, w: s.w ?? 1 }));
  const k = priorMean.length;
  let b = [...priorMean];
  let H = null;
  let converged = false;
  for (let it = 0; it < 60; it++) {
    const g = b.map((bi, i) => -(bi - priorMean[i]) / priorSd[i] ** 2);
    H = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (__, j) => (i === j ? 1 / priorSd[i] ** 2 : 0)));
    for (const r of rows) {
      const q = sigmoid(dot(r.f, b));
      const e = r.w * (r.y - q);
      const v = r.w * q * (1 - q);
      for (let i = 0; i < k; i++) {
        g[i] += e * r.f[i];
        for (let j = 0; j < k; j++) H[i][j] += v * r.f[i] * r.f[j];
      }
    }
    const step = solve(H, g);
    if (!step) break;
    b = b.map((bi, i) => bi + step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) { converged = true; break; }
  }
  const cov = H ? inverse(H) : null;
  return { coef: b.map((x) => round(x, 5)), cov, converged, n: rows.length, weight: round(sum(rows.map((r) => r.w)), 2) };
}

// Fair probability (0–1) with a 90% interval from the parameter uncertainty.
export function predict(model, pCents, hours, z = 1.645) {
  const f = features(pCents, hours);
  const eta = dot(f, model.coef);
  let sd = 0;
  if (model.cov) { let v = 0; for (let i = 0; i < f.length; i++) for (let j = 0; j < f.length; j++) v += f[i] * model.cov[i][j] * f[j]; sd = Math.sqrt(Math.max(0, v)); }
  return { q: sigmoid(eta), lo: sigmoid(eta - z * sd), hi: sigmoid(eta + z * sd), sdLogit: sd };
}

// Draws of the fair probability from the parameter posterior (Monte Carlo), for the probability that a
// price is below or above fair value under the model.
export function drawFair(model, pCents, hours, n = 2000, seed = 7) {
  const L = model.cov ? cholesky(model.cov) : null;
  const f = features(pCents, hours);
  const r = rng(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let b = model.coef;
    if (L) { const zz = L.map(() => gauss(r)); b = model.coef.map((c, a) => c + L[a].reduce((s, l, j) => s + l * zz[j], 0)); }
    out[i] = sigmoid(dot(f, b));
  }
  return out;
}

// ---------------------------------------------------------------- Costs
// Taker fee per contract, in cents, at a price in cents (Kalshi's 7% × P(1−P) schedule; Polymarket's rate × P(1−P)).
export function feeCents(venue, priceCents, category, fee = null) {
  const P = priceCents / 100;
  if (venue === 'kalshi') return 100 * 0.07 * (fee && fee.multiplier != null ? fee.multiplier : 1) * P * (1 - P);
  const rate = fee && fee.rate != null ? (fee.enabled === false ? 0 : fee.rate) : (POLYMARKET_CATEGORY_RATE[category] ?? 0.05);
  return 100 * rate * P * (1 - P);
}
// Cost in cents to buy one contract of a side: the ask (or the midpoint plus a half-spread) plus the taker fee.
export function costToBuy(venue, side, s, fee = null) {
  const half = s.spread != null ? s.spread / 2 : CAL.halfSpreadCents;
  const yesAsk = s.ask != null ? s.ask : s.p + half;
  const noAsk = s.bid != null ? 100 - s.bid : 100 - s.p + half;
  const px = side === 'yes' ? yesAsk : noAsk;
  return { price: px, fee: feeCents(venue, px, s.category, fee), total: px + feeCents(venue, px, s.category, fee) };
}

// ---------------------------------------------------------------- Evaluation
function bins(rows, key, n = 10) {
  const out = Array.from({ length: n }, (_, i) => ({ lo: i / n, hi: (i + 1) / n, w: 0, pred: 0, obs: 0, count: 0 }));
  for (const r of rows) {
    const v = r[key];
    const b = out[Math.min(n - 1, Math.floor(v * n))];
    b.w += r.w; b.pred += r.w * v; b.obs += r.w * r.y; b.count++;
  }
  return out.filter((b) => b.count).map((b) => ({ lo: b.lo, hi: b.hi, n: b.count, weight: round(b.w, 2), predicted: round(b.pred / b.w, 4), observed: round(b.obs / b.w, 4) }));
}
const ece = (bs) => { const W = sum(bs.map((b) => b.weight)); return W ? round(sum(bs.map((b) => b.weight * Math.abs(b.predicted - b.observed))) / W, 4) : null; };
const wmean = (rows, f) => { const W = sum(rows.map((r) => r.w)); return W ? sum(rows.map((r) => r.w * f(r))) / W : null; };

// Resampling whole events: the 5th and 95th percentiles of a weighted mean of per-row values. Rows are
// first summed per event, so each resample costs one pass over the events, not the rows.
function bootstrap(rows, val, B = CAL.bootstrap, seed = 11) {
  const byEvent = new Map();
  for (const r of rows) {
    const v = val(r);
    if (v == null || !Number.isFinite(v)) continue;
    const g = byEvent.get(r.event) || [0, 0];
    const w = r.w ?? 1;
    g[0] += w * v; g[1] += w;
    byEvent.set(r.event, g);
  }
  const groups = [...byEvent.values()];
  const n = groups.length;
  if (n < 5) return { lo: null, hi: null };
  const rnd = rng(seed);
  const vals = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    let sv = 0;
    let sw = 0;
    for (let i = 0; i < n; i++) { const g = groups[(rnd() * n) | 0]; sv += g[0]; sw += g[1]; }
    vals[b] = sw ? sv / sw : NaN;
  }
  const sorted = [...vals].filter(Number.isFinite).sort((a, b) => a - b);
  const q = (x) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(x * (sorted.length - 1))))];
  return sorted.length ? { lo: q(0.05), hi: q(0.95) } : { lo: null, hi: null };
}

// One simulated bet per market: the earliest sample (longest horizon) whose modeled edge after the spread
// and the taker fee exceeds the margin, held to resolution. Return is per dollar staked.
export function simulateBets(rows, venue) {
  const byMarket = new Map();
  for (const r of rows) { const l = byMarket.get(r.market) || []; l.push(r); byMarket.set(r.market, l); }
  const bets = [];
  for (const list of byMarket.values()) {
    list.sort((a, b) => b.hours - a.hours);
    for (const s of list) {
      const yes = costToBuy(venue, 'yes', s);
      const no = costToBuy(venue, 'no', s);
      const eYes = 100 * s.q - yes.total;
      const eNo = 100 * (1 - s.q) - no.total;
      const side = eYes >= eNo ? 'yes' : 'no';
      const edge = Math.max(eYes, eNo);
      if (edge <= CAL.marginCents) continue;
      const cost = side === 'yes' ? yes.total : no.total;
      const won = side === 'yes' ? s.y === 1 : s.y === 0;
      bets.push({ market: s.market, event: s.event, w: 1, side, edge, cost, won, ret: ((won ? 100 : 0) - cost) / cost, hours: s.hours, p: s.p });
      break;
    }
  }
  return bets;
}

export function evaluate(samplesIn, { venue, folds = CAL.folds } = {}) {
  const samples = weightSamples(samplesIn);
  const markets = [...new Map(samples.map((s) => [s.market, s.closes])).entries()].sort((a, b) => a[1] - b[1]);
  const events = new Set(samples.map((s) => s.event));
  const report = { venue, samples: samples.length, markets: markets.length, events: events.size, folds: [], oos: null, returns: null };
  if (markets.length < CAL.minTrainMarkets + 20) return { ...report, gate: gateOf(report) };
  const cut = (i) => markets[Math.min(markets.length - 1, Math.floor((i * markets.length) / folds))][1];
  const oos = [];
  for (let k = 1; k < folds; k++) {
    const start = cut(k);
    const end = k === folds - 1 ? Infinity : cut(k + 1);
    const train = samples.filter((s) => s.closes < start - CAL.embargoMs);
    const test = samples.filter((s) => s.closes >= start && s.closes < end);
    const trainMarkets = new Set(train.map((s) => s.market)).size;
    if (trainMarkets < CAL.minTrainMarkets || !test.length) { report.folds.push({ k, start, trainMarkets, testMarkets: new Set(test.map((s) => s.market)).size, skipped: true }); continue; }
    const m = fit(train);
    const pred = test.map((s) => { const pr = predict(m, s.p, s.hours); return { ...s, q: pr.q, pm: s.p / 100 }; });
    oos.push(...pred);
    report.folds.push({ k, start, trainMarkets, testMarkets: new Set(test.map((s) => s.market)).size,
      brierDiff: round(wmean(pred, (r) => brier(r.q, r.y) - brier(r.pm, r.y)), 5), coef: m.coef });
  }
  if (!oos.length) return { ...report, gate: gateOf(report) };
  const dB = (rows) => wmean(rows, (r) => brier(r.q, r.y) - brier(r.pm, r.y));
  const dL = (rows) => wmean(rows, (r) => logLoss(r.q, r.y) - logLoss(r.pm, r.y));
  const bB = bootstrap(oos, (r) => brier(r.q, r.y) - brier(r.pm, r.y));
  const bL = bootstrap(oos, (r) => logLoss(r.q, r.y) - logLoss(r.pm, r.y), CAL.bootstrap, 13);
  const base = wmean(oos, (r) => r.y);
  const binsMarket = bins(oos, 'pm');
  const binsModel = bins(oos, 'q');
  report.oos = {
    n: oos.length, markets: new Set(oos.map((r) => r.market)).size, events: new Set(oos.map((r) => r.event)).size, baseRate: round(base, 4),
    brier: { market: round(wmean(oos, (r) => brier(r.pm, r.y)), 5), model: round(wmean(oos, (r) => brier(r.q, r.y)), 5), climatology: round(wmean(oos, (r) => brier(base, r.y)), 5), diff: round(dB(oos), 5), lo: round(bB.lo, 5), hi: round(bB.hi, 5) },
    logLoss: { market: round(wmean(oos, (r) => logLoss(r.pm, r.y)), 5), model: round(wmean(oos, (r) => logLoss(r.q, r.y)), 5), diff: round(dL(oos), 5), lo: round(bL.lo, 5), hi: round(bL.hi, 5) },
    ece: { market: ece(binsMarket), model: ece(binsModel) },
    bins: { market: binsMarket, model: binsModel },
    byHorizon: CAL.horizons.map((h) => {
      const rs = oos.filter((r) => r.h === h);
      return { hours: h, n: rs.length, market: round(wmean(rs, (r) => brier(r.pm, r.y)), 5), model: round(wmean(rs, (r) => brier(r.q, r.y)), 5) };
    }).filter((x) => x.n),
  };
  const bets = simulateBets(oos, venue);
  const won = bets.filter((b) => b.won).length;
  const mean = bets.length ? sum(bets.map((b) => b.ret)) / bets.length : null;
  const bR = bootstrap(bets, (b) => b.ret, CAL.bootstrap, 17);
  const wl = wilson(won, bets.length);
  report.returns = {
    bets: bets.length, won, hitRate: bets.length ? round(won / bets.length, 3) : null, hitLo: round(wl[0], 3), hitHi: round(wl[1], 3),
    meanReturn: round(mean, 4), lo: round(bR.lo, 4), hi: round(bR.hi, 4),
    avgCostCents: bets.length ? round(sum(bets.map((b) => b.cost)) / bets.length, 2) : null,
    yesShare: bets.length ? round(bets.filter((b) => b.side === 'yes').length / bets.length, 3) : null,
    rule: `One bet per market, the earliest horizon where the modeled edge after ${venue === 'kalshi' ? 'the ask and Kalshi’s taker fee' : 'an assumed 1¢ half-spread and the category taker fee'} exceeded ${CAL.marginCents}¢; held to resolution.`,
  };
  return { ...report, gate: gateOf(report) };
}

export function gateOf(r) {
  const reasons = [];
  const o = r.oos;
  if (!o) reasons.push(`Needs more resolved markets: ${r.markets} collected; the time-ordered test needs at least ${CAL.minTrainMarkets} to fit on before the first test block.`);
  else {
    if (o.markets < CAL.minTestMarkets) reasons.push(`Only ${o.markets} markets have been predicted out of sample (needs ${CAL.minTestMarkets}).`);
    if (o.events < CAL.minTestEvents) reasons.push(`Only ${o.events} distinct events out of sample (needs ${CAL.minTestEvents}).`);
    if (o.logLoss.hi == null || !(o.logLoss.hi < 0)) reasons.push(o.logLoss.diff != null && o.logLoss.diff < 0 ? 'The correction scored better than the raw price, but the interval still includes no improvement.' : 'The correction did not score better than the raw price out of sample.');
    if (!(o.brier.diff < 0)) reasons.push('Its Brier score was not lower than the raw price’s.');
  }
  const fairValue = !reasons.length;
  const ret = r.returns;
  const valueReasons = [...(fairValue ? [] : ['Fair probabilities aren’t enabled for this venue.'])];
  if (!ret || ret.bets < CAL.minBets) valueReasons.push(`Only ${ret ? ret.bets : 0} simulated bets out of sample (needs ${CAL.minBets}).`);
  else if (!(ret.lo > 0)) valueReasons.push(`Simulated net return per dollar was ${ret.meanReturn == null ? '—' : `${(ret.meanReturn * 100).toFixed(1)}%`} with an interval that includes losses.`);
  return { fairValue, value: fairValue && !valueReasons.length, reasons, valueReasons };
}

// ---------------------------------------------------------------- Samples from a price history
// points: [{ t, mid | bid/ask/last }] ascending. A sample at horizon h uses the last price at or before
// (closes − h) and no later than two hours before it.
export function samplesFromHistory({ venue, market, event, category, closes, opens, outcome, points }) {
  if (!closes || (outcome !== 'yes' && outcome !== 'no')) return [];
  const y = outcome === 'yes' ? 1 : 0;
  const out = [];
  for (const h of CAL.horizons) {
    const t = closes - h * HOUR;
    if (opens && opens > t - HOUR) continue;
    let pt = null;
    for (const p of points) { if (p.t > t) break; pt = p; }
    if (!pt || t - pt.t > 2 * HOUR) continue;
    const bid = pt.bid ?? null;
    const ask = pt.ask ?? null;
    const mid = pt.mid ?? (bid != null && ask != null ? (bid + ask) / 2 : pt.last ?? null);
    if (mid == null || !(mid > 0 && mid < 100)) continue;
    out.push({ venue, market, event: event || market, category: category || 'Other', closes, h, hours: h, t, p: round(mid, 2), bid, ask, spread: bid != null && ask != null ? round(ask - bid, 2) : null, y });
  }
  return out;
}

// ---------------------------------------------------------------- Live use
export function fairFor(model, { pCents, hours }) {
  if (!model || pCents == null || hours == null) return null;
  if (hours < CAL.domainHours[0] || hours > CAL.domainHours[1] || pCents < CAL.domainCents[0] || pCents > CAL.domainCents[1]) return { outOfDomain: true };
  const pr = predict(model, pCents, hours);
  return { q: round(pr.q * 100, 2), lo: round(pr.lo * 100, 2), hi: round(pr.hi * 100, 2) };
}

// The best side to buy at today's quotes under the model: edge in cents after the ask and taker fee, a 90%
// interval for it, and the share of posterior draws in which the edge is positive.
export function valueOf(model, { venue, pCents, bid, ask, hours, category, fee }) {
  const fv = fairFor(model, { pCents, hours });
  if (!fv || fv.outOfDomain) return null;
  const s = { p: pCents, bid, ask, spread: bid != null && ask != null ? ask - bid : null, category };
  const yes = costToBuy(venue, 'yes', s, fee);
  const no = costToBuy(venue, 'no', s, fee);
  const draws = drawFair(model, pCents, hours, 2000);
  const edgeYes = (q) => 100 * q - yes.total;
  const edgeNo = (q) => 100 * (1 - q) - no.total;
  const side = edgeYes(fv.q / 100) >= edgeNo(fv.q / 100) ? 'yes' : 'no';
  const e = side === 'yes' ? edgeYes : edgeNo;
  const vals = [...draws].map(e).sort((a, b) => a - b);
  const pos = vals.filter((v) => v > 0).length / vals.length;
  const cost = side === 'yes' ? yes : no;
  return {
    side, fair: fv, priceCents: round(cost.price, 2), feeCents: round(cost.fee, 3), costCents: round(cost.total, 2),
    edgeCents: round(e(fv.q / 100), 2), edgeLo: round(vals[Math.floor(0.05 * (vals.length - 1))], 2), edgeHi: round(vals[Math.floor(0.95 * (vals.length - 1))], 2),
    posteriorPositive: round(pos, 3), returnPct: round((e(fv.q / 100) / cost.total) * 100, 1),
  };
}

// ---------------------------------------------------------------- The job
// Samples resolved markets through the venues' research lanes once a day (first run after start-up),
// refits each venue's model, and keeps every sample in the store (or a JSON file without one).
export function createCalibration({ venues, store, file, log = console.log, perVenue = 120, firstRunPerVenue = 250, maxAgeDays = 28 }) {
  const st = { running: false, lastRunAt: null, lastError: null, samples: [], seen: new Set(), runs: [], reports: {}, models: {} };
  const load = () => {
    try {
      if (store && store.ok) { st.samples = store.calibSamples(); st.runs = store.getMeta('calibRuns') || []; }
      else { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); st.samples = raw.samples || []; st.runs = raw.runs || []; }
    } catch (err) { if (err.code !== 'ENOENT') log(`[diine] calibration: could not read samples: ${err.message}`); }
    for (const s of st.samples) st.seen.add(s.market);
    st.lastRunAt = st.runs.length ? st.runs[st.runs.length - 1].at : null;
  };
  const persist = async (fresh) => {
    if (store && store.ok) { store.addCalibSamples(fresh); store.setMeta('calibRuns', st.runs.slice(-60)); return; }
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(`${file}.tmp`, JSON.stringify({ savedAt: Date.now(), runs: st.runs.slice(-60), samples: st.samples.slice(-40000) }));
    await fs.promises.rename(`${file}.tmp`, file);
  };
  const refit = () => {
    for (const v of ['kalshi', 'polymarket']) {
      const ss = st.samples.filter((s) => s.venue === v);
      const rep = evaluate(ss, { venue: v });
      st.reports[v] = rep;
      st.models[v] = rep.gate.fairValue ? { ...fit(weightSamples(ss)), fittedAt: Date.now(), markets: rep.markets } : null;
    }
  };
  load();
  refit();

  const pick = (list, n) => {
    const out = [];
    const perEvent = new Map();
    const perCat = new Map();
    const cap = Math.max(3, Math.ceil(n * 0.4));
    for (const m of list) {
      if (out.length >= n) break;
      const id = `${m.venue}:${m.id}`;
      const ev = m.event || id;
      if (st.seen.has(id) || (perEvent.get(ev) || 0) >= CAL.perEvent || (perCat.get(m.category) || 0) >= cap) continue;
      perEvent.set(ev, (perEvent.get(ev) || 0) + 1);
      perCat.set(m.category, (perCat.get(m.category) || 0) + 1);
      out.push(m);
    }
    return out;
  };

  async function run() {
    if (st.running) return null;
    st.running = true;
    const t0 = Date.now();
    const info = { at: t0, sampled: 0, samples: 0, skipped: 0, errors: [] };
    const n = st.runs.length ? perVenue : firstRunPerVenue;
    try {
      const fromMs = t0 - maxAgeDays * DAY;
      const toMs = t0 - HOUR;
      const fresh = [];
      for (const venue of ['kalshi', 'polymarket']) {
        const V = venues[venue];
        if (!V || !V.enabled || !V.mod.resolvedHistory) continue;
        let list = [];
        try {
          list = venue === 'kalshi' ? await V.mod.settledMarkets({ fromMs, toMs, limit: Math.ceil(n * 1.5), minContracts: 20000 }) : await V.mod.closedMarkets({ fromMs, toMs, limit: Math.ceil(n * 1.5), minVolume: 20000 });
        } catch (e) { info.errors.push(`${venue} listing: ${e.message}`); continue; }
        if (venue === 'kalshi') list = list.filter((m) => !/^KXMVE/i.test(m.ticker));
        for (const m of pick(list.map((x) => ({ ...x, venue })), n)) {
          const id = `${venue}:${m.id}`;
          try {
            const pts = await V.mod.resolvedHistory(m.id, { event: m.event, closes: m.closes });
            const ss = samplesFromHistory({ venue, market: id, event: m.event ? `${venue}:${m.event}` : id, category: m.category, closes: m.closes, opens: m.opens || null, outcome: m.outcome, points: pts });
            st.seen.add(id);
            if (ss.length) { fresh.push(...ss); info.sampled++; } else info.skipped++;
          } catch (err) {
            info.skipped++;
            if (info.errors.length < 8) info.errors.push(`${id}: ${err.message}`);
          }
        }
      }
      st.samples.push(...fresh);
      info.samples = fresh.length;
      info.seconds = Math.round((Date.now() - t0) / 1000);
      st.runs.push(info);
      st.lastRunAt = t0;
      st.lastError = info.errors[0] || null;
      await persist(fresh).catch((e) => { st.lastError = `save: ${e.message}`; });
      refit();
      const line = (v) => { const r = st.reports[v]; if (!r) return `${v} -`; const o = r.oos; return `${v} ${r.markets} markets${o ? `, out of sample ${o.markets}: Brier ${o.brier.market}→${o.brier.model} (Δ ${o.brier.diff}, 90% ${o.brier.lo}…${o.brier.hi}), log loss Δ ${o.logLoss.diff} (${o.logLoss.lo}…${o.logLoss.hi}), ECE ${o.ece.market}→${o.ece.model}` : ''}${r.returns ? `, simulated bets ${r.returns.bets} mean ${r.returns.meanReturn} (${r.returns.lo}…${r.returns.hi})` : ''}; fair value ${r.gate.fairValue ? 'on' : 'off'}, value ${r.gate.value ? 'on' : 'off'}`; };
      log(`[diine] calibration: sampled ${info.sampled} resolved markets (${info.samples} samples, ${info.skipped} skipped) in ${info.seconds}s · ${line('kalshi')} · ${line('polymarket')}`);
      return info;
    } catch (err) {
      st.lastError = err.message;
      log(`[diine] calibration failed: ${err.message}`);
      return null;
    } finally {
      st.running = false;
    }
  }

  // How well a venue's raw prices have matched outcomes in one category (all samples, all horizons).
  let effCache = { n: -1, map: new Map() };
  function efficiency(venue, category) {
    if (effCache.n !== st.samples.length) effCache = { n: st.samples.length, map: new Map() };
    const key = `${venue}|${category}`;
    if (effCache.map.has(key)) return effCache.map.get(key);
    const rows = st.samples.filter((s) => s.venue === venue && s.category === category).map((s) => ({ ...s, w: 1, pm: s.p / 100 }));
    const bs = bins(rows, 'pm');
    const v = rows.length ? { venue, category, n: rows.length, markets: new Set(rows.map((r) => r.market)).size, ece: ece(bs), brier: round(rows.reduce((a, r) => a + brier(r.pm, r.y), 0) / rows.length, 4) } : { venue, category, n: 0 };
    effCache.map.set(key, v);
    return v;
  }
  return {
    run,
    efficiency,
    model: (venue) => st.models[venue] || null,
    status: () => ({ running: st.running, lastRunAt: st.lastRunAt, lastError: st.lastError, samples: st.samples.length, markets: st.seen.size,
      fairValue: Object.fromEntries(Object.entries(st.reports).map(([v, r]) => [v, r.gate.fairValue])), value: Object.fromEntries(Object.entries(st.reports).map(([v, r]) => [v, r.gate.value])) }),
    report: () => ({ running: st.running, lastRunAt: st.lastRunAt, lastError: st.lastError, runs: st.runs.slice(-10), config: { horizons: CAL.horizons, folds: CAL.folds, minTestMarkets: CAL.minTestMarkets, minTestEvents: CAL.minTestEvents, minBets: CAL.minBets, marginCents: CAL.marginCents, priorSd: CAL.priorSd, domainHours: CAL.domainHours },
      venues: Object.fromEntries(Object.entries(st.reports).map(([v, r]) => [v, { ...r, model: st.models[v] ? { coef: st.models[v].coef, markets: st.models[v].markets, fittedAt: st.models[v].fittedAt } : null }])) }),
  };
}
