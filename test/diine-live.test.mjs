// Unit tests: live order-book messages, news keywords and timing, opportunity briefs, the store, and
// wallet track records in the detector.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { applyMessage, bookView, createBookStream } from '../server/diine/polyws.mjs';
import { keywordsFor, parseSeen, timingAt } from '../server/diine/news.mjs';
import { briefFor, lifetimeStats, confidenceOf } from '../server/diine/brief.mjs';
import { openStore } from '../server/diine/store.mjs';
import { walletAtypicality } from '../server/diine/detect.mjs';
import { gradeRecords, gradeOf } from '../server/diine/validate.mjs';

const HOUR = 3600e3;

test('book snapshots and price changes keep a correct book', () => {
  const books = new Map();
  let ch = applyMessage(books, [{ event_type: 'book', asset_id: 'T', bids: [{ price: '0.40', size: '100' }, { price: '0.41', size: '50' }], asks: [{ price: '0.45', size: '80' }, { price: '0.43', size: '20' }] }]);
  assert.deepEqual([...ch], ['T']);
  let v = bookView(books.get('T'));
  assert.deepEqual(v.bids.map((l) => l.price), [41, 40]);
  assert.deepEqual(v.asks.map((l) => l.price), [43, 45]);
  ch = applyMessage(books, { event_type: 'price_change', price_changes: [{ asset_id: 'T', price: '0.43', size: '0', side: 'SELL' }, { asset_id: 'T', price: '0.42', size: '10', side: 'SELL' }, { asset_id: 'U', price: '0.5', size: '1', side: 'BUY' }] });
  v = bookView(books.get('T'));
  assert.deepEqual(v.asks.map((l) => [l.price, l.size]), [[42, 10], [45, 80]], 'a size of 0 removes the level');
  assert.ok(!books.has('U'), 'changes before a snapshot are ignored');
  assert.equal(applyMessage(books, 'garbage').size, 0);
});

test('the stream subscribes, reconnects with backoff and reports its state', async () => {
  const made = [];
  class FakeWS {
    constructor(url) { this.url = url; this.sent = []; made.push(this); setTimeout(() => this.onopen && this.onopen(), 1); }
    send(x) { this.sent.push(x); }
    close() { this.closed = true; }
  }
  const changes = [];
  const s = createBookStream({ url: 'ws://x', WebSocketImpl: FakeWS, onChange: (id) => changes.push(id), log: () => {} });
  s.setAssets(['b', 'a']);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(made.length, 1);
  assert.deepEqual(JSON.parse(made[0].sent[0]), { assets_ids: ['a', 'b'], type: 'market' });
  made[0].onmessage({ data: JSON.stringify({ event_type: 'book', asset_id: 'a', bids: [{ price: '0.2', size: '5' }], asks: [] }) });
  assert.deepEqual(changes, ['a']);
  assert.ok(s.book('a'), 'a book is served while the stream is up');
  made[0].onclose();
  assert.equal(s.status().connected, false);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(made.length, 2, 'reconnected');
  s.setAssets(['a', 'b']);
  assert.equal(made.length, 2, 'the same set does not reconnect');
  s.stop();
});

test('news keywords: proper nouns first, no stop words or numbers', () => {
  assert.deepEqual(keywordsFor({ eventTitle: 'Will Apple announce a foldable iPhone by December 31, 2026?', label: '' }), ['Apple', 'foldable', 'iPhone']);
  const k = keywordsFor({ eventTitle: 'Fed decision in December 2026?', label: 'Hike 25bps', multi: true });
  assert.ok(k.includes('Fed') && !k.includes('December') && !k.includes('2026'));
  assert.equal(parseSeen('20261228T143000Z'), Date.UTC(2026, 11, 28, 14, 30, 0));
  assert.equal(parseSeen('nope'), null);
});

test('news timing: a burst just before t0 is strong; a steady trickle is not', () => {
  const t0 = Date.UTC(2026, 11, 20);
  const from = t0 - 72 * HOUR;
  const burst = { query: 'x', terms: ['a', 'b'], from, to: t0 + 10 * HOUR, articles: [-2, -1.5, -1, -0.8, -0.5].map((h) => ({ t: t0 + h * HOUR, title: 'a b', domain: 'x.com' })) };
  assert.ok(timingAt(burst, t0).strength > 0.8);
  const steady = { ...burst, articles: Array.from({ length: 36 }, (_, i) => ({ t: from + i * 2 * HOUR, title: 'a b', domain: 'x.com' })) };
  assert.ok(timingAt(steady, t0).strength < 0.2, 'six articles in 12 h is normal for a topic with three a day... per 2 h');
  const after = { ...burst, articles: [{ t: t0 + 3 * HOUR, title: 'a b', domain: 'y.com' }] };
  const tm = timingAt(after, t0);
  assert.equal(tm.strength, 0);
  assert.equal(tm.firstAfter.domain, 'y.com');
});

test('briefs: a checklist confidence, steps, and time sensitivity from DIINE’s own records', () => {
  const now = Date.now();
  const o = {
    id: 'x', kind: 'pair', class: 'unconfirmed', pairStatus: 'suggested', evaluatedAt: now - 30e3, netUsd: 8.29, capitalUsd: 360, returnPct: 2.3, annualizedPct: 38, beatsRiskFree: true, lockupDays: 22,
    markets: [{ venue: 'kalshi', mid: 38, url: 'https://kalshi.com/markets/kxbtc', eventTitle: 'BTC', label: 'BTC' }, { venue: 'polymarket', mid: 47, url: 'https://polymarket.com/event/btc', eventTitle: 'BTC', label: 'BTC' }],
    detail: { booksFresh: true, feesModeled: true, best: { sets: 400, feesUsd: 13.7, legs: [{ venue: 'kalshi', side: 'yes', avgPrice: 38, qty: 400, costUsd: 152, feeUsd: 6.6, best: 38, fills: [{ price: 38, size: 200 }, { price: 39, size: 200 }] }, { venue: 'polymarket', side: 'no', avgPrice: 54, qty: 400, costUsd: 216, feeUsd: 7.1, best: 53, fills: [{ price: 53, size: 400 }] }] } },
    risks: ['r'],
  };
  const history = Array.from({ length: 9 }, (_, i) => ({ kind: 'pair', class: 'unconfirmed', minutes: 10 + i * 5 }));
  const b = briefFor(o, { now, seen: { firstSeen: now - 50 * 60e3, checks: 5 }, history, bookAges: [30, 45] });
  assert.equal(b.confidence.label, 'Medium', 'one failed check (unverified pair)');
  assert.match(b.time.text, /median of 30 min \(9 seen\)/);
  assert.equal(b.time.urgency, 'High', 'it has outlived the typical gap');
  assert.equal(b.steps.length, 5);
  assert.match(b.steps[3], /thinner leg first \(Kalshi Yes, limit 39¢\)/, 'the limit is the deepest price the set needs');
  assert.match(b.what, /costs 95\.4¢ all-in/);
  assert.equal(b.links.length, 2);
  assert.equal(lifetimeStats(history.slice(0, 3), 'pair', 'unconfirmed').median, null, 'needs five finished opportunities');
  assert.equal(confidenceOf([{ ok: true }, { ok: false }, { ok: false }]), 'Low');
});

test('the store keeps calibration samples and values', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'store-')), 'd.sqlite');
  const st = await openStore(file, () => {});
  assert.equal(st.ok, true);
  st.addCalibSamples([{ venue: 'kalshi', market: 'kalshi:A', event: 'kalshi:E', category: 'X', closes: 10, h: 6, t: 1, p: 40, bid: 39, ask: 41, spread: 2, y: 1 }, { venue: 'kalshi', market: 'kalshi:A', event: 'kalshi:E', category: 'X', closes: 10, h: 6, t: 1, p: 42, y: 1 }]);
  const rows = st.calibSamples();
  assert.equal(rows.length, 1, 'one row per market and horizon');
  assert.equal(rows[0].p, 42);
  assert.equal(rows[0].hours, 6);
  st.setMeta('k', { a: 1 });
  assert.deepEqual(st.getMeta('k'), { a: 1 });
  st.close();
});

test('wallet track record counts only clear, earlier success', () => {
  const t0 = Date.now();
  const base = { firstSeen: t0 - 400 * 864e5, prevActivity: t0 - 864e5, marketsTraded: 200, focusShare: 0.1, largestOtherUsd: 5000 };
  const plain = walletAtypicality(base, { t0, usd: 3000 });
  const strong = walletAtypicality({ ...base, record: { n: 60, wins: 52, pnl: 9000, cost: 20000 } }, { t0, usd: 3000 });
  const lucky = walletAtypicality({ ...base, record: { n: 6, wins: 6, pnl: 900, cost: 2000 } }, { t0, usd: 3000 });
  assert.ok(strong.score > plain.score, 'a long winning record raises atypicality');
  assert.equal(lucky.skilled, null, 'six wins are too few to count');
  assert.equal(strong.record.winRate, 0.867);
});

test('confidence grades carry their own track record', () => {
  assert.equal(gradeOf(70), 'High');
  assert.equal(gradeOf(50), 'Medium');
  assert.equal(gradeOf(10), 'Low');
  const f = Array.from({ length: 25 }, (_, i) => ({ confidence: 70, dir: 1, follow: { h24: i < 15 ? 3 : -1 } }));
  const g = gradeRecords(f);
  assert.equal(g.High.n, 25);
  assert.equal(g.High.rate, 0.6);
  assert.ok(g.High.enough && g.High.lo < 0.6 && g.High.hi > 0.6);
  assert.equal(g.Low.n, 0);
});
