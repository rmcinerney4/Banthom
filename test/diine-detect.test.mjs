// Unit tests for DIINE model 0.2 (server/diine/detect.mjs), its statistics, validation and backtest
// scoring, and the opportunity engine's mismatch and cost-of-capital checks (run: npm test).
// Each scenario is synthetic and planted; the legacy model 0.1 runs on the same data for comparison.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../server/diine/detect.mjs';
import * as M from '../server/diine/model.mjs';
import * as S from '../server/diine/stats.mjs';
import * as O from '../server/diine/opportunity.mjs';
import { summarize } from '../server/diine/validate.mjs';
import { replayMarket, summarizeBacktest, pathFromTrades } from '../server/diine/backtest.mjs';

const H = 3600e3;
const DAY = 24 * H;
const NOW = Date.UTC(2026, 11, 18, 20);
let seed = 11;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
let n = 0;
const tr = (t, usd, dir, price, wallet) => ({ id: `t${++n}`, t, dir, price, priceYes: dir > 0 ? price : 100 - price, size: usd / (price / 100), usd, wallet, tx: `0x${(++n).toString(16).padStart(64, '0')}` });
// Ordinary trading: about three trades an hour for 7 days, $20–$400, 30 wallets, both sides at the prevailing price.
function background(priceAt, { perHour = 3, wallets = 30, lo = 20, hi = 400, until = NOW } = {}) {
  const out = [];
  for (let t = NOW - 7 * DAY + 60e3; t < until; t += H / perHour) {
    const p = priceAt(t);
    const dir = rnd() < 0.5 ? 1 : -1;
    out.push(tr(t + rnd() * 60e3, lo * Math.exp(rnd() * Math.log(hi / lo)), dir, dir > 0 ? p : 100 - p, `0x${String(Math.floor(rnd() * wallets)).padStart(40, 'a')}`));
  }
  return out;
}
const path = (f) => Array.from({ length: 169 }, (_, i) => { const t = NOW - (168 - i) * H; return { t, v: f(t) + ((i % 3) - 1) * 0.3 }; });
const row = (mid, extra = {}) => ({ mid, bid: mid - 1, ask: mid + 1, usd24: 50000, ch24: 0, closes: NOW + 20 * DAY, category: 'Politics', ...extra });
const book = (mid) => ({ bids: [{ price: mid - 1, size: 2000 }, { price: mid - 3, size: 5000 }], asks: [{ price: mid + 1, size: 2000 }, { price: mid + 3, size: 5000 }], observedAt: NOW });
const legacy = (venue, trades, points, bk, closes) => M.assess({ venue, now: NOW, trades: [...trades].sort((a, b) => b.t - a.t), truncated: false, candles: null, points, book: bk, closes, wallets: new Map() });

test('statistics: tail model, comparisons-corrected surprise, effective N, intervals', () => {
  const sizes = Array.from({ length: 400 }, (_, i) => 50 + (i % 40) * 10);
  const tm = S.tailModel(sizes);
  assert.ok(!tm.weak && tm.theta >= 0.2);
  // A value far beyond anything seen gets a graded (not tied) rarity.
  assert.ok(tm.exceed(4000) < tm.exceed(1000) && tm.exceed(1000) < 0.01);
  // The same value is less surprising as the largest of many draws than as a single draw.
  assert.ok(S.maxSurprise(tm, 1000, 1) > S.maxSurprise(tm, 1000, 500));
  assert.equal(S.maxSurprise(S.tailModel([]), 1000, 1), 0, 'no history means no size evidence');
  assert.ok(Math.abs(S.effectiveN([1, 1, 1, 1]) - 4) < 1e-9);
  assert.ok(S.effectiveN([97, 1, 1, 1]) < 1.1);
  const [lo, hi] = S.wilson(5, 10);
  assert.ok(lo > 0.2 && hi < 0.8);
  assert.ok(Math.abs(S.entropyBits(50) - 1) < 1e-9 && S.entropyBits(99) < 0.09);
});

test('orders are rebuilt from fills: Kalshi by timestamp and side, Polymarket by transaction and wallet', () => {
  const k = [{ id: 'a', t: 1000, dir: 1, price: 34, size: 100, usd: 34 }, { id: 'b', t: 1000, dir: 1, price: 35, size: 100, usd: 35 }, { id: 'c', t: 2000, dir: 1, price: 35, size: 10, usd: 3.5 }];
  const ko = D.toOrders(k, 'kalshi');
  assert.equal(ko.length, 2);
  assert.equal(ko[0].shares, 200);
  assert.ok(Math.abs(ko[0].gain - (100 * 0.66 + 100 * 0.65)) < 1e-9, 'potential gain is what the order wins if right');
  const p = D.toOrders([{ id: 'x', t: 1, dir: -1, price: 8, size: 1000, usd: 80, wallet: '0xw', tx: '0xt' }, { id: 'y', t: 1, dir: -1, price: 9, size: 1000, usd: 90, wallet: '0xw', tx: '0xt' }], 'polymarket');
  assert.equal(p.length, 1);
  assert.equal(p[0].gain, 920 + 910);
});

test('repricings are found against the market’s own volatility, with a multiple-comparison bar', () => {
  const pts = D.pricePath(path((t) => (t < NOW - 6 * H ? 30 : 55)));
  const { sigma } = D.logitSigma(pts);
  const r = D.findRepricings(pts, { now: NOW, sigma });
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].dir, 1);
  assert.ok(r.list[0].strength === 1 && r.threshold > 3);
  const calm = D.pricePath(path(() => 50));
  assert.equal(D.findRepricings(calm, { now: NOW, sigma: D.logitSigma(calm).sigma }).list.length, 0);
});

test('a calm market is ordinary in both models', () => {
  const trades = background(() => 50);
  const pts = path(() => 50);
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: pts, book: book(50), row: row(50) });
  assert.equal(a.cls, 'ordinary');
  assert.equal(a.dims.fpRisk, null, 'false-positive risk is only reported for flagged patterns');
  assert.ok(!M.isSignal(legacy('polymarket', trades, pts, book(50), NOW + 20 * DAY)));
});

test('a decided market with heavy buying at 97–99¢ is public information, not a lead (legacy flagged it)', () => {
  const T = NOW - 10 * H;
  const p = (t) => (t < T ? 45 : 98.2);
  const trades = background(p, { until: T });
  for (let t = T + 5 * 60e3; t < NOW; t += 4 * 60e3) trades.push(tr(t, 500 + rnd() * 30000, 1, 97 + rnd() * 2, `0x${String(Math.floor(rnd() * 80)).padStart(40, 'b')}`));
  const pts = path(p);
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: pts, book: book(98), row: row(98.2, { bid: 97.8, ask: 98.6, ch24: 53 }) });
  assert.equal(a.state.state, 'decided');
  assert.equal(a.cls, 'public-info');
  assert.equal(a.pattern, 'outcome-known');
  assert.equal(a.live, null, 'no live positioning is judged once the outcome is evident');
  assert.ok(M.isSignal(legacy('polymarket', trades, pts, book(98), NOW + 3 * DAY)), 'the legacy model flagged this pattern');
});

test('a new wallet positioned well ahead of a repricing is suspicious, with wallet evidence in stage 2', () => {
  const T = NOW - 6 * H;
  const p = (t) => (t < T ? 30 : 55);
  const trades = background(p);
  const W = `0x${'1'.repeat(40)}`;
  trades.push(tr(NOW - 12 * H, 25000, 1, 30, W), tr(NOW - 11.5 * H, 15000, 1, 30.5, W));
  const pts = path(p);
  const s1 = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: pts, book: book(55), row: row(55, { ch24: 25 }) });
  assert.equal(s1.cls, 'suspicious');
  assert.equal(s1.pattern, 'ahead-of-repricing');
  assert.ok(s1.needs.wallets.some((w) => w.wallet === W), 'stage 1 asks for the wallet behind the position');
  const wallets = new Map([[W, { firstSeen: NOW - 2 * DAY, prevActivity: null, marketsTraded: 1, focusShare: 1 }]]);
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: pts, book: book(55), row: row(55, { ch24: 25 }), wallets });
  assert.equal(a.cls, 'suspicious');
  assert.equal(a.direction, 1);
  assert.ok(a.retro.lines.wallet.strength > 0.8 && a.retro.lines.lead.strength > 0.8);
  assert.ok(a.dims.confidence >= 65 && a.dims.grade === 'High');
  assert.ok(a.dims.priority > 0 && a.dims.priority <= 100);
  assert.match(a.headline, /\$40K of Yes at 30¢/);
  assert.match(a.summary, /Ruled out: near-certain side/);
  assert.ok(Math.abs(a.prices.before - 30) < 1, `price before ${a.prices.before}`);
});

test('a repricing with broad buying after it and the other venue moving too is public information', () => {
  const T = NOW - 6 * H;
  const p = (t) => (t < T ? 30 : 60);
  const trades = background(p);
  for (let t = T + 60e3; t < T + 3 * H; t += 2 * 60e3) trades.push(tr(t, 300 + rnd() * 3000, 1, 45 + rnd() * 15, `0x${String(Math.floor(rnd() * 200)).padStart(40, 'c')}`));
  const pair = { pts: path((t) => (t < T ? 31 : 59)), status: 'verified', venueName: 'Kalshi' };
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(p), book: book(60), row: row(60, { ch24: 30 }), pair });
  assert.equal(a.cls, 'public-info');
  assert.equal(a.pattern, 'repricing-public');
  assert.ok(a.publicSignals.items.some((i) => i.key === 'coMove' && i.strength > 0.5));
});

test('unusual live positioning on a long shot is flagged before any repricing', () => {
  const trades = background(() => 92);
  const W = `0x${'2'.repeat(40)}`;
  trades.push(tr(NOW - 2 * H, 12000, -1, 8, W));
  const wallets = new Map([[W, { firstSeen: NOW - 0.5 * DAY, prevActivity: null, marketsTraded: 1, focusShare: 1 }]]);
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(() => 92), book: book(92), row: row(92), wallets });
  assert.equal(a.cls, 'suspicious');
  assert.equal(a.pattern, 'unusual-positioning');
  assert.equal(a.side, 'No');
  assert.ok(a.prices.remaining.payout > 80, 'the flagged side is still cheap');
});

test('the largest of thousands of ordinary trades in a busy market is not flagged', () => {
  const trades = background(() => 60, { perHour: 40, wallets: 500, lo: 10, hi: 2000 });
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(() => 60), book: book(60), row: row(60) });
  assert.equal(a.cls, 'ordinary');
  assert.ok(a.dims.anomaly < 20);
});

test('Kalshi: one order sweeping the book ahead of a repricing is suspicious without wallet data', () => {
  const T = NOW - 5 * H;
  const p = (t) => (t < T ? 20 : 45);
  const trades = background(p, { perHour: 2 }).map((x) => ({ ...x, wallet: null, tx: null }));
  for (const pr of [20, 20.5, 21]) trades.push({ ...tr(NOW - 13 * H, 4000, 1, pr, null), tx: null });
  const a = D.analyzeMarket({ venue: 'kalshi', now: NOW, trades, points: path(p), book: book(45), row: row(45, { ch24: 25 }) });
  assert.equal(a.cls, 'suspicious');
  assert.equal(a.retro.top.orders, 1, 'three fills with one timestamp are one order');
  assert.equal(a.retro.lines.wallet.available, false);
  assert.ok(a.parts.reliability.some((x) => x.label === 'Trader identity' && x.score < 1));
});

test('ordinary explanations stop a finding: market making, trend following, the other venue first, live games', () => {
  // Market maker: one wallet buys both sides heavily.
  {
    const T = NOW - 6 * H;
    const p = (t) => (t < T ? 40 : 52);
    const trades = background(p);
    const W = `0x${'3'.repeat(40)}`;
    for (let i = 0; i < 20; i++) trades.push(tr(NOW - (30 - i) * H, 3000, 1, 40, W), tr(NOW - (30 - i) * H + 60e3, 3000, -1, 60, W));
    const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(p), book: book(52), row: row(52, { ch24: 12 }), wallets: new Map([[W, { firstSeen: NOW - 300 * DAY, marketsTraded: 400, focusShare: 0.05, largestOtherUsd: 20000 }]]) });
    assert.notEqual(a.cls, 'suspicious');
    assert.equal(a.pattern, 'explained');
    assert.equal(a.cls, 'ordinary', 'market making is ordinary trading, not public information');
  }
  // Other venue moved first.
  {
    const T = NOW - 6 * H;
    const p = (t) => (t < T ? 30 : 50);
    const trades = background(p);
    trades.push(tr(NOW - 12 * H, 30000, 1, 31, `0x${'7'.repeat(40)}`));
    const pair = { pts: path((t) => (t < NOW - 14 * H ? 30 : 50)), status: 'verified', venueName: 'Kalshi' };
    const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(p), book: book(50), row: row(50, { ch24: 20 }), pair });
    assert.equal(a.pattern, 'explained');
    assert.equal(a.cls, 'public-info');
    assert.ok(a.retro.fp.otherVenueFirst.strength > 0.9);
  }
  // Live game.
  {
    const G = NOW - 4 * H;
    const p = (t) => (t < G ? 50 : t < G + H ? 80 : t < G + 2 * H ? 65 : 90);
    const trades = background(p);
    trades.push(tr(G + 1.5 * H, 20000, 1, 66, `0x${'4'.repeat(40)}`));
    const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(p), book: book(90), row: row(90, { category: 'Sports', ch24: 40 }), meta: { gameStart: G }, category: 'Sports' });
    assert.notEqual(a.cls, 'suspicious');
  }
});

test('a move that reversed, or a jump in a thin market, is not a finding', () => {
  {
    const p = (t) => (t < NOW - 20 * H ? 40 : t < NOW - 14 * H ? 60 : 41);
    const trades = background(p);
    trades.push(tr(NOW - 26 * H, 25000, 1, 40, `0x${'9'.repeat(40)}`));
    const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(p), book: book(41), row: row(41, { ch24: -19 }) });
    assert.equal(a.cls, 'ordinary');
    assert.equal(a.pattern, 'unconfirmed');
    assert.match(a.summary, /reversed/);
  }
  {
    const p = (t) => (t < NOW - 6 * H ? 40 : 60);
    const trades = background(p, { perHour: 0.2, lo: 5, hi: 60, wallets: 6 });
    trades.push(tr(NOW - 9 * H, 300, 1, 40, `0x${'5'.repeat(40)}`));
    const thin = { bids: [{ price: 52, size: 40 }], asks: [{ price: 66, size: 30 }], observedAt: NOW };
    const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades, points: path(p), book: thin, row: row(60, { bid: 52, ask: 66, usd24: 400 }) });
    assert.equal(a.cls, 'ordinary');
  }
});

test('venue resolution states exclude a market unless positioning before the move is suspicious', () => {
  const a = D.analyzeMarket({ venue: 'polymarket', now: NOW, trades: background(() => 50), points: path(() => 50), book: book(50), row: row(50), meta: { resolving: 'proposed' } });
  assert.equal(a.cls, 'resolved');
  const k = D.analyzeMarket({ venue: 'kalshi', now: NOW, trades: background(() => 50).map((x) => ({ ...x, wallet: null })), points: path(() => 50), book: book(50), row: row(50), meta: { status: 'closed' } });
  assert.equal(k.cls, 'resolved');
});

test('opposite-outcome pairs are caught; arbitrage must beat Treasury bills over the lockup', () => {
  const pr = (venue, label, mid) => ({ venue, label, eventTitle: 'When will OpenAI release GPT-6?', multi: true, mid, bid: mid - 1, ask: mid + 1 });
  const flipped = O.pairPolarity({ k: pr('kalshi', 'Before Dec 31', 94), p: pr('polymarket', 'No release by December 31', 5) });
  assert.equal(flipped.suspect, true);
  assert.match(flipped.reason, /opposite outcomes/);
  assert.equal(O.pairPolarity({ k: pr('kalshi', 'Before Dec 31', 48), p: pr('polymarket', 'Before December 31', 52) }).suspect, false);
  // 2% over 300 days is about 2.4% a year: below bills, so not worth the capital.
  const slow = O.economics(20, 1000, 300);
  assert.equal(slow.worthIt, false);
  assert.match(slow.why, /Treasury bills/);
  assert.equal(O.economics(20, 1000, 20).worthIt, true);
  assert.equal(O.economics(0.4, 100, 5).worthIt, false, 'a net under the minimum is not worth placing');
});

test('validation summaries: forward moves, resolution agreement, edge over the price, late share', () => {
  const rows = [
    { dir: 1, mid: 30, follow: { h24: 10 }, resolution: { outcome: 'yes' } },
    { dir: 1, mid: 95, follow: { h24: 2 }, resolution: { outcome: 'yes' } },
    { dir: -1, mid: 60, follow: { h24: -5 }, resolution: { outcome: 'yes' } },
  ];
  const s = summarize(rows);
  assert.equal(s.resolved.n, 3);
  assert.ok(Math.abs(s.resolved.agree - 2 / 3) < 0.01);
  assert.equal(s.edge.mean, round1((70 + 5 - 40) / 3));
  assert.ok(Math.abs(s.late.share - 1 / 3) < 0.01, 'the 95¢ Yes flag came after the outcome was priced in');
  assert.ok(s.h24.mean > 0);
});
const round1 = (x) => Math.round(x * 10) / 10;

test('backtest replay uses only past data and scores flags once per episode', () => {
  const close = NOW;
  const jump = close - 3 * DAY;
  const trades = [];
  for (let t = close - 12 * DAY; t < close; t += H / 3) {
    const p = t < jump ? 30 : 75;
    const dir = rnd() < 0.5 ? 1 : -1;
    trades.push({ ...tr(t, 20 + rnd() * 300, dir, dir > 0 ? p : 100 - p, null), wallet: null, tx: null });
  }
  trades.push({ ...tr(jump - 10 * H, 9000, 1, 30, null), wallet: null, tx: null });
  const pts = pathFromTrades(trades, close - 12 * DAY, close);
  assert.ok(pts.length > 200 && pts.every((p, i) => i === 0 || p.t > pts[i - 1].t));
  const rows = replayMarket({ venue: 'kalshi', trades, closes: close, category: 'Economics' });
  assert.ok(rows.length >= 15);
  // No checkpoint before the planted order can have flagged it.
  for (const r of rows) if (r[0] < jump - 10 * H) assert.notEqual(r[6], 'ahead-of-repricing');
  const s = summarizeBacktest([{ id: 'k:x', venue: 'kalshi', outcome: 'yes', rows }]);
  assert.ok(s.current.n >= 1 && s.current.n <= 2, `episodes ${s.current.n}`);
  assert.equal(s.current.agree, 1);
  assert.ok(s.checkpoints === rows.length);
});
