// Unit tests for DIINE's anomaly factors, composite score, fees and arbitrage maths (run: npm test).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../server/diine/model.mjs';
import * as O from '../server/diine/opportunity.mjs';

const H = 3600e3;
const D = 24 * H;
const NOW = Date.UTC(2026, 11, 9, 18);
let seq = 0;
const trade = (hoursAgo, usd, dir = 1, wallet = null, price = 50) => ({ id: `t${++seq}`, t: NOW - hoursAgo * H, dir, price, priceYes: dir > 0 ? price : 100 - price, size: usd / (price / 100), usd, wallet, tx: null });
// 7 days of ordinary trades: $40–$160 every 2 hours, alternating sides.
const ordinary = () => Array.from({ length: 84 }, (_, i) => trade(2 * i + 1, 40 + ((i * 37) % 120), i % 2 ? 1 : -1, `0xw${i % 9}`));
const flat = (v = 50, hours = 168) => Array.from({ length: hours + 1 }, (_, i) => ({ t: NOW - (hours - i) * H, v: v + ((i % 3) - 1) * 0.3 }));

test('statistics helpers', () => {
  assert.equal(M.median([3, 1, 2]), 2);
  assert.equal(M.median([4, 1, 2, 3]), 2.5);
  assert.equal(M.mad([1, 2, 3, 4, 100]), 1);
  assert.equal(M.ramp(5, 0, 10), 0.5);
  assert.equal(M.ramp(-1, 0, 10), 0);
  assert.equal(M.ramp(null, 0, 10), 0);
  assert.equal(M.percentileRank([1, 2, 3, 4], 3), 0.75);
});

test('trade size: an ordinary market scores low, a planted outlier scores high', () => {
  const base = ordinary();
  const calm = M.tradeSizeFactor(base, { now: NOW });
  assert.ok(calm.strength < 0.2, `calm strength ${calm.strength}`);
  const spiked = M.tradeSizeFactor([...base, trade(3, 25000, 1, '0xbig')], { now: NOW });
  assert.ok(spiked.strength > 0.9, `spiked strength ${spiked.strength}`);
  assert.equal(spiked.evidence[0].wallet, '0xbig');
  assert.ok(spiked.metrics.z > 6);
  // A large trade below the absolute floor never counts.
  const small = ordinary().map((t) => ({ ...t, usd: t.usd / 100 }));
  const tiny = M.tradeSizeFactor([...small, trade(2, 200, 1)], { now: NOW });
  assert.equal(tiny.strength, 0);
});

test('volume spike from candles and from trades', () => {
  const candles = [];
  for (let h = 168; h >= 1; h--) candles.push({ t: NOW - h * H + H, vol: h <= 24 ? 500 : 100 });
  const f = M.volumeFactor({ candles, now: NOW, trades: [trade(1, 5000)] });
  assert.ok(Math.abs(f.value - 5) < 0.01, `ratio ${f.value}`);
  assert.ok(f.strength > 0.4 && f.strength < 0.7);
  const steady = M.volumeFactor({ candles: candles.map((c) => ({ ...c, vol: 100 })), now: NOW, trades: [trade(1, 5000)] });
  assert.equal(steady.strength, 0);
  const fromTrades = M.volumeFactor({ trades: [...ordinary(), ...Array.from({ length: 30 }, (_, i) => trade(i * 0.5 + 0.1, 900))], now: NOW });
  assert.ok(fromTrades.strength > 0.8, `trade-based ${fromTrades.strength}`);
});

test('price move is judged against the market’s own volatility', () => {
  const pts = flat(40);
  pts[pts.length - 1] = { t: NOW, v: 58 };
  pts[pts.length - 2] = { t: NOW - H, v: 57 };
  const f = M.priceMoveFactor(pts, { now: NOW });
  assert.ok(f.value > 17);
  assert.ok(f.strength > 0.9);
  assert.ok(M.priceMoveFactor(flat(40), { now: NOW }).strength < 0.05);
  assert.equal(M.priceMoveFactor(null, { now: NOW }).available, false);
});

test('wallet factors: unavailable on Kalshi, concentration and traits on Polymarket', () => {
  assert.equal(M.walletConcentrationFactor(ordinary(), { now: NOW, venue: 'kalshi' }).available, false);
  assert.equal(M.walletProfileFactor([], new Map(), { venue: 'kalshi' }).available, false);
  const recent = Array.from({ length: 10 }, (_, i) => trade(i + 1, i === 0 ? 9000 : 100, 1, i === 0 ? '0xwhale' : `0xs${i}`));
  const c = M.walletConcentrationFactor(recent, { now: NOW, venue: 'polymarket' });
  assert.ok(c.metrics.top1 > 0.9);
  assert.ok(c.strength > 0.9);
  const tr = M.walletTraits({ firstSeen: NOW - 2 * D, prevActivity: null, marketsTraded: 1, focusShare: 1 }, NOW);
  assert.ok(tr.score > 0.95, `fresh narrow wallet ${tr.score}`);
  const veteran = M.walletTraits({ firstSeen: NOW - 400 * D, prevActivity: NOW - H, marketsTraded: 250, focusShare: 0.05 }, NOW);
  assert.ok(veteran.score < 0.05, `veteran ${veteran.score}`);
  const large = M.largeTrades([...ordinary(), trade(2, 20000, 1, '0xfresh')], NOW);
  assert.equal(large[0].wallet, '0xfresh');
  const wp = M.walletProfileFactor(large, new Map([['0xfresh', { firstSeen: NOW - 3 * D, prevActivity: null, marketsTraded: 1, focusShare: 0.98 }]]), { venue: 'polymarket' });
  assert.ok(wp.strength > 0.8, `wallet profile ${wp.strength}`);
});

test('pre-repricing is retrospective and needs a move in the trade’s direction', () => {
  const pts = flat(30);
  // A big Yes buy 30 hours ago, then the price climbs 20 pp over the next day.
  for (const p of pts) if (p.t >= NOW - 29 * H) p.v = 30 + Math.min(20, ((p.t - (NOW - 29 * H)) / H) * 1);
  const trades = [...ordinary(), trade(30, 15000, 1, '0xearly')];
  const f = M.preRepricingFactor(trades, pts, { now: NOW });
  assert.equal(f.retrospective, true);
  assert.ok(f.strength > 0.7, `strength ${f.strength}`);
  const wrongWay = M.preRepricingFactor([...ordinary(), trade(30, 15000, -1)], pts, { now: NOW });
  assert.ok(wrongWay.strength < 0.1);
});

test('composite: missing data lowers confidence, not the score', () => {
  const strong = (key) => ({ key, label: key, weight: M.WEIGHTS[key], available: true, strength: 0.9, quality: 1, evidence: [] });
  const none = (key) => ({ key, label: key, weight: M.WEIGHTS[key], available: false, strength: 0, quality: 0, reason: 'n/a', evidence: [] });
  const keys = Object.keys(M.WEIGHTS);
  const full = M.composite(keys.map(strong));
  assert.equal(full.score, 90);
  assert.equal(full.confidence, 'High');
  const partial = M.composite(keys.map((k, i) => (i < 3 ? strong(k) : none(k))));
  assert.equal(partial.score, 90, 'unavailable factors are not treated as zero');
  assert.notEqual(partial.confidence, 'High');
  assert.equal(partial.missing.length, keys.length - 3);
  const empty = M.composite(keys.map(none));
  assert.equal(empty.score, 0);
  assert.equal(empty.confidence, 'Insufficient');
  assert.ok(Math.abs(Object.values(M.WEIGHTS).reduce((a, b) => a + b, 0) - 1) < 1e-9, 'weights sum to 1');
});

test('assess: a calm market is not a signal, a planted anomaly is', () => {
  const book = { bids: [{ price: 49, size: 500 }], asks: [{ price: 51, size: 500 }], observedAt: NOW };
  const calm = M.assess({ venue: 'polymarket', now: NOW, trades: ordinary(), points: flat(50), book, closes: NOW + 30 * D, wallets: new Map() });
  assert.ok(!M.isSignal(calm), `calm score ${calm.score}`);
  const pts = flat(50);
  for (const p of pts) if (p.t > NOW - 5 * H) p.v = 68;
  const trades = [...ordinary(), trade(6, 30000, 1, '0xnew'), ...Array.from({ length: 12 }, (_, i) => trade(5 - i * 0.3, 2000, 1, '0xnew'))];
  const wallets = new Map([['0xnew', { firstSeen: NOW - 2 * D, prevActivity: null, marketsTraded: 1, focusShare: 1 }]]);
  const hot = M.assess({ venue: 'polymarket', now: NOW, trades, points: pts, book, closes: NOW + 20 * H, wallets });
  assert.ok(M.isSignal(hot), `hot score ${hot.score}`);
  assert.ok(hot.score >= 60, `hot score ${hot.score}`);
  assert.ok(hot.types.includes('Large trade'));
  assert.ok(hot.types.includes('Wallet anomaly'));
});

test('Kalshi taker fee matches the published table', () => {
  // Kalshi fee schedule examples: 100 contracts at $0.50 = $1.75; 100 at $0.10 = $0.63; 1 at $0.01 = $0.01.
  assert.equal(O.kalshiTakerFee(100, 50).usd, 1.75);
  assert.equal(O.kalshiTakerFee(100, 10).usd, 0.63);
  assert.equal(O.kalshiTakerFee(1, 1).usd, 0.01);
  assert.equal(O.kalshiTakerFee(100, 25).usd, 1.32);
  assert.equal(O.kalshiTakerFee(100, 50, { multiplier: 0.5 }).usd, 0.88);
  assert.equal(O.kalshiTakerFee(10, 50, { type: 'flat' }).usd, null);
});

test('Polymarket taker fee follows the market fee schedule', () => {
  // 100 shares at 50¢, rate 0.05: 100 × 0.05 × 0.25 = $1.25.
  assert.equal(O.polymarketTakerFee(100, 50, { rate: 0.05 }).usd, 1.25);
  assert.equal(O.polymarketTakerFee(100, 50, { rate: 0 }).usd, 0);
  assert.equal(O.polymarketTakerFee(100, 50, { rate: 0.05, enabled: false }).usd, 0);
  assert.equal(O.polymarketTakerFee(100, 20, { rate: 0.04, exponent: 2 }).usd, Math.round(100 * 0.04 * 0.16 ** 2 * 1e5) / 1e5);
});

test('order-book direction: buying No hits the Yes bids at 100 − bid', () => {
  const book = { bids: [{ price: 60, size: 10 }, { price: 58, size: 5 }], asks: [{ price: 62, size: 7 }] };
  assert.deepEqual(O.levelsToBuy(book, 'no'), [{ price: 40, size: 10 }, { price: 42, size: 5 }]);
  assert.deepEqual(O.levelsToBuy(book, 'yes'), [{ price: 62, size: 7 }]);
});

test('pair arbitrage: depth walk, fees, and classification', () => {
  const kBook = { bids: [{ price: 55, size: 100 }], asks: [{ price: 40, size: 100 }, { price: 45, size: 200 }], observedAt: NOW };
  const pBook = { bids: [{ price: 52, size: 150 }, { price: 50, size: 1000 }], asks: [{ price: 54, size: 100 }], observedAt: NOW };
  const row = (venue, bid, ask) => ({ venue, bid, ask, mid: (bid + ask) / 2, closes: NOW + 30 * D });
  const pair = { id: 'p1', status: 'verified', k: row('kalshi', 55, 40), p: row('polymarket', 52, 54) };
  // Yes on Kalshi at 40 + No on Polymarket at 100 − 52 = 48 → 88¢ per $1 set before fees.
  const r = O.evaluatePair(pair, { kalshi: kBook, polymarket: pBook }, { kalshi: {}, polymarket: { rate: 0.04 } }, { now: NOW });
  assert.equal(r.class, 'arbitrage');
  assert.equal(r.best.name, 'Buy Yes on Kalshi, No on Polymarket');
  assert.equal(r.best.sets, 300); // 100 @40+48, 50 @45+48, then 150 @45+50 = 95¢ + fees < 100
  assert.ok(r.netUsd > 0 && r.netUsd < r.best.grossUsd);
  assert.equal(r.maxLossIfDifferentUsd, r.capitalUsd);
  const unverified = O.evaluatePair({ ...pair, status: 'suggested' }, { kalshi: kBook, polymarket: pBook }, { kalshi: {}, polymarket: { rate: 0.04 } }, { now: NOW });
  assert.equal(unverified.class, 'unconfirmed');
  const stale = O.evaluatePair(pair, { kalshi: { ...kBook, observedAt: NOW - 10 * 60e3 }, polymarket: pBook }, { kalshi: {}, polymarket: { rate: 0.04 } }, { now: NOW });
  assert.equal(stale.class, 'unconfirmed');
  // No crossing: 50 + 50 + fees ≥ 100 → no executable set.
  const tight = O.evaluatePair({ ...pair, k: row('kalshi', 49, 51), p: row('polymarket', 49, 51) },
    { kalshi: { bids: [{ price: 49, size: 100 }], asks: [{ price: 51, size: 100 }], observedAt: NOW }, polymarket: { bids: [{ price: 49, size: 100 }], asks: [{ price: 51, size: 100 }], observedAt: NOW } },
    { kalshi: {}, polymarket: { rate: 0.04 } }, { now: NOW });
  assert.equal(tight.netUsd, null);
  assert.equal(tight.class, null);
});

test('basket: buying No on every outcome of an exclusive event', () => {
  const rows = [['a', 40, 42], ['b', 35, 37], ['c', 30, 33]].map(([id, bid, ask]) => ({ id, label: id, bid, ask, closes: NOW + 10 * D }));
  const books = Object.fromEntries(rows.map((r) => [r.id, { bids: [{ price: r.bid, size: 50 }], asks: [{ price: r.ask, size: 50 }], observedAt: NOW }]));
  // Bids sum to 105¢: No costs 60 + 65 + 70 = 195¢ and pays at least $2 → 5¢ a set before fees.
  const r = O.evaluateBasket({ exclusive: true }, rows, books, { rate: 0 }, { venue: 'polymarket', now: NOW });
  assert.equal(r.sumBidsCents, 105);
  assert.equal(r.best.name, 'Buy No on all 3 outcomes');
  assert.equal(r.best.sets, 50);
  assert.equal(r.netUsd, 2.5);
  assert.equal(r.class, 'unconfirmed');
  // Kalshi taker fees on No at 60, 65 and 70¢ are about 4.7¢ a set, leaving a sliver of the 5¢ edge.
  const kalshiFees = O.evaluateBasket({ exclusive: true }, rows, books, {}, { venue: 'kalshi', now: NOW });
  assert.ok(kalshiFees.netUsd > 0 && kalshiFees.netUsd < 0.5, `net ${kalshiFees.netUsd}`);
  assert.ok(kalshiFees.best.feesUsd > 2.3);
});

test('propagation lag between paired markets', () => {
  const lag = O.propagationLag({ k: { ch24: 8 }, p: { ch24: 0.5 } });
  assert.equal(lag.moved, 'kalshi');
  assert.equal(O.propagationLag({ k: { ch24: 8 }, p: { ch24: 6 } }), null);
});
