// End-to-end check of DIINE's research engine: the real server runs against the stand-in venue APIs with
// the research scenarios (test/fixtures/research-data.mjs) and a seeded state file whose replay rows make
// the ladder and crypto engines pass validation (test/fixtures/research-seed.mjs; tests only).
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
const get = async (p) => { const res = await fetch(base + p); let body = null; try { body = await res.json(); } catch { /* not JSON */ } return { status: res.status, body }; };

before(async () => {
  const [kp, pp, sp] = [await freePort(), await freePort(), await freePort()];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-'));
  writeSeed(path.join(dir, 'diine-research.json'));
  procs.push(spawn(process.execPath, [path.join(ROOT, 'test/fixtures/mock-venues.mjs'), String(kp), String(pp)], { env: { ...process.env, MOCK_RESEARCH: '1' }, stdio: 'ignore' }));
  await sleep(500);
  const B = `http://127.0.0.1:${pp}`;
  const env = {
    ...process.env, PORT: String(sp), REVIEW_KEY: 'test', REVIEWS_FILE: path.join(dir, 'reviews.json'),
    KALSHI_API_BASE: `http://127.0.0.1:${kp}/trade-api/v2`, POLYMARKET_GAMMA_BASE: B, POLYMARKET_CLOB_BASE: B, POLYMARKET_DATA_BASE: B,
    DIINE_FIRST_SCAN_SECONDS: '0', DIINE_KALSHI_SPACING_MS: '50', DIINE_POLYMARKET_SPACING_MS: '20', DIINE_BACKTEST: 'false', DIINE_CALIBRATION_FIRST_MINUTES: '60',
    DIINE_NEWS_BASE: `${B}/gdelt`, DIINE_NEWS_SPACING_MS: '1000', DIINE_POLY_WS: 'false', DIINE_STORE_FILE: path.join(dir, 'diine.sqlite'),
    DIINE_FED_BASE: B, DIINE_BLS_WEB_BASE: B, DIINE_BLS_API_BASE: B, DIINE_COINBASE_BASE: B, DIINE_RESEARCH_DELAY_S: '0', DIINE_RESEARCH_SECONDS: '600', DIINE_RESEARCH_REPLAY: '4', DIINE_RESEARCH_LATENCY: '4',
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  base = `http://127.0.0.1:${sp}`;
  for (let i = 0; i < 240 && !/\[research\] cycle 1:/.test(log); i++) await sleep(500);
  assert.match(log, /\[research\] cycle 1:/, `The research engine never finished a cycle:\n${log}`);
});
after(() => { for (const p of procs) p.kill(); });

test('the planted crypto mispricing is a Top opportunity that passed every gate', async () => {
  const { status, body } = await get('/api/diine/research');
  assert.equal(status, 200);
  assert.equal(body.top.length, 1, JSON.stringify(body.top.map((r) => r.title)));
  const r = body.top[0];
  assert.match(r.title, /Bitcoin/);
  assert.equal(r.action, 'BUY YES');
  assert.equal(r.gatesPassed, r.gatesTotal);
  assert.ok(r.probability.p > r.marketProbability + 0.05, 'DIINE moved the probability, by validated engines only');
  assert.ok(r.ev.perDollar >= 0.08 && r.edge.cents >= 5);
  assert.deepEqual(r.estimates.map((e) => e.engine).sort(), ['crypto-model', 'ladder-curve']);
  assert.ok(r.estimates.every((e) => e.status === 'validated'));
  assert.ok(r.counterargument && r.invalidation.length >= 3 && r.thesis);
  assert.equal(body.noRecommendation, null);
});

test('official facts and single-engine ladder deviations stay Developing, never Top', async () => {
  const { body } = await get('/api/diine/research');
  const dev = body.developing;
  const month = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'long' }).format(Date.now());
  const fed = dev.find((r) => r.title === `Fed decision in ${month}?: 25 bps decrease`);
  assert.ok(fed, JSON.stringify(dev.map((r) => r.title)));
  assert.equal(fed.action, 'BUY YES');
  assert.equal(fed.modelConfidence.level, 'structural');
  assert.ok(fed.failedGates.includes('independent'));
  const cpi = dev.find((r) => /CPI/.test(r.title));
  assert.ok(cpi && cpi.action === 'BUY YES', 'November CPI rose 0.3%, above the 0.2% threshold');
  const inx = dev.filter((r) => /S&P 500/.test(r.title));
  assert.ok(inx.length >= 1 && inx.every((r) => r.failedGates.includes('independent')));
  assert.ok(!body.top.some((r) => /Fed|CPI|S&P/.test(r.title)));
});

test('a recommendation page carries the full research and its ledger record', async () => {
  const { body } = await get('/api/diine/research');
  const id = body.top[0].id;
  const { status, body: rec } = await get(`/api/diine/research/rec/${id}`);
  assert.equal(status, 200);
  assert.equal(rec.current, true);
  const v = rec.view;
  assert.equal(v.gates.length, 11);
  for (const k of ['reacted', 'independence', 'contradiction', 'resolution', 'sensitivity', 'efficiency']) assert.ok(v.challenges.some((c) => c.key === k), k);
  assert.ok(v.challenges.every((c) => ['pass', 'concern', 'fail'].includes(c.verdict)));
  assert.ok(v.sensitivity.cases.length >= 5 && v.sensitivity.worstEV > 0);
  assert.ok(v.sources.some((s) => /coinbase/i.test(s.url)));
  assert.ok(v.resolution && v.resolution.level === 'low', JSON.stringify(v.resolution));
  assert.ok(v.execution.bookAgeS >= 0);
  assert.equal(rec.ledger.id, id);
  assert.equal(rec.ledger.tier, 'top');
  assert.equal(rec.ledger.outcome, null);
  assert.equal((await get('/api/diine/research/rec/rdoesnotexist')).status, 404);
});

test('ladder arbitrage is found and confirmed on the books', async () => {
  const { body } = await get('/api/diine/research/arbitrage');
  const a = body.ladders.find((x) => x.event === 'KXINX-26DEC31');
  assert.ok(a, JSON.stringify(body));
  assert.deepEqual(a.strikes, [7000, 7050]);
  assert.deepEqual(a.legs.map((l) => l.side), ['yes', 'no']);
  assert.ok(a.sets > 0 && a.netUsd > 0);
});

test('news intelligence: the FOMC statement is parsed and linked to the markets it decides', async () => {
  const { body } = await get('/api/diine/research/news');
  const fomc = body.facts.find((f) => f.kind === 'fomc');
  assert.ok(fomc);
  assert.deepEqual([fomc.action, fomc.bps, fomc.lower, fomc.upper], ['cut', 25, 3.5, 3.75]);
  const bls = body.facts.find((f) => f.kind === 'bls');
  assert.equal(bls.values.cpiMoM, 0.3); assert.equal(bls.values.cpiYoY, 2.8);
  const story = body.stories.find((s) => s.fact && s.fact.kind === 'fomc');
  assert.equal(story.tier, 1);
  const links = Object.fromEntries(story.links.map((l) => [l.label, l.implied]));
  assert.equal(links['25 bps decrease'], 'yes');
  assert.equal(links['No change'], 'no');
  assert.ok(story.links.every((l) => l.reaction && l.reaction.known));
  assert.equal(body.sources.sec.enabled, false, 'SEC stays off without a declared contact');
  const recycled = body.stories.find((s) => s.domain === 'bls.gov');
  assert.equal(recycled.freshness, 'recycled');
});

test('latency study measures reactions to past releases', async () => {
  const { body } = await get('/api/diine/research/latency');
  assert.ok(body.episodes.length >= 2);
  const cpi = body.aggregate.find((a) => a.type === 'CPI release');
  assert.ok(cpi && cpi.material >= 2);
  assert.ok(cpi.medianHalfLifeMin >= 4 && cpi.medianHalfLifeMin <= 8, String(cpi.medianHalfLifeMin));
  assert.equal(body.verdict.status, 'insufficient');
});

test('performance, methodology and health report honestly with no resolved record', async () => {
  const { body: perf } = await get('/api/diine/research/performance');
  assert.ok(perf.total >= 5);
  assert.equal(perf.all.resolved, 0);
  assert.match(perf.note, /No recommendation has resolved yet/);
  const eng = Object.fromEntries(perf.engines.map((e) => [e.key, e.status]));
  assert.equal(eng['ladder-curve'], 'validated');
  assert.equal(eng['crypto-model'], 'validated');
  assert.equal(eng['cross-venue'], 'experimental');
  assert.equal(eng['official-facts'], 'structural');
  const { body: m } = await get('/api/diine/research/methodology');
  assert.equal(m.gates.minEdgePP, 5); assert.equal(m.gates.minEV, 0.08);
  const { body: h } = await get('/api/diine/research/health');
  assert.ok(h.replay.ladder > 720 && h.replay.crypto > 720, 'the replay added rows from the settled mock events');
  assert.ok(h.shadow.n > 0, 'forward estimates are logged');
  assert.equal(h.sources.coinbase.errors, 0);
});

test('state is saved to disk and no secret reaches the API', async () => {
  for (let i = 0; i < 20 && !fs.existsSync(path.join(dir, 'diine-research.json.tmp')) && JSON.parse(fs.readFileSync(path.join(dir, 'diine-research.json'), 'utf8')).version === 'seed'; i++) await sleep(250);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'diine-research.json'), 'utf8'));
  assert.equal(saved.version, '1.0.0');
  assert.ok(saved.ledger.length >= 5);
  const all = JSON.stringify([(await get('/api/diine/research')).body, (await get('/api/diine/research/health')).body, (await get('/api/diine/research/news')).body]);
  assert.doesNotMatch(all, /REVIEW_KEY|"test"|api[_-]?key/i);
});
