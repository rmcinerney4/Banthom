// End-to-end check of DIINE Lab: the real server runs against the stand-in venue APIs with the research
// scenarios; the live Bitcoin ladder settles partway through (MOCK_RESOLVE_S), so the whole loop runs:
// decision record → model verdicts → paper orders on fresh books → settlement → postmortems; plus owner
// feedback, the locks on autonomy and promotion, and the integrity of the record.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeSeed } from './fixtures/research-seed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const procs = [];
let base;
let log = '';
let dir;
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (p, { method = 'GET', body, key } = {}) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(key ? { 'x-review-key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, body: json };
};

before(async () => {
  const [kp, pp, sp] = [await freePort(), await freePort(), await freePort()];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-'));
  writeSeed(path.join(dir, 'diine-research.json'));
  // Three recommendations from research engine 1.0's ledger (two resolved), to be imported once.
  const seedFile = path.join(dir, 'diine-research.json');
  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  const t0 = Date.now() - 2 * 86400e3;
  const rec = (i, outcome, ret) => ({ id: `rimp00${i}`, key: `kalshi:OLD${i}|yes`, publishedAt: t0 + i * 3600e3, lastSeenAt: t0 + i * 3600e3, lastEvaluatedAt: t0 + i * 3600e3, evaluations: 3, modelVersion: '1.0.0', tier: 'developing', firstTier: 'developing', conviction: 'WATCH',
    market: { id: `kalshi:OLD${i}`, venue: 'kalshi', ticker: `OLD${i}`, label: `Old ${i}`, eventTitle: 'Old event', event: `OLDE${i}`, category: 'Crypto', closes: t0 + 86400e3, url: null },
    side: 'yes', priceAtPublish: 40, execPriceCents: 42, p: 0.4, pLo: 0.38, pHi: 0.42, experimentalQ: 0.55, ev: 0.2, evLo: -0.05, confidence: 'experimental', evidenceGrade: 'C', executionGrade: 'B', engines: ['crypto-model:experimental'], primaryEngine: 'crypto-model', families: ['fundamental'],
    sources: [], news: [], thesis: 'old', follow: {}, closePrice: outcome ? (outcome === 'yes' ? 99 : 1) : null, outcome, resolvedAt: outcome ? t0 + 86400e3 : null, won: outcome ? outcome === 'yes' : undefined, simReturn: ret });
  seed.ledger = [rec(1, 'yes', (100 - 42) / 42), rec(2, 'no', -1), rec(3, null, null)];
  fs.writeFileSync(seedFile, JSON.stringify(seed));
  procs.push(spawn(process.execPath, [path.join(ROOT, 'test/fixtures/mock-venues.mjs'), String(kp), String(pp)], { env: { ...process.env, MOCK_RESEARCH: '1', MOCK_RESOLVE_S: '45' }, stdio: 'ignore' }));
  await sleep(500);
  const B = `http://127.0.0.1:${pp}`;
  const env = {
    ...process.env, PORT: String(sp), REVIEW_KEY: 'test', REVIEWS_FILE: path.join(dir, 'reviews.json'),
    KALSHI_API_BASE: `http://127.0.0.1:${kp}/trade-api/v2`, POLYMARKET_GAMMA_BASE: B, POLYMARKET_CLOB_BASE: B, POLYMARKET_DATA_BASE: B, KALSHI_REFRESH_SECONDS: '30',
    DIINE_FIRST_SCAN_SECONDS: '0', DIINE_KALSHI_SPACING_MS: '50', DIINE_POLYMARKET_SPACING_MS: '20', DIINE_BACKTEST: 'false', DIINE_CALIBRATION_FIRST_MINUTES: '60',
    DIINE_NEWS_BASE: `${B}/gdelt`, DIINE_NEWS_SPACING_MS: '1000', DIINE_POLY_WS: 'false', DIINE_STORE_FILE: path.join(dir, 'diine.sqlite'),
    DIINE_FED_BASE: B, DIINE_BLS_WEB_BASE: B, DIINE_BLS_API_BASE: B, DIINE_COINBASE_BASE: B, DIINE_RESEARCH_DELAY_S: '0', DIINE_RESEARCH_SECONDS: '60', DIINE_RESEARCH_REPLAY: '2', DIINE_RESEARCH_LATENCY: '2',
    DIINE_PAPER_LATENCY_MS: '200',
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  base = `http://127.0.0.1:${sp}`;
  for (let i = 0; i < 300 && !/\[research\] cycle 1:/.test(log); i++) await sleep(500);
  assert.match(log, /\[research\] cycle 1:/, `The research engine never finished a cycle:\n${log}`);
  // Wait for the learning pass that finds the settled Bitcoin ladder.
  for (let i = 0; i < 360 && !/\[lab\] pass: .* [1-9]\d* decisions? resolved/.test(log); i++) await sleep(500);
});
after(() => { for (const p of procs) p.kill(); });

test('every reviewed candidate is on the record, rejected ones included, with each model’s verdict', async () => {
  const o = await call('/api/diine/lab');
  assert.equal(o.status, 200);
  assert.equal(o.body.ready, true, JSON.stringify(o.body));
  assert.ok(o.body.counts.decisions >= 8);
  assert.ok(o.body.counts.rejectedTracked >= 1);
  assert.equal(o.body.autonomy.level, 2);
  assert.deepEqual(o.body.models.map((m) => m.id).sort(), ['challenger-1.1.0-facts', 'champion-1.0.0', 'experimental-quarter']);
  assert.ok(o.body.db.integrity.ok);
  const list = await call('/api/diine/lab/decisions?tier=top');
  const top = list.body.rows.find((d) => /94,500|Bitcoin/.test(d.title));
  assert.ok(top, JSON.stringify(list.body.rows.map((d) => d.title)));
  const d = await call(`/api/diine/lab/decisions/${top.id}`);
  assert.equal(d.status, 200);
  assert.ok(d.body.events.some((e) => e.kind === 'decision.opened' && e.data.features && e.data.estimates.length >= 2));
  assert.deepEqual([...new Set(d.body.verdicts.map((v) => v.model))].sort(), ['challenger-1.1.0-facts', 'champion-1.0.0', 'experimental-quarter']);
});

test('research engine 1.0’s ledger is imported once, with its times, and its resolved records reviewed', async () => {
  const o = await call('/api/diine/lab');
  assert.equal(o.body.counts.imported, 3);
  const l = await call('/api/diine/lab/decisions?q=Old%20event');
  assert.equal(l.body.total, 3);
  assert.ok(l.body.rows.every((d) => d.imported));
  const resolved = l.body.rows.filter((d) => d.status === 'resolved');
  assert.equal(resolved.length, 2);
  assert.ok(resolved.every((d) => d.quadrant), 'reviewed at import');
  assert.match(log, /imported 3 recommendations/);
});

test('paper orders walk a fresh book after the latency, under the risk limits, and settle at resolution', async () => {
  const p = await call('/api/diine/lab/portfolio?model=champion-1.0.0');
  assert.equal(p.status, 200);
  const buys = p.body.orders.filter((o) => o.action === 'buy' && o.status === 'filled');
  assert.ok(buys.length >= 1, JSON.stringify(p.body.orders));
  for (const o of buys) {
    assert.ok(-o.cash_usd <= o.budget_usd + 0.5, 'never spends more than the sized budget');
    assert.ok(o.budget_usd <= 0.05 * 10000 + 1e-6, 'position limit of 5%');
    assert.ok(o.latency_ms >= 200, 'waited the simulated latency');
    assert.ok(o.avg_cents <= o.limit_cents + 1e-9, 'never above its limit price');
  }
  const settled = p.body.closed.find((x) => /Bitcoin/.test(x.title));
  assert.ok(settled, `the Bitcoin position settled: ${JSON.stringify(p.body.closed)}\n${log.slice(-3000)}`);
  assert.equal(settled.status, 'settled');
  assert.ok(Math.abs(p.body.value - (p.body.cash + p.body.open.reduce((a, x) => a + x.value, 0))) < 0.02, 'equity is cash plus marks');
  assert.equal(p.body.portfolio.startCash, 10000);
  // The facts challenger may hold several positions on one Fed decision; together they stay within the group limit.
  const r = await call('/api/diine/lab/risk?model=challenger-1.1.0-facts');
  for (const g of r.body.groups) assert.ok(g.share <= 0.1 + 1e-6, `${g.key} ${g.share}`);
});

test('resolved decisions get postmortems that judge the decision apart from the outcome', async () => {
  const pm = await call('/api/diine/lab/postmortems');
  assert.ok(pm.body.rows.length >= 1, JSON.stringify(pm.body));
  const rec = pm.body.rows.find((x) => x.kind === 'recommendation');
  assert.ok(rec);
  // The planted Top lost (spot below the strike) but was sound before the outcome: no change proposed.
  assert.equal(rec.quadrant, 'good-bad');
  const one = await call(`/api/diine/lab/postmortems/${rec.id}`);
  for (const k of ['thesis', 'probability', 'skill', 'pricedIn', 'contradictions', 'sources', 'entry', 'sizing', 'signals', 'investigate']) assert.ok(one.body.data.answers[k], k);
  assert.match(one.body.data.answers.investigate, /No change proposed/);
});

test('owner feedback is interpreted, checked and turned into hypotheses; others can’t give or read it', async () => {
  const list = await call('/api/diine/lab/decisions?q=CPI');
  const d = list.body.rows[0];
  assert.ok(d);
  const text = 'You’re overweighting this announcement. The company already indicated this was likely during its previous earnings call. Check historical guidance before treating announcements like this as new information.';
  assert.equal((await call('/api/diine/lab/feedback', { method: 'POST', body: { targetType: 'decision', targetId: d.id, tags: ['priced'], text } })).status, 401);
  assert.equal((await call('/api/diine/lab/feedback', { method: 'POST', key: 'wrong', body: { targetType: 'decision', targetId: d.id, tags: ['priced'] } })).status, 401);
  const r = await call('/api/diine/lab/feedback', { method: 'POST', key: 'test', body: { targetType: 'decision', targetId: d.id, tags: ['priced'], text } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const i = r.body.interpretation;
  assert.ok(i.concerns.includes('priced-in') && i.concerns.includes('historical-check'));
  assert.ok(i.checks.some((c) => c.agrees === false), 'DIINE challenges at least one point with its record');
  assert.ok(i.investigations.length >= 1);
  const inv = await call('/api/diine/lab/investigations');
  assert.ok(inv.body.rows.every((x) => x.status === 'testing'), 'nothing is adopted on the spot');
  const pub = await call('/api/diine/lab/feedback');
  assert.ok(pub.body.rows.length >= 1 && pub.body.rows.every((x) => x.text === null && x.redacted), 'private without the password');
  assert.equal(pub.body.record, null);
  const own = await call('/api/diine/lab/feedback', { key: 'test' });
  assert.ok(own.body.rows.some((x) => x.text === text));
  const hist = await call('/api/diine/lab/history?kinds=feedback.received');
  assert.ok(hist.body.rows.length >= 1 && hist.body.rows.every((x) => !x.summary.includes('earnings')), 'the journal view hides it too');
});

test('autonomy above level 2 and unvalidated promotions are refused; changes are journaled', async () => {
  const up = await call('/api/diine/lab/autonomy', { method: 'POST', key: 'test', body: { level: 3 } });
  assert.equal(up.status, 400);
  assert.match(up.body.error, /locked/);
  assert.equal((await call('/api/diine/lab/autonomy', { method: 'POST', body: { level: 1 } })).status, 401);
  const prom = await call('/api/diine/lab/models/challenger-1.1.0-facts/promote', { method: 'POST', key: 'test', body: {} });
  assert.equal(prom.status, 409);
  const down = await call('/api/diine/lab/autonomy', { method: 'POST', key: 'test', body: { level: 1, reason: 'test' } });
  assert.equal(down.status, 200);
  const a = await call('/api/diine/lab/autonomy');
  assert.equal(a.body.level, 1);
  assert.equal(a.body.readiness.eligible, false);
  assert.ok(a.body.history.length >= 2);
  await call('/api/diine/lab/autonomy', { method: 'POST', key: 'test', body: { level: 2, reason: 'back' } });
  const h = await call('/api/diine/lab/history?kinds=autonomy.set');
  assert.ok(h.body.rows.length >= 3);
});

test('the assistant answers from the record; reviews ran; the record verifies', async () => {
  const q = await call('/api/diine/lab/ask', { method: 'POST', body: { question: 'Which opportunities did you miss?' } });
  assert.equal(q.status, 200);
  assert.equal(q.body.intent, 'missed');
  const w = await call('/api/diine/lab/ask', { method: 'POST', body: { question: 'Which of my assumptions are wrong?' } });
  assert.match(w.body.answer, /owner password/);
  const t = await call('/api/diine/lab/ask', { method: 'POST', body: { question: 'test a rule: skip long shots below 10 cents' } });
  assert.deepEqual(t.body.rule, { template: 'extreme_price', params: { min: 10 } });
  const rep = await call('/api/diine/lab/reports');
  assert.deepEqual([...new Set(rep.body.rows.map((r) => r.kind))].sort(), ['daily', 'monthly', 'weekly']);
  const one = await call(`/api/diine/lab/reports/${rep.body.rows[0].id}`);
  assert.ok(one.body.data.integrity.ok);
  const integ = await call('/api/diine/lab/integrity');
  assert.ok(integ.body.ok && integ.body.appendOnlyTriggers === integ.body.expectedTriggers);
  const pages = await fetch(`${base}/diine`);
  assert.equal(pages.status, 200);
});
