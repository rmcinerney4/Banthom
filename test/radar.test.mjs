// Unit tests for the Intelligence Radar (server/radar/*).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extract, polarityOf, restricted, focalOf, familyOf, implicationsFor } from '../server/radar/entities.mjs';
import { createDevelopments } from '../server/radar/developments.mjs';
import { fisherGreater, analyzeWallets, walletsToLookUp, wilsonLo } from '../server/radar/wallets.mjs';
import { combine, stageFor, skepticalReview, checkMarket, createSituationBook, evidenceFor } from '../server/radar/situations.mjs';
import { metrics, statusOf, testHypothesis, replayMarket, repricingTime, bestMatch } from '../server/radar/validation.mjs';
import { parseAdvisories, parseInspection, surge } from '../server/radar/sources.mjs';
import { createRadarStore } from '../server/radar/store.mjs';
import { openLearningDb } from '../server/learning/db.mjs';

const H = 3600e3;
const D = 24 * H;
const NOW = Date.UTC(2027, 0, 2, 20);

test('entities: countries, people, event types, direction and restricted contracts', () => {
  const a = extract('US strikes Iran by January 31?');
  assert.deepEqual(a.countries.sort(), ['IR', 'US']);
  assert.deepEqual(a.themes, ['military']);
  assert.deepEqual(focalOf(a.countries), ['IR']);
  assert.equal(familyOf(a.themes), 'security');
  assert.equal(polarityOf('Israel x Iran ceasefire holds through January 2?'), -1, 'a ceasefire holding is de-escalation');
  assert.equal(polarityOf('Will the Israel–Iran ceasefire collapse by March?'), 1);
  assert.equal(polarityOf('Iran nuclear talks ended without a deal'), 1);
  assert.ok(restricted('US strikes Iran by January 31?', a.themes), 'war contracts are signal-only');
  assert.ok(restricted('Israel x Iran ceasefire holds?', ['ceasefire']), 'ceasefire contracts resolve on hostilities');
  assert.ok(!restricted('Will WTI crude oil hit $90 in January?', []));
  // The pronoun "us" is not the United States; "U.S." is.
  assert.ok(!extract('Tell us what Iran will do').countries.includes('US'));
  assert.ok(extract('U.S. Embassy in Bahrain orders departure').countries.includes('US'));
  assert.ok(extract('Khamenei speaks').countries.includes('IR'), 'a person links to a country');
  assert.deepEqual(extract('Maduro out as president?').countries, ['VE']);
  assert.ok(implicationsFor('security', ['IR']).some((x) => x.asset === 'oil' && x.dir === 1 && x.validated === false));
});

test('developments: twenty outlets repeating one report are one development; official documents stay separate', () => {
  const dv = createDevelopments();
  const outlets = ['reuters.com', 'apnews.com', 'bbc.co.uk', 'cnn.com', 'aljazeera.com', 'nytimes.com', 'wsj.com', 'ft.com', 'bloomberg.com', 'theguardian.com', 'npr.org', 'axios.com', 'politico.com', 'dw.com', 'france24.com', 'cbsnews.com', 'nbcnews.com', 'foxnews.com', 'thehill.com', 'semafor.com'];
  outlets.forEach((d, i) => dv.add({ source: 'gdelt', kind: 'article', title: i % 2 ? 'Iran nuclear talks collapse in Muscat as Oman mediation fails' : 'Iran nuclear talks collapse in Muscat, Oman mediation fails', url: `https://${d}/a`, domain: d, publishedAt: NOW - 7 * H + i * 60e3 }, NOW));
  dv.add({ source: 'inspection', kind: 'official', title: 'Blocking Property Contributing to Iran’s Missile Program', url: 'https://fr/1', publishedAt: NOW - 3 * H }, NOW);
  dv.add({ source: 'inspection', kind: 'official', title: 'Blocking Property Contributing to Iran’s Missile Program', url: 'https://fr/2', publishedAt: NOW - 3 * H }, NOW);
  const list = dv.list({ now: NOW });
  const talks = list.find((d) => /talks collapse/.test(d.title));
  assert.equal(talks.items.length, 20);
  assert.equal(talks.outlets, 20);
  assert.equal(talks.originalAt, NOW - 7 * H, 'the earliest report’s time');
  assert.equal(list.filter((d) => d.kind === 'official').length, 2, 'two documents are two facts');
  assert.equal(dv.view(talks, NOW).freshness, 'recent');
  assert.equal(list.length, 3);
});

test('wallets: Fisher test, and new-account buying concentrated on one side against the baseline', () => {
  assert.ok(Math.abs(fisherGreater(5, 0, 0, 5) - 1 / 252) < 1e-9);
  assert.ok(Math.abs(fisherGreater(0, 5, 5, 0) - 1) < 1e-9);
  assert.ok(wilsonLo(18, 20) > 0.7 && wilsonLo(10, 20) < 0.5);
  const trades = []; const info = new Map();
  const add = (w, t, dir, usd, price, firstSeen, extra = {}) => { trades.push({ t, dir, usd, price, priceYes: dir > 0 ? price : 100 - price, wallet: w }); if (!info.has(w)) info.set(w, { firstSeen, marketsTraded: extra.markets ?? 100, prevActivity: extra.prev }); };
  for (let i = 0; i < 60; i++) add(`0xold${i}`, NOW - 2 * D - i * H, i % 2 ? 1 : -1, 300, 12, NOW - 400 * D, { prev: NOW - 3 * D });
  for (let i = 0; i < 12; i++) add(`0xold${i}b`, NOW - 6 * H, i % 2 ? 1 : -1, 300, 20, NOW - 400 * D, { prev: NOW - D });
  for (let i = 0; i < 20; i++) add(`0xnew${i}`, NOW - 4 * H + i * 5 * 60e3, 1, 800 + i * 50, 20, NOW - 4 * H + i * 5 * 60e3 - 5 * H, { markets: 1 });
  add('0xdormant', NOW - 5 * H, 1, 9700, 21, NOW - 700 * D, { prev: NOW - 200 * D });
  const w = analyzeWallets({ trades, info, window: { from: NOW - 12 * H, to: NOW }, baseline: { from: NOW - 7 * D, to: NOW - 12 * H } });
  assert.equal(w.side, 1);
  const keys = w.signals.map((s) => s.key);
  for (const k of ['newCohort', 'dormant', 'cluster', 'narrow']) assert.ok(keys.includes(k), `${k} in ${keys}`);
  const nc = w.signals.find((s) => s.key === 'newCohort');
  assert.equal(nc.data.fresh, 20);
  assert.ok(nc.data.pSides < 0.01 && nc.data.pBase < 0.001 && nc.strength > 0.5, JSON.stringify(nc.data));
  // A quiet market: the same wallets, no cohort.
  const quiet = analyzeWallets({ trades: trades.filter((x) => !x.wallet.startsWith('0xnew') && x.wallet !== '0xdormant'), info, window: { from: NOW - 12 * H, to: NOW }, baseline: { from: NOW - 7 * D, to: NOW - 12 * H } });
  assert.ok(!quiet.signals.some((s) => s.key === 'newCohort' || s.key === 'cluster'), JSON.stringify(quiet.signals));
  // Lookups come from trades already seen, largest first.
  const look = walletsToLookUp(trades, { window: { from: NOW - 12 * H, to: NOW }, baseline: { from: NOW - 7 * D, to: NOW - 12 * H }, budget: 10 });
  assert.equal(look[0], '0xdormant');
});

test('evidence: one group counts once, market and trading on the same markets are discounted, attention repeats news', () => {
  const news = Array.from({ length: 20 }, (_, i) => ({ group: 'news', strength: 0.45, at: NOW - i * H }));
  const one = combine([{ group: 'news', strength: 0.45 }]);
  const many = combine(news);
  assert.ok(many.level - one.level < 25, `${one.level} → ${many.level}`);
  const both = combine([{ group: 'market', strength: 0.8 }, { group: 'trading', strength: 0.9 }]);
  assert.equal(both.discounted.market, 0.48);
  const att = combine([{ group: 'news', strength: 0.5 }, { group: 'attention', strength: 0.8 }]);
  assert.equal(att.discounted.attention, 0.4);
});

test('stages: strong trading alone is Developing; public and market evidence together can be Elevated; a failed check sends it back; nothing qualifies without validation', () => {
  const review = { verdict: 'keep' };
  assert.equal(stageFor({ combo: combine([{ group: 'trading', strength: 1 }, { group: 'trading', strength: 0.8 }]), review }).stage, 'developing');
  assert.equal(stageFor({ combo: combine([{ group: 'news', strength: 0.3 }]), review }).stage, 'monitoring');
  const rich = combine([{ group: 'official', strength: 0.85 }, { group: 'news', strength: 0.6 }, { group: 'trading', strength: 1 }, { group: 'market', strength: 0.5 }]);
  assert.equal(stageFor({ combo: rich, review }).stage, 'elevated');
  assert.equal(stageFor({ combo: rich, review: { verdict: 'reject' } }).stage, 'monitoring');
  assert.equal(stageFor({ combo: rich, review: { verdict: 'downgrade' } }).stage, 'developing');
  assert.equal(stageFor({ combo: rich, review, opportunity: { qualified: true }, validation: { status: 'testing' } }).stage, 'elevated');
  assert.equal(stageFor({ combo: rich, review, opportunity: { qualified: true }, validation: { status: 'validated' } }).stage, 'qualified');
});

test('skeptical review: an already-priced, one-trader thin market fails', () => {
  const w = { stats: { bothSides: 3, topWallet: { wallet: '0x1', share: 0.8 }, coverage: 1 }, signals: [] };
  const items = [{ group: 'trading', strength: 0.9, at: NOW - 2 * H }];
  const r = skepticalReview({ items, combo: combine(items), devs: [], markets: [], wallets: new Map([['m', w]]), reaction: { move: 50, covered: 0.7 }, validation: null, rules: null, depth: 500 });
  assert.equal(r.verdict, 'reject');
  const byKey = Object.fromEntries(r.questions.map((q) => [q.key, q.verdict]));
  assert.equal(byKey.thin, 'fail'); assert.equal(byKey.reacted, 'fail'); assert.equal(byKey.hedging, 'concern'); assert.equal(byKey.history, 'unknown');
  assert.equal(r.questions.length, 9);
});

test('opportunity checks: war contracts are signal-only; edges need a validated estimate; depth and slippage from the book', () => {
  const row = { id: 'polymarket:1', venue: 'polymarket', category: 'Geopolitics', title: 'US strikes Iran by January 31?', bid: 33, ask: 35, mid: 34, closes: NOW + 20 * D, observedAt: NOW - 60e3, restricted: true };
  const a = checkMarket({ row, side: 1, sinceAt: NOW - 6 * H, priceAtSignal: 13, now: NOW });
  assert.equal(a.eligibility.status, 'signal-only');
  assert.ok(a.blocking.includes('The owner may trade it'));
  assert.equal(a.kind, 'unusual-activity');
  assert.equal(a.qualified, false);
  const k = { id: 'kalshi:OIL', venue: 'kalshi', category: 'Economics', title: 'WTI above $90?', bid: 20, ask: 22, mid: 21, closes: NOW + 20 * D, observedAt: NOW - 60e3, restricted: false };
  const book = { asks: [{ price: 22, size: 500 }, { price: 23, size: 2000 }], bids: [{ price: 20, size: 800 }] };
  const b = checkMarket({ row: k, side: 1, book, research: { evDirect: 3.2, validated: true, source: 'research' }, now: NOW });
  assert.equal(b.eligibility.status, 'listed');
  assert.ok(b.avg > 22 && b.avg < 23, String(b.avg));
  assert.equal(b.qualified, true);
  const c = checkMarket({ row: k, side: 1, book, research: { evDirect: 3.2, validated: false, source: 'research' }, now: NOW });
  assert.equal(c.qualified, false, 'an experimental estimate never qualifies');
  const d = checkMarket({ row: { ...k, mid: 98.5, bid: 98, ask: 99 }, side: 1, now: NOW });
  assert.ok(d.blocking.includes('Outcome not already evident'));
});

test('situations: items join the situation of their primary country, and a country mentioned by its members', () => {
  const book = createSituationBook();
  book.setGravity(new Map([['IR', 12], ['IL', 6], ['OM', 0]]));
  const s1 = book.assign('security', ['IR', 'OM'], NOW, { countries: ['IR', 'OM'] });
  book.place('devs', 'v1', s1, ['IR', 'OM']);
  const s2 = book.assign('security', ['IR'], NOW, { countries: ['IR'] });
  assert.equal(s1.id, s2.id);
  book.place('devs', 'v2', s2, ['IR']);
  book.place('devs', 'v3', book.assign('security', ['BH', 'IR'], NOW, { countries: ['BH', 'IR'] }), ['BH', 'IR']);
  const s4 = book.assign('security', ['BH'], NOW, { countries: ['BH'] });
  assert.equal(s4.id, s1.id, 'the Bahrain advisory joins the Iran situation');
  const s5 = book.assign('security', ['IL', 'IR'], NOW, { countries: ['IL', 'IR'] });
  assert.equal(s5.id, s1.id, 'the Israel–Iran ceasefire market joins it too');
  assert.notEqual(book.assign('economic', ['IR'], NOW).id, s1.id, 'sanctions are a different situation');
  book.retitle(s1);
  assert.equal(s1.title, 'Iran: security and conflict');
  const ev = evidenceFor({ devs: [{ id: 'a', kind: 'advisory', title: 'Bahrain: Level 4', originalAt: NOW - H, firstSeenAt: NOW - H, freshness: 'new', meta: { level: 4, departure: 'ordered departure', name: 'Bahrain' }, themes: ['evacuation'] }], now: NOW });
  assert.equal(ev[0].group, 'official'); assert.equal(ev[0].direction, 1); assert.ok(ev[0].strength >= 0.8);
});

test('forward-test metrics: hit rate against prices, simulated profit on tradable markets only, drawdown and status', () => {
  const preds = [];
  for (let i = 0; i < 40; i++) preds.push({ id: `p${i}`, situation: `s${i % 20}`, at: NOW - (40 - i) * D, resolved_at: NOW - (39 - i) * D, stage: 'developing', family: 'security', first_group: 'trading', venue: 'kalshi', category: 'Politics', side: 'yes', price: 20, ask: 21, y: i % 2, restricted: i % 4 === 0, kinds: ['newCohort'] });
  const m = metrics(preds, { now: NOW });
  assert.equal(m.graded, 40);
  assert.equal(m.all.hitRate, 0.5);
  assert.equal(m.all.implied, 0.2);
  assert.ok(m.all.excess > 0.29 && m.all.excessCi[0] > 0);
  assert.equal(m.all.tradable, 30, 'restricted markets are excluded from profit');
  assert.ok(m.all.pnlTotal > 0 && m.all.maxDrawdown > 0);
  assert.equal(m.status.status, 'validated');
  assert.equal(statusOf({ n: 3 }).status, 'insufficient-data');
  const losers = preds.map((p) => ({ ...p, y: 0 }));
  assert.notEqual(metrics(losers, { now: NOW }).status.status, 'validated');
});

test('hypotheses are tested only on predictions made after they were written', () => {
  const h = { created_at: NOW - 10 * D, test: { field: 'first_group', value: 'news', expect: 'worse', minN: 5 } };
  const mk = (i, g, y, at) => ({ id: `x${i}`, situation: `s${i}`, at, first_group: g, side: 'yes', price: 50, y });
  const before = Array.from({ length: 20 }, (_, i) => mk(i, 'news', 1, NOW - 20 * D));
  assert.equal(testHypothesis(h, before).status, 'collecting');
  const after = [...Array.from({ length: 10 }, (_, i) => mk(100 + i, 'news', 0, NOW - D)), ...Array.from({ length: 10 }, (_, i) => mk(200 + i, 'trading', 1, NOW - D))];
  const r = testHypothesis(h, [...before, ...after]);
  assert.equal(r.status, 'supported', JSON.stringify(r.result));
});

test('sources: travel advisories, Federal Register public inspection, and surges', () => {
  const xml = `<rss><channel><item><title>Bahrain - Level 4: Do Not Travel</title><link>https://travel.state.gov/bhr.html</link><pubDate>Fri, 01 Jan 2027 00:00:00 GMT</pubDate><description><![CDATA[<p>On January 1 the Department ordered the departure of non-emergency employees.</p>]]></description><category domain="Threat-Level">Level 4: Do Not Travel</category><category domain="Country-Tag">BA</category></item></channel></rss>`;
  const a = parseAdvisories(xml)[0];
  assert.equal(a.level, 4); assert.equal(a.tag, 'BA'); assert.equal(a.departure, 'ordered departure'); assert.deepEqual(a.countries, ['BH']);
  const fr = parseInspection({ results: [
    { title: 'Blocking Property of Persons Contributing to Iran’s Missile Program', type: 'Presidential Document', filed_at: '2027-01-02T17:00:00Z', publication_date: '2027-01-03', agencies: [{ slug: 'executive-office-of-the-president', name: 'Executive Office of the President' }] },
    { title: 'Food labeling', type: 'Notice', agencies: [{ slug: 'food-and-drug-administration' }] },
  ] });
  assert.equal(fr.length, 1); assert.equal(fr[0].publishedAt, Date.parse('2027-01-02T17:00:00Z')); assert.deepEqual(fr[0].countries, ['IR']);
  const pts = Array.from({ length: 96 }, (_, i) => ({ t: NOW - (96 - i) * 15 * 60e3, n: i >= 88 ? 60 : 6 }));
  const s = surge(pts, { windowN: 8 });
  assert.ok(s.known && s.ratio > 5 && s.z > 5, JSON.stringify(s));
  assert.equal(s.risingSince, pts[88].t);
});

test('the Radar’s record is append-only and forward predictions are frozen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-db-'));
  const db = await openLearningDb(path.join(dir, 'lab.sqlite'), { log: () => {} });
  assert.ok(db.ok);
  const st = createRadarStore();
  st.attach(db);
  const item = st.item({ source: 'gdelt', kind: 'article', title: 'x', url: 'https://x' }, NOW);
  assert.throws(() => db.exec(`UPDATE radar_items SET title = 'y' WHERE id = '${item}'`), /append-only/);
  assert.throws(() => db.exec(`DELETE FROM radar_items WHERE id = '${item}'`), /append-only/);
  const pid = st.predict({ situation: 's1', stage: 'developing', level: 50, market: 'polymarket:1', side: 'yes', price: 20, ask: 21, method: 'radar-1.0.0' }, NOW);
  st.predict({ situation: 's1', stage: 'developing', level: 70, market: 'polymarket:1', side: 'yes', price: 30, ask: 31, method: 'radar-1.0.0' }, NOW + H);
  assert.equal(st.prediction(pid).price, 20, 'the first prediction at a stage is kept');
  assert.throws(() => db.exec(`UPDATE radar_predictions SET price = 25 WHERE id = '${pid}'`), /cannot be changed/);
  st.grade(pid, 1, NOW + D, NOW + D);
  assert.throws(() => db.exec(`UPDATE radar_predictions SET y = 0 WHERE id = '${pid}'`), /cannot be changed/);
  assert.throws(() => db.exec(`DELETE FROM radar_predictions WHERE id = '${pid}'`), /kept/);
  const integ = db.integrity();
  assert.ok(integ.ok && integ.appendOnlyTriggers === integ.expectedTriggers && integ.expectedTriggers === 28, JSON.stringify(integ));
  assert.ok(db.count() >= 3, 'journaled');
  db.close();
});

test('historical replay: detects a cohort before the event, uses no trade from after each checkpoint, and dates repricings', async () => {
  const T = NOW - 3 * D;
  const points = [];
  for (let t = T - 10 * D; t <= T + 6 * H; t += H) points.push({ t, mid: t < T ? 10 : 95 });
  assert.equal(repricingTime(points, 'yes'), points.find((p) => p.mid === 95).t - H);
  const trades = [];
  for (let i = 0; i < 200; i++) trades.push({ t: T - 6 * D + i * 30 * 60e3, dir: i % 2 ? 1 : -1, usd: 300, price: 10, wallet: `0xo${i % 30}` });
  for (let i = 0; i < 18; i++) trades.push({ t: T - 8 * H + i * 10 * 60e3, dir: 1, usd: 1500, price: 11, wallet: `0xn${i}` });
  for (let i = 0; i < 40; i++) trades.push({ t: T + 10 * 60e3 + i * 60e3, dir: 1, usd: 5000, price: 96, wallet: `0xlate${i}` });
  const calls = [];
  const io = {
    history: async () => points,
    trades: async (id, { sinceMs, untilMs }) => ({ trades: trades.filter((x) => x.t >= sinceMs && x.t <= untilMs), truncated: false }),
    walletStats: async (a) => { calls.push(a); return a.startsWith('0xn') ? { firstSeen: T - 9 * H, marketsTraded: 1 } : a.startsWith('0xlate') ? { firstSeen: T, marketsTraded: 1 } : { firstSeen: T - 500 * D, marketsTraded: 200 }; },
    prevActivity: async () => null,
  };
  const r = await replayMarket({ market: { id: 'x', question: 'US strikes Iran by December 31?', outcome: 'yes', closes: T + D }, side: 'yes', eventAt: T, io });
  assert.equal(r.status, 'done');
  assert.ok(r.detection.developing && r.detection.developing.leadHours > 0, r.summary);
  assert.ok(r.detection.developing.price < 20, 'detected before the price moved');
  assert.ok(!calls.some((a) => a.startsWith('0xlate')), 'no lookup of a wallet that only traded after the event');
  assert.equal(r.won, true);
  assert.ok(bestMatch([{ id: '1', question: 'US strikes Iran by February 28?', closed: true }], 'US strikes Iran by February 28'));
  assert.equal(bestMatch([{ id: '1', question: 'US strikes Iran by December 31, 2026?', closed: true }], 'US strikes Iran by February 28'), null, 'a different deadline is a different market');
});
