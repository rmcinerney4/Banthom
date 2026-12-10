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
    DIINE_FIRST_SCAN_SECONDS: '0', DIINE_KALSHI_SPACING_MS: '200', DIINE_POLYMARKET_SPACING_MS: '50',
    ANTHROPIC_API_KEY: 'test-key', DIINE_HOSTS: 'diine.example.test', BANTHOM_URL: 'https://banthom.example.test', ANTHROPIC_BASE_URL: `http://127.0.0.1:${pp}`,
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  base = `http://127.0.0.1:${sp}`;
  for (let i = 0; i < 120 && !/\[diine\] cycle 1/.test(log); i++) await sleep(500);
  assert.match(log, /\[diine\] cycle 1/, `DIINE never finished a cycle:\n${log}`);
});
after(() => { for (const p of procs) p.kill(); });

test('status reports monitoring, tracked markets and signals', async () => {
  const { status, body } = await get('/api/diine/status');
  assert.equal(status, 200);
  assert.equal(body.monitoring, 'monitoring');
  assert.equal(body.trackedMarkets.kalshi, 5);
  assert.equal(body.trackedMarkets.polymarket, 8);
  assert.ok(body.activeSignals >= 2);
  assert.equal(body.weights.tradeSize, 0.22);
});

test('the planted anomalies rank first; quiet markets are not flagged', async () => {
  const { body } = await get('/api/diine/signals?minScore=0');
  const by = Object.fromEntries(body.rows.map((r) => [r.id, r]));
  assert.ok(by['polymarket:501'].score >= 60 && by['polymarket:501'].signal, 'fresh-wallet trade before a repricing');
  assert.ok(by['kalshi:KXTXSEN-26-R'].score >= 60 && by['kalshi:KXTXSEN-26-R'].signal, 'volume spike with a block of Yes buying');
  for (const id of ['kalshi:KXFED-26DEC-CUT25', 'polymarket:801', 'polymarket:901']) assert.ok(by[id].score < 40 && !by[id].signal, `${id} should be quiet`);
  assert.deepEqual(by['kalshi:KXTXSEN-26-R'].missing.sort(), ['walletConcentration', 'walletProfile'], 'Kalshi has no wallet data');
  const filtered = await get('/api/diine/signals?venue=kalshi&minScore=40');
  assert.deepEqual(filtered.body.rows.map((r) => r.id), ['kalshi:KXTXSEN-26-R']);
  const searched = await get('/api/diine/signals?q=iphone&minScore=0');
  assert.deepEqual(searched.body.rows.map((r) => r.id), ['polymarket:501']);
});

test('market analysis carries evidence, sources and wallet profiles, never profile names', async () => {
  const { status, body } = await get('/api/diine/markets/polymarket/501');
  assert.equal(status, 200);
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('should-not-be-shown') && !raw.includes('Hidden-Pseudonym'), 'Polymarket names and pseudonyms must never reach the client');
  const w = body.wallets.find((x) => x.address === '0x1111111111111111111111111111111111111111');
  assert.ok(w && w.profile && w.profile.fresh === 1 && w.profile.marketsTraded === 1);
  assert.ok(body.history.markers.some((m) => m.kind === 'trade'));
  assert.ok(body.explanation.points.every((p) => p.cites.every((n) => body.sources.some((s) => s.n === n))), 'every citation points at a listed source');
  assert.ok(body.explanation.limits.some((l) => /not evidence of wrongdoing/.test(l)));
  assert.equal(body.newsSource, null);
});

test('opportunities are classified conservatively', async () => {
  const { body } = await get('/api/diine/opportunities');
  const pair = body.rows.find((o) => o.kind === 'pair');
  const basket = body.rows.find((o) => o.kind === 'basket');
  assert.equal(pair.class, 'potential', 'an unverified pair is never executable');
  assert.ok(pair.netUsd > 0 && pair.capitalUsd > 0 && pair.risks.some((r) => /not been verified/.test(r)));
  assert.equal(basket.class, 'potential', 'an outcome set is never executable');
  assert.ok(!body.rows.some((o) => o.class === 'executable'));
  const one = await get(`/api/diine/opportunities/${pair.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.detail.best.sets, 400);
  assert.equal(one.body.detail.best.feesUsd, 13.71);
});

test('wallet page shows the address, public activity and DIINE markets', async () => {
  const { status, body } = await get('/api/diine/wallets/0x1111111111111111111111111111111111111111');
  assert.equal(status, 200);
  assert.equal(body.marketsTraded, 1);
  assert.ok(body.open.length === 1 && body.diineMarkets.some((m) => m.marketId === 'polymarket:501'));
  assert.ok(!JSON.stringify(body).includes('should-not-be-shown'));
  assert.equal(body.byCondition, undefined);
});

test('validation summary, input checks, and the DIINE site at /diine and on its own host', async () => {
  const v = await get('/api/diine/validation');
  assert.equal(v.status, 200);
  assert.ok(v.body.detections >= 2 && Array.isArray(v.body.bands));
  assert.equal((await get('/api/diine/markets/polymarket/abc')).status, 400);
  assert.equal((await get('/api/diine/markets/nowhere/1')).status, 404);
  assert.equal((await get('/api/diine/wallets/0x12')).status, 404);
  assert.equal((await get('/api/diine/opportunities/zzzz')).status, 404);
  const r = await fetch(`${base}/diine`);
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<title>DIINE/, '/diine serves the DIINE site');
  assert.match(html, /"banthomUrl":"\/"/);
  const b = await (await fetch(`${base}/`)).text();
  assert.match(b, /<title>Banthom<\/title>/, '/ still serves Banthom');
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
