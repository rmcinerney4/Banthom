// End-to-end check of DIINE: the real server and venue adapters run against the stand-in venue APIs in
// test/fixtures/mock-venues.mjs (synthetic data with planted anomalies). Run: node --test test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const procs = [];
let base;
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p, opts) => { const res = await fetch(base + p, { redirect: 'manual', ...opts }); let body = null; try { body = await res.json(); } catch { /* not JSON */ } return { status: res.status, body, headers: res.headers }; };

before(async () => {
  const [kp, pp, sp] = [await freePort(), await freePort(), await freePort()];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diine-'));
  procs.push(spawn(process.execPath, [path.join(ROOT, 'test/fixtures/mock-venues.mjs'), String(kp), String(pp)], { stdio: 'ignore' }));
  await sleep(400);
  const env = {
    ...process.env, PORT: String(sp), REVIEW_KEY: 'test', REVIEWS_FILE: path.join(dir, 'reviews.json'),
    KALSHI_API_BASE: `http://127.0.0.1:${kp}/trade-api/v2`, POLYMARKET_GAMMA_BASE: `http://127.0.0.1:${pp}`, POLYMARKET_CLOB_BASE: `http://127.0.0.1:${pp}`, POLYMARKET_DATA_BASE: `http://127.0.0.1:${pp}`,
    DIINE_FIRST_SCAN_SECONDS: '0', DIINE_KALSHI_SPACING_MS: '200', DIINE_POLYMARKET_SPACING_MS: '50', DIINE_BACKTEST_FIRST_MINUTES: '0', DIINE_CALIBRATION_FIRST_MINUTES: '0',
    DIINE_NEWS_BASE: `http://127.0.0.1:${pp}/gdelt`, DIINE_NEWS_SPACING_MS: '1000', DIINE_POLY_WS_URL: `ws://127.0.0.1:${pp}/ws/market`, DIINE_STORE_FILE: path.join(dir, 'diine.sqlite'),
    ANTHROPIC_API_KEY: 'test-key', DIINE_HOSTS: 'diine.example.test', BANTHOM_URL: 'https://banthom.example.test', ANTHROPIC_BASE_URL: `http://127.0.0.1:${pp}`,
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  base = `http://127.0.0.1:${sp}`;
  for (let i = 0; i < 200 && !(/\[diine\] cycle 1/.test(log) && /\[diine\] backtest/.test(log) && /\[diine\] calibration/.test(log)); i++) await sleep(500);
  assert.match(log, /\[diine\] cycle 1/, `DIINE never finished a cycle:\n${log}`);
  assert.match(log, /\[diine\] backtest: replayed 2/, `The backtest never ran:\n${log}`);
  assert.match(log, /\[diine\] calibration: sampled 2 resolved markets/, `The calibration never ran:\n${log}`);
  assert.match(log, /\[diine\] store: SQLite/, `The store didn't open:\n${log}`);
  assert.doesNotMatch(log, /ExperimentalWarning/, 'the node:sqlite warning is kept out of the logs');
  await sleep(1500); // let the live book stream deliver its first update
});
after(() => { for (const p of procs) p.kill(); });

test('status reports monitoring, classes, exclusions and the backtest', async () => {
  const { status, body } = await get('/api/diine/status');
  assert.equal(status, 200);
  assert.equal(body.monitoring, 'monitoring');
  assert.equal(body.model, '0.3.0');
  assert.equal(body.trackedMarkets.kalshi, 5);
  assert.equal(body.trackedMarkets.polymarket, 9);
  assert.equal(body.classes.suspicious, 2);
  assert.ok(body.legacySignals >= 3, 'the legacy model still runs alongside for comparison');
  assert.ok(body.excluded.kalshi && body.excluded.polymarket);
  assert.ok(body.lines.lead && body.patterns['ahead-of-repricing']);
  assert.equal(body.backtest.markets, 2);
});

test('findings: the planted insider patterns are suspicious; the decided market is public information', async () => {
  const { body } = await get('/api/diine/findings');
  assert.deepEqual(body.suspicious.map((r) => r.id).sort(), ['kalshi:KXTXSEN-26-R', 'polymarket:501']);
  for (const r of body.suspicious) {
    assert.equal(r.pattern, 'ahead-of-repricing');
    assert.ok(r.dims.priority > 0 && r.dims.confidence > 0 && r.dims.fpRisk != null);
    assert.ok(r.card.summary.length > 80 && r.card.evidence.length >= 2 && r.card.checks.length >= 5);
    assert.ok(r.detectedAt && r.priceAtDetection != null, 'price at detection is recorded');
    assert.ok(r.url.startsWith('https://'), 'each finding links to the venue');
    assert.ok(r.card.prices.remaining && r.card.prices.before != null);
    assert.ok(r.pricing === null || typeof r.pricing.text === 'string');
  }
  const decided = body.publicInfo.find((r) => r.id === 'polymarket:1001');
  assert.ok(decided, 'the decided market is listed as public information');
  assert.equal(decided.pattern, 'outcome-known');
  assert.ok(decided.legacy.signal, 'the legacy model flagged it as a signal');
});

test('all analyzed markets: quiet markets are ordinary; filters work', async () => {
  const { body } = await get('/api/diine/signals?limit=100');
  const by = Object.fromEntries(body.rows.map((r) => [r.id, r]));
  for (const id of ['kalshi:KXFED-26DEC-CUT25', 'polymarket:801', 'polymarket:901']) assert.equal(by[id].cls, 'ordinary', `${id} should be ordinary`);
  assert.ok(body.rows.every((r) => !r.card), 'the screener stays light');
  const k = await get('/api/diine/signals?venue=kalshi&class=suspicious');
  assert.deepEqual(k.body.rows.map((r) => r.id), ['kalshi:KXTXSEN-26-R']);
  const searched = await get('/api/diine/signals?q=iphone');
  assert.deepEqual(searched.body.rows.map((r) => r.id), ['polymarket:501']);
});

test('market analysis carries every finding field, evidence and sources, never profile names', async () => {
  const { status, body } = await get('/api/diine/markets/polymarket/501');
  assert.equal(status, 200);
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('should-not-be-shown') && !raw.includes('Hidden-Pseudonym'), 'Polymarket names and pseudonyms must never reach the client');
  const f = body.finding;
  assert.equal(f.cls, 'suspicious');
  for (const k of ['anomaly', 'fpRisk', 'reliability', 'quality', 'freshness', 'confidence', 'priority']) assert.ok(Number.isFinite(f.dims[k]), `dimension ${k}`);
  assert.ok(f.parts.reliability.length >= 4 && f.parts.quality.length >= 3, 'each dimension shows its parts');
  assert.ok(f.summary && f.risks.length && f.prices.remaining);
  const retro = body.analysis.retro;
  assert.ok(retro.lines.lead.strength > 0.5 && retro.top.wallet === '0x1111111111111111111111111111111111111111');
  assert.ok(retro.top.profile && retro.top.profile.ageDays <= 3, 'the wallet behind the position was profiled');
  assert.ok(body.history.bands.some((b) => b.tone === 'move') && body.history.markers.some((m) => m.kind === 'trade'));
  assert.ok(body.legacy && typeof body.legacy.score === 'number');
  assert.ok(body.sources.length >= 3);
  // News timing: coverage came only after the positions, so it doesn't explain them.
  assert.ok(body.news && body.news.terms.includes('Apple') && body.news.articles.length >= 3, 'matching articles are listed');
  const nf = retro.fp.newsFirst;
  assert.ok(nf.available && nf.strength === 0 && /after the positions began/.test(nf.text), nf.text);
  assert.ok(body.newsSource && /GDELT/.test(body.newsSource.label));
  assert.ok(body.sources.some((x) => /GDELT/.test(x.label)));
});

test('news before a move counts as public information', async () => {
  const { body } = await get('/api/diine/markets/polymarket/1001');
  assert.ok(body.news && body.news.articles.some((a) => /Senate confirms Fed chair/.test(a.title)), JSON.stringify(body.news));
  assert.notEqual(body.finding.cls, 'suspicious');
});

test('opportunities: classes renamed, summaries written, related-signal noise gone', async () => {
  const { body } = await get('/api/diine/opportunities');
  const pair = body.rows.find((o) => o.kind === 'pair');
  const basket = body.rows.find((o) => o.kind === 'basket');
  assert.equal(pair.class, 'unconfirmed', 'an unverified pair is never confirmed arbitrage');
  assert.ok(pair.netUsd > 0 && pair.capitalUsd > 0 && pair.risks.some((r) => /not been verified/.test(r)));
  assert.match(pair.summary, /netting \$8\.29/);
  assert.equal(basket.class, 'unconfirmed', 'an outcome set is never confirmed arbitrage');
  assert.ok(!body.rows.some((o) => o.class === 'signal' || o.kind === 'signal'));
  assert.ok(body.riskFreePct > 0);
  const legacyName = await get('/api/diine/opportunities?class=potential');
  assert.equal(legacyName.body.matched, body.rows.filter((o) => o.class === 'unconfirmed').length, 'old class names still filter');
  const one = await get(`/api/diine/opportunities/${pair.id}`);
  assert.equal(one.status, 200);
  assert.ok(one.body.detail.best.sets >= 400);
  // Every opportunity carries a brief: what, why, money, liquidity, confidence checks, time, steps, links.
  for (const o of body.rows) {
    const b = o.brief;
    assert.ok(b && b.what && b.why && b.steps.length >= 2 && b.confidence.checks.length >= 1 && b.time.text, `brief for ${o.kind}`);
    assert.match(b.confidence.basis, /not a probability/);
    assert.ok(['High', 'Medium', 'Low'].includes(b.time.urgency));
    assert.ok(o.markets.every((m) => /^https:\/\//.test(m.url)), 'every market links to its venue');
  }
  assert.equal(pair.brief.confidence.checks.find((c) => /verified/.test(c.text)).ok, false);
  assert.ok(pair.brief.steps.some((x) => /thinner leg first/.test(x)));
  assert.ok(pair.brief.liquidity.sets >= 400 && pair.brief.net.perSetCents < 100);
  // No directional value opportunities without a calibration that passed its out-of-sample tests.
  assert.ok(!body.rows.some((o) => o.class === 'value'));
});

test('the Polymarket leg of an opportunity follows the live book stream', async () => {
  const h = await get('/api/diine/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.liveBooks.connected, true, JSON.stringify(h.body.liveBooks));
  assert.ok(h.body.liveBooks.messages >= 1 && h.body.liveBooks.books >= 1);
  const { body } = await get('/api/diine/opportunities');
  const pair = body.rows.find((o) => o.kind === 'pair');
  assert.ok(pair.live && pair.live.source === 'Polymarket WebSocket', 'the pair was re-evaluated from the live book');
});

test('calibration: samples from resolved markets, gates closed with reasons', async () => {
  const { status, body } = await get('/api/diine/calibration');
  assert.equal(status, 200);
  for (const v of ['kalshi', 'polymarket']) {
    const r = body.venues[v];
    assert.ok(r && r.samples >= 2, `${v} samples`);
    assert.equal(r.gate.fairValue, false);
    assert.match(r.gate.reasons[0], /Needs more resolved markets/);
  }
  const f = await get('/api/diine/findings');
  assert.ok(f.body.suspicious.every((r) => r.fair == null), 'no fair probability is shown without a passing calibration');
  assert.ok(f.body.gradeRecords && f.body.gradeRecords.High && f.body.gradeRecords.High.enough === false);
});

test('health and the live event stream', async () => {
  const { body } = await get('/api/diine/health');
  assert.equal(body.store.kind, 'sqlite');
  assert.ok(body.store.samples >= 4);
  assert.ok(body.sources['kalshi-trades'] && body.sources['kalshi-trades'].errorRate === 0);
  assert.ok(body.news.ok >= 1 && body.memory.rssMb > 0);
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/diine/stream`, { signal: ctrl.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /event: hello\ndata: \{"cycle":\d+/);
  ctrl.abort();
});

test('wallet page shows the address, public activity and DIINE positions', async () => {
  const { status, body } = await get('/api/diine/wallets/0x1111111111111111111111111111111111111111');
  assert.equal(status, 200);
  assert.equal(body.marketsTraded, 1);
  assert.ok(body.open.length === 1 && body.diineMarkets.some((m) => m.marketId === 'polymarket:501' && m.positions.length));
  assert.ok(!JSON.stringify(body).includes('should-not-be-shown'));
  assert.equal(body.byCondition, undefined);
  assert.equal(body.topTrades, undefined);
});

test('validation and backtest reports, input checks, and the DIINE site at /diine and on its own host', async () => {
  const v = await get('/api/diine/validation');
  assert.equal(v.status, 200);
  assert.equal(v.body.current.all.n, 2);
  assert.ok(v.body.legacy.n >= 3 && v.body.current.control && v.body.note);
  const b = await get('/api/diine/backtest');
  assert.equal(b.status, 200);
  assert.equal(b.body.markets, 2);
  assert.ok(b.body.checkpoints >= 30);
  assert.ok(b.body.legacy.n >= 1 && b.body.legacy.late > 0, 'the legacy model flagged the decided market late');
  assert.equal(b.body.current.late, 0, 'model 0.2 raised no late flags');
  assert.ok(b.body.current.n >= 1 && b.body.current.agree === 1);
  assert.equal((await get('/api/diine/markets/polymarket/abc')).status, 400);
  assert.equal((await get('/api/diine/markets/nowhere/1')).status, 404);
  assert.equal((await get('/api/diine/wallets/0x12')).status, 404);
  assert.equal((await get('/api/diine/opportunities/zzzz')).status, 404);
  const r = await fetch(`${base}/diine`);
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<title>DIINE/, '/diine serves the DIINE site');
  assert.match(html, /"banthomUrl":"\/"/);
  const bb = await (await fetch(`${base}/`)).text();
  assert.match(bb, /<title>Banthom<\/title>/, '/ still serves Banthom');
  const h = await (await fetch(`${base}/`, { headers: { 'x-forwarded-host': 'diine.example.test' } })).text();
  assert.match(h, /<title>DIINE/, 'a DIINE_HOSTS domain serves DIINE at /');
  assert.match(h, /"banthomUrl":"https:\/\/banthom.example.test\/"/);
  const hb = await (await fetch(`${base}/banthom`, { headers: { 'x-forwarded-host': 'diine.example.test' } })).text();
  assert.match(hb, /<title>Banthom<\/title>/);
});

test('the optional AI explanation is POST-only and cites sources', async () => {
  assert.equal((await get('/api/diine/explain/polymarket/501')).status, 405);
  const { status, body } = await get('/api/diine/explain/polymarket/501', { method: 'POST' });
  assert.equal(status, 200);
  assert.match(body.text, /\[1\]/);
  assert.equal(body.model, 'mock-model');
});

test('existing Banthom APIs still answer', async () => {
  for (const p of ['/api/status', '/api/overview', '/api/markets?limit=5', '/api/matches', '/api/markets/polymarket/501']) {
    const { status } = await get(p);
    assert.equal(status, 200, p);
  }
});
