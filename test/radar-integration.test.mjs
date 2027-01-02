// End-to-end check of the Intelligence Radar: the real server against the stand-in venues and public sources
// with the Radar scenario (test/fixtures/radar-data.mjs).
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
let base; let log = ''; let dir;
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p, headers = {}) => { const res = await fetch(base + p, { headers }); let body = null; try { body = await res.json(); } catch { /* not JSON */ } return { status: res.status, body }; };
const post = async (p, data, headers = {}) => { const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) }); let body = null; try { body = await res.json(); } catch { /* not JSON */ } return { status: res.status, body }; };

before(async () => {
  const [kp, pp, sp] = [await freePort(), await freePort(), await freePort()];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-'));
  procs.push(spawn(process.execPath, [path.join(ROOT, 'test/fixtures/mock-venues.mjs'), String(kp), String(pp)], { env: { ...process.env, MOCK_RADAR: '1' }, stdio: 'ignore' }));
  await sleep(500);
  const B = `http://127.0.0.1:${pp}`;
  const env = {
    ...process.env, PORT: String(sp), REVIEW_KEY: 'test', REVIEWS_FILE: path.join(dir, 'reviews.json'),
    KALSHI_API_BASE: `http://127.0.0.1:${kp}/trade-api/v2`, POLYMARKET_GAMMA_BASE: B, POLYMARKET_CLOB_BASE: B, POLYMARKET_DATA_BASE: B,
    DIINE_FIRST_SCAN_SECONDS: '0', DIINE_KALSHI_SPACING_MS: '50', DIINE_POLYMARKET_SPACING_MS: '20', DIINE_BACKTEST: 'false', DIINE_CALIBRATION_FIRST_MINUTES: '60',
    DIINE_NEWS_BASE: `${B}/gdelt`, DIINE_NEWS_SPACING_MS: '300', DIINE_POLY_WS: 'false', DIINE_STORE_FILE: path.join(dir, 'diine.sqlite'), DIINE_LAB_FILE: path.join(dir, 'lab.sqlite'),
    DIINE_FED_BASE: B, DIINE_BLS_WEB_BASE: B, DIINE_BLS_API_BASE: B, DIINE_COINBASE_BASE: B, DIINE_RESEARCH_DELAY_S: '0', DIINE_RESEARCH_SECONDS: '600', DIINE_SPORTS: 'false',
    DIINE_RADAR_DELAY_S: '1', DIINE_RADAR_CYCLE_S: '6', DIINE_RADAR_CASES: 'iran-2027-01', DIINE_RADAR_SAMPLE_EVERY: '1',
    DIINE_RADAR_STATE_BASE: B, DIINE_RADAR_FR_BASE: B, DIINE_RADAR_WH_BASE: B, DIINE_RADAR_WIKI_BASE: B,
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  base = `http://127.0.0.1:${sp}`;
  for (let i = 0; i < 360 && !/\[radar\] replay 2199:/.test(log); i++) await sleep(500);
  assert.match(log, /\[radar\] cycle 1:/, `The Radar never ran:\n${log}`);
  assert.match(log, /\[radar\] replay 2199:/, `The sample replay never ran:\n${log}`);
});
after(() => { for (const p of procs) p.kill(); });

const iranOf = (o) => o.situations.find((s) => /^Iran: security/.test(s.title));

test('public sources, news and market activity combine into one Elevated situation about Iran', async () => {
  const { status, body } = await get('/api/diine/radar');
  assert.equal(status, 200);
  const s = iranOf(body);
  assert.ok(s, JSON.stringify(body.situations.map((x) => x.title)));
  assert.equal(s.stage, 'elevated');
  for (const g of ['official', 'news', 'trading']) assert.ok(s.groups.includes(g), `${g} in ${s.groups}`);
  assert.equal(s.lean, 1);
  assert.equal(body.counts.qualified, 0, 'nothing qualifies without a validated method');
  assert.ok(!body.situations.some((x) => /^Bahrain/.test(x.title)), 'the Bahrain advisory joined the Iran situation');
  // Twenty outlets, one development.
  const talks = body.developments.find((d) => /talks collapse/.test(d.title));
  assert.equal(talks.repeats, 20);
  assert.equal(body.developments.filter((d) => /talks collapse/.test(d.title)).length, 1);
  assert.ok(body.sources.advisories.ok > 0 && body.sources.inspection.ok > 0 && body.sources.whitehouse.ok > 0, JSON.stringify(body.sources));
  assert.ok(body.notes.some((n) => /not a probability/.test(n)));
  const cfg = await get('/api/config');
  assert.equal(cfg.body.diine.radar, true);
});

test('the situation report answers every item, with a timeline, frozen predictions and signal-only war markets', async () => {
  const s = iranOf((await get('/api/diine/radar')).body);
  const { status, body } = await get(`/api/diine/radar/situation/${s.id}`);
  assert.equal(status, 200);
  const r = body.report;
  for (const k of ['whatsHappening', 'whyInvestigating', 'earliestSignal', 'unusualTrading', 'publicInformation', 'supporting', 'contradicting', 'affectedMarkets', 'marketReacted', 'invalidation', 'reliability']) assert.ok(r[k] != null, k);
  assert.ok(r.unusualTrading.some((x) => x.kind === 'newCohort'), JSON.stringify(r.unusualTrading.map((x) => x.kind)));
  assert.ok(r.unusualTrading.some((x) => x.kind === 'dormant'));
  const w = body.wallets.find((x) => x.market === 'polymarket:2101');
  assert.ok(w && w.stats.fresh.yes >= 20, JSON.stringify(w && w.stats));
  assert.ok(w.fresh.every((f) => /^0x[0-9a-f]{40}$/.test(f.wallet)), 'addresses only');
  assert.ok(!JSON.stringify(body).includes('Hidden-Pseudonym') && !JSON.stringify(body).includes('should-not-be-shown'), 'no profile names');
  assert.ok(r.affectedMarkets.some((m) => m.how === 'indirect' && /crude oil/i.test(m.title)), 'oil as an indirect market');
  const strike = r.opportunities.find((o) => o.market === 'polymarket:2101');
  assert.equal(strike.eligibility.status, 'signal-only');
  assert.equal(strike.qualified, false);
  assert.equal(r.review.length, 9);
  assert.ok(body.timeline.events.length >= 10 && body.timeline.price && body.timeline.price.points.length > 24);
  assert.ok(body.timeline.events.some((e) => e.lane === 'diine') && body.timeline.events.some((e) => e.lane === 'official'));
  const preds = body.predictions;
  assert.ok(preds.some((p) => p.market === 'polymarket:2101' && p.side === 'yes' && p.restricted), JSON.stringify(preds));
  assert.ok(preds.some((p) => p.market === 'polymarket:2102' && p.side === 'no'), 'the ceasefire market: No (hostilities resume)');
  const again = (await get(`/api/diine/radar/situation/${s.id}`)).body.predictions;
  assert.deepEqual(again.map((p) => [p.id, p.price]), preds.map((p) => [p.id, p.price]), 'predictions do not change between cycles');
});

test('feedback needs the owner password and becomes a hypothesis; the replays and the forward test are reported honestly', async () => {
  const s = iranOf((await get('/api/diine/radar')).body);
  assert.equal((await post('/api/diine/radar/feedback', { situation: s.id, tags: ['herding'] })).status, 401);
  const ok = await post('/api/diine/radar/feedback', { situation: s.id, tags: ['herding', 'false-alarm'], text: 'The new accounts followed a public post.' }, { 'x-review-key': 'test' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.hypotheses.length, 2);
  assert.ok(ok.body.hypotheses.every((h) => h.status === 'collecting'));
  const apply = await post(`/api/diine/radar/hypotheses/${ok.body.hypotheses[0].id}/apply`, {}, { 'x-review-key': 'test' });
  assert.equal(apply.status, 409, 'an untested hypothesis cannot be applied');
  const fb = await get('/api/diine/radar/feedback');
  assert.ok(fb.body.rows.length && /shown with the password/.test(fb.body.rows[0].text), 'the owner’s words are private');
  const v = (await get('/api/diine/radar/validation')).body;
  assert.equal(v.metrics.status.status, 'insufficient-data');
  assert.ok(v.metrics.predictions >= 2 && v.metrics.graded === 0);
  const c = v.cases.find((x) => x.id === 'iran-2027-01');
  assert.equal(c.status, 'not-found', 'the mock has no market for this case, and the Radar says so');
  assert.equal(v.sample.repricings, 1);
  assert.equal(v.sample.detected, 1, JSON.stringify(v.sample));
  assert.ok(v.sample.medianLeadHours > 0);
  assert.ok(v.hypotheses.length >= 2);
  const src = (await get('/api/diine/radar/sources')).body;
  assert.ok(src.advisories.some((a) => a.level === 4 && a.departure));
  const integ = (await get('/api/diine/lab/integrity')).body;
  assert.ok(integ.ok && integ.appendOnlyTriggers === integ.expectedTriggers, JSON.stringify(integ));
});
