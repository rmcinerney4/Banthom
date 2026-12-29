// How an independent probability engine earns the right to move DIINE's probability away from the market.
//
// Every engine produces an estimate q for a market whose price is pm. The published DIINE probability is
//   logit(p) = logit(pm) + w · (logit(q) − logit(pm)),
// a shrinkage of the engine toward the market. w is not chosen by hand: it is fitted on resolved markets, in
// time order, and an engine whose fitted blend does not beat the market price out of sample gets w = 0 for
// publishing (its raw estimate is still shown, labelled experimental).
//
// The test (chronological, out of sample, walk-forward):
//   - markets are ordered by close time and split into blocks; each block is predicted with a w fitted only
//     on markets that closed at least a day (the embargo) before the block began;
//   - Brier score and log loss of the blend are compared with the market price on the same samples, with
//     90% intervals from resampling whole events (markets in one event are not independent);
//   - a simulated bet per market (the first sample whose edge after the ask and the taker fee exceeds a
//     margin), held to resolution, gives a net return per dollar with its own interval.
// Status: "validated" only when the log-loss improvement's interval is clear of zero and the Brier score is
// lower, with enough events; "no skill" when there is enough data and it is not better; otherwise
// "experimental" with the reason. Trading value is a separate, stricter test.
import { clamp, round, mean, groupBootstrap, brier, logLoss, wilson } from './math.mjs';
import { costToBuy } from '../diine/calibrate.mjs';

const DAY = 86400e3;
export const VAL = {
  folds: 5, embargoMs: DAY, grid: Array.from({ length: 21 }, (_, i) => i / 20),
  minTrainEvents: 15, minTestEvents: 40, minTestRows: 120, minBets: 40, marginCents: 2,
};
const lg = (p) => { const q = clamp(p, 0.003, 0.997); return Math.log(q / (1 - q)); };
const sg = (z) => 1 / (1 + Math.exp(-z));
export const blend = (pm, q, w) => sg(lg(pm) + w * (lg(q) - lg(pm)));

// Each market's samples share a weight of 1; each event's markets share √(markets).
function weighted(rows) {
  const perMarket = new Map();
  const perEvent = new Map();
  for (const r of rows) {
    perMarket.set(r.market, (perMarket.get(r.market) || 0) + 1);
    if (!perEvent.has(r.event)) perEvent.set(r.event, new Set());
    perEvent.get(r.event).add(r.market);
  }
  return rows.map((r) => { const m = perEvent.get(r.event).size; return { ...r, w: (1 / perMarket.get(r.market)) * (Math.sqrt(m) / m) }; });
}
const wmean = (rows, f) => { let s = 0; let W = 0; for (const r of rows) { const v = f(r); if (v == null || !Number.isFinite(v)) continue; s += r.w * v; W += r.w; } return W ? s / W : null; };

export function fitWeight(rows) {
  let best = 0; let bestL = Infinity;
  for (const w of VAL.grid) {
    const L = wmean(rows, (r) => logLoss(blend(r.pm, r.q, w), r.y));
    if (L < bestL - 1e-9) { bestL = L; best = w; }
  }
  return best;
}

function bins(rows, key, n = 10) {
  const out = Array.from({ length: n }, (_, i) => ({ lo: i / n, hi: (i + 1) / n, w: 0, pred: 0, obs: 0, count: 0 }));
  for (const r of rows) { const v = r[key]; const b = out[Math.min(n - 1, Math.floor(v * n))]; b.w += r.w; b.pred += r.w * v; b.obs += r.w * r.y; b.count++; }
  return out.filter((b) => b.count).map((b) => ({ lo: b.lo, hi: b.hi, n: b.count, predicted: round(b.pred / b.w, 4), observed: round(b.obs / b.w, 4), weight: round(b.w, 2) }));
}
const ece = (bs) => { const W = bs.reduce((a, b) => a + b.weight, 0); return W ? round(bs.reduce((a, b) => a + b.weight * Math.abs(b.predicted - b.observed), 0) / W, 4) : null; };

export function simulateBets(rows, key = 'p') {
  const byMarket = new Map();
  for (const r of rows) { const l = byMarket.get(r.market) || []; l.push(r); byMarket.set(r.market, l); }
  const bets = [];
  for (const list of byMarket.values()) {
    list.sort((a, b) => a.t - b.t);
    for (const s of list) {
      const q = s[key];
      const quote = { p: s.pm * 100, bid: s.bid, ask: s.ask, spread: s.bid != null && s.ask != null ? s.ask - s.bid : null, category: s.category };
      const yes = costToBuy(s.venue || 'kalshi', 'yes', quote, s.fee);
      const no = costToBuy(s.venue || 'kalshi', 'no', quote, s.fee);
      const eY = 100 * q - yes.total; const eN = 100 * (1 - q) - no.total;
      const side = eY >= eN ? 'yes' : 'no';
      const edge = Math.max(eY, eN);
      if (edge <= VAL.marginCents) continue;
      const cost = side === 'yes' ? yes.total : no.total;
      const won = side === 'yes' ? s.y === 1 : s.y === 0;
      bets.push({ market: s.market, event: s.event, w: 1, side, edge, cost, won, ret: ((won ? 100 : 0) - cost) / cost });
      break;
    }
  }
  return bets;
}

export function evaluateEngine(rowsIn, { name = 'engine' } = {}) {
  const rows = weighted(rowsIn.filter((r) => r && Number.isFinite(r.q) && Number.isFinite(r.pm) && (r.y === 0 || r.y === 1)));
  const markets = [...new Map(rows.map((r) => [r.market, r.closes])).entries()].sort((a, b) => a[1] - b[1]);
  const events = new Set(rows.map((r) => r.event));
  const rep = { engine: name, samples: rows.length, markets: markets.length, events: events.size, folds: [], oos: null, returns: null, weight: null };
  if (markets.length < 20) return finish(rep);
  const cut = (i) => markets[Math.min(markets.length - 1, Math.floor((i * markets.length) / VAL.folds))][1];
  const oos = [];
  for (let k = 1; k < VAL.folds; k++) {
    const start = cut(k); const end = k === VAL.folds - 1 ? Infinity : cut(k + 1);
    const train = rows.filter((r) => r.closes < start - VAL.embargoMs);
    const test = rows.filter((r) => r.closes >= start && r.closes < end);
    const trainEvents = new Set(train.map((r) => r.event)).size;
    if (trainEvents < VAL.minTrainEvents || !test.length) { rep.folds.push({ k, start, trainEvents, test: test.length, skipped: true }); continue; }
    const w = fitWeight(train);
    for (const r of test) oos.push({ ...r, p: blend(r.pm, r.q, w), fw: w });
    rep.folds.push({ k, start, trainEvents, test: test.length, w });
  }
  rep.weight = { all: fitWeight(rows), folds: rep.folds.filter((f) => f.w != null).map((f) => f.w) };
  if (!oos.length) return finish(rep);
  const base = wmean(oos, (r) => r.y);
  const dB = groupBootstrap(oos, (r) => brier(r.p, r.y) - brier(r.pm, r.y));
  const dL = groupBootstrap(oos, (r) => logLoss(r.p, r.y) - logLoss(r.pm, r.y), { seed: 13 });
  const dLraw = groupBootstrap(oos, (r) => logLoss(r.q, r.y) - logLoss(r.pm, r.y), { seed: 19 });
  const bm = bins(oos, 'pm'); const bp = bins(oos, 'p');
  rep.oos = {
    n: oos.length, markets: new Set(oos.map((r) => r.market)).size, events: new Set(oos.map((r) => r.event)).size, baseRate: round(base, 4),
    brier: { market: round(wmean(oos, (r) => brier(r.pm, r.y)), 5), engine: round(wmean(oos, (r) => brier(r.q, r.y)), 5), blend: round(wmean(oos, (r) => brier(r.p, r.y)), 5), climatology: round(wmean(oos, (r) => brier(base, r.y)), 5), diff: round(wmean(oos, (r) => brier(r.p, r.y) - brier(r.pm, r.y)), 5), lo: round(dB.lo, 5), hi: round(dB.hi, 5) },
    logLoss: { market: round(wmean(oos, (r) => logLoss(r.pm, r.y)), 5), engine: round(wmean(oos, (r) => logLoss(r.q, r.y)), 5), blend: round(wmean(oos, (r) => logLoss(r.p, r.y)), 5), diff: round(wmean(oos, (r) => logLoss(r.p, r.y) - logLoss(r.pm, r.y)), 5), lo: round(dL.lo, 5), hi: round(dL.hi, 5), rawDiff: round(wmean(oos, (r) => logLoss(r.q, r.y) - logLoss(r.pm, r.y)), 5), rawLo: round(dLraw.lo, 5), rawHi: round(dLraw.hi, 5) },
    ece: { market: ece(bm), blend: ece(bp) }, bins: { market: bm, blend: bp },
  };
  const bets = simulateBets(oos);
  const won = bets.filter((b) => b.won).length;
  const bR = groupBootstrap(bets, (b) => b.ret, { seed: 17 });
  const wl = wilson(won, bets.length);
  rep.returns = { bets: bets.length, won, hitRate: bets.length ? round(won / bets.length, 3) : null, hitLo: round(wl[0], 3), hitHi: round(wl[1], 3), meanReturn: round(mean(bets.map((b) => b.ret)), 4), lo: round(bR.lo, 4), hi: round(bR.hi, 4),
    rule: `One simulated bet per market at the first sample whose blended edge, after buying at the ask and paying the taker fee, exceeded ${VAL.marginCents}¢; held to resolution.` };
  return finish(rep);
}

function finish(rep) {
  const reasons = [];
  const o = rep.oos;
  let status = 'experimental';
  if (!o) reasons.push(`${rep.markets} resolved markets in ${rep.events} events collected; the time-ordered test needs more history before its first block.`);
  else {
    const enough = o.events >= VAL.minTestEvents && o.n >= VAL.minTestRows;
    if (!enough) reasons.push(`Out of sample so far: ${o.n} samples from ${o.events} events (needs ${VAL.minTestRows} samples and ${VAL.minTestEvents} events).`);
    const better = o.logLoss.hi != null && o.logLoss.hi < 0 && o.brier.diff < 0;
    if (enough && better) status = 'validated';
    else if (enough) {
      status = 'no-skill';
      reasons.push(o.logLoss.diff < 0 ? 'The blend scored a little better than the market, but the interval includes no improvement.' : 'The blend did not score better than the market price out of sample.');
    }
  }
  const r = rep.returns;
  const value = status === 'validated' && r && r.bets >= VAL.minBets && r.lo > 0;
  const valueReasons = [];
  if (!r || r.bets < VAL.minBets) valueReasons.push(`${r ? r.bets : 0} simulated bets out of sample (needs ${VAL.minBets}).`);
  else if (!(r.lo > 0)) valueReasons.push(`Simulated net return ${r.meanReturn == null ? '—' : `${(r.meanReturn * 100).toFixed(1)}%`} per dollar; its interval includes losses.`);
  const w = status === 'validated' && rep.weight ? rep.weight.all : 0;
  const fw = rep.weight ? rep.weight.folds : [];
  return { ...rep, status, reasons, value, valueReasons, publishWeight: w, weightRange: fw.length ? [Math.min(...fw), Math.max(...fw)] : null };
}

// Forward test: live estimates logged before resolution (no fitting, so nothing to leak), graded later.
export function evaluateForward(rowsIn) {
  const rows = weighted(rowsIn.filter((r) => r && Number.isFinite(r.q) && Number.isFinite(r.pm) && (r.y === 0 || r.y === 1)));
  if (!rows.length) return { n: 0, markets: 0, events: 0 };
  const dRaw = groupBootstrap(rows, (r) => logLoss(r.q, r.y) - logLoss(r.pm, r.y), { seed: 23 });
  const pub = rows.filter((r) => Number.isFinite(r.p));
  const dPub = pub.length ? groupBootstrap(pub, (r) => logLoss(r.p, r.y) - logLoss(r.pm, r.y), { seed: 29 }) : { lo: null, hi: null };
  return {
    n: rows.length, markets: new Set(rows.map((r) => r.market)).size, events: new Set(rows.map((r) => r.event)).size,
    brier: { market: round(wmean(rows, (r) => brier(r.pm, r.y)), 5), engine: round(wmean(rows, (r) => brier(r.q, r.y)), 5) },
    logLoss: { market: round(wmean(rows, (r) => logLoss(r.pm, r.y)), 5), engine: round(wmean(rows, (r) => logLoss(r.q, r.y)), 5), rawDiff: round(wmean(rows, (r) => logLoss(r.q, r.y) - logLoss(r.pm, r.y)), 5), rawLo: round(dRaw.lo, 5), rawHi: round(dRaw.hi, 5),
      published: pub.length ? round(wmean(pub, (r) => logLoss(r.p, r.y) - logLoss(r.pm, r.y)), 5) : null, pubLo: round(dPub.lo, 5), pubHi: round(dPub.hi, 5) },
  };
}
