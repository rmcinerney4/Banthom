// End-to-end check of DIINE's sports engine: the real server against the stand-in venues with the sports
// scenarios (test/fixtures/sports-data.mjs) and a stand-in for The Odds API.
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sports-'));
  procs.push(spawn(process.execPath, [path.join(ROOT, 'test/fixtures/mock-venues.mjs'), String(kp), String(pp)], { env: { ...process.env, MOCK_SPORTS: '1' }, stdio: 'ignore' }));
  await sleep(500);
  const B = `http://127.0.0.1:${pp}`;
  const env = {
    ...process.env, PORT: String(sp), REVIEW_KEY: 'test', REVIEWS_FILE: path.join(dir, 'reviews.json'),
    KALSHI_API_BASE: `http://127.0.0.1:${kp}/trade-api/v2`, POLYMARKET_GAMMA_BASE: B, POLYMARKET_CLOB_BASE: B, POLYMARKET_DATA_BASE: B,
    DIINE_FIRST_SCAN_SECONDS: '0', DIINE_KALSHI_SPACING_MS: '50', DIINE_POLYMARKET_SPACING_MS: '20', DIINE_BACKTEST: 'false', DIINE_CALIBRATION_FIRST_MINUTES: '60',
    DIINE_NEWS_BASE: `${B}/gdelt`, DIINE_NEWS_SPACING_MS: '1000', DIINE_POLY_WS: 'false', DIINE_STORE_FILE: path.join(dir, 'diine.sqlite'), DIINE_LAB_FILE: path.join(dir, 'lab.sqlite'),
    DIINE_FED_BASE: B, DIINE_BLS_WEB_BASE: B, DIINE_BLS_API_BASE: B, DIINE_COINBASE_BASE: B, DIINE_RESEARCH_DELAY_S: '0', DIINE_RESEARCH_SECONDS: '600',
    ODDS_API_KEY: 'test-key', ODDS_API_BASE: B,
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  base = `http://127.0.0.1:${sp}`;
  for (let i = 0; i < 240 && !/\[research\] cycle 1:/.test(log); i++) await sleep(500);
  assert.match(log, /\[sports\] cycle 1:/, `The sports engine never ran:\n${log}`);
  assert.match(log, /\[research\] cycle 1:/, `The research engine never finished a cycle:\n${log}`);
});
after(() => { for (const p of procs) p.kill(); });

const gameOf = (o, re) => o.games.find((g) => re.test(g.key));

test('games are assembled from winner, spread and total events and every contract is read', async () => {
  const { status, body } = await get('/api/diine/sports');
  assert.equal(status, 200);
  const bc = gameOf(body, /BALCIN$/);
  assert.ok(bc, JSON.stringify(body.games));
  assert.equal(bc.phase, 'pregame');
  assert.equal(bc.read, 11); assert.equal(bc.unread, 0);
  assert.ok(bc.consistent, 'Baltimore at Cincinnati is priced coherently');
  assert.ok(bc.sportsbook, 'matched to the sportsbook feed');
  const g = (await get(`/api/diine/sports/game/${encodeURIComponent(bc.key)}`)).body;
  const c = (t) => g.contracts.find((x) => x.ticker.endsWith(t));
  assert.deepEqual(c('-BAL3').set, [3, null]);
  assert.deepEqual(c('-CIN10').set, [null, -10]);
  assert.equal(c('-BAL3').variable, 'margin:game:included');
  // One coherent distribution: wins by 3+ never above wins.
  for (const m of ['consensus', 'elo', 'sportsbook']) {
    const w = c('-BAL').models[m]; const s3 = c('-BAL3').models[m]; const s6 = c('-BAL6').models[m];
    if (w == null || s3 == null) continue;
    assert.ok(s3 <= w + 1e-9 && (s6 == null || s6 <= s3 + 1e-9), `${m}: ${s6} ≤ ${s3} ≤ ${w}`);
  }
  assert.ok(c('-BAL').book && c('-BAL').book.books === 3, 'moneyline consensus from three books');
  assert.ok(Math.abs(c('-BAL').book.p - 0.2) < 0.03, `de-vigged Baltimore ${c('-BAL').book.p}`);
  assert.ok(g.elo && g.elo.pA != null, 'Elo built from settled games');
});

test('a game whose start time is unknown is suspended, and live recommendations are never made', async () => {
  const { body } = await get('/api/diine/sports');
  const la = gameOf(body, /LALBOS$/);
  assert.ok(la && la.phase !== 'pregame', JSON.stringify(la));
  for (const cd of body.candidates.filter((x) => x.game === la.key)) {
    assert.equal(cd.sanity.ok, false);
    assert.ok(cd.sanity.failed.includes('status'));
  }
});

test('no sports recommendation is published without a validated model; every disagreement is verified', async () => {
  const { body } = await get('/api/diine/sports');
  assert.equal(body.published, 0);
  assert.ok(body.candidates.length > 0, 'shadow models disagree with some prices');
  for (const cd of body.candidates) {
    assert.equal(cd.sanity.ok, false);
    assert.equal(cd.sanity.verification.length, 8);
    assert.deepEqual(cd.sanity.verification.map((v) => v.key), ['contract', 'status', 'injuries', 'related', 'sportsbook', 'math', 'freshness', 'validation']);
    assert.equal(cd.sanity.questions.length, 10);
  }
  const nfl = body.status.filter((r) => r.league === 'NFL');
  assert.ok(nfl.find((r) => r.kind === 'winner').status === 'insufficient-data');
  assert.equal(nfl.find((r) => r.kind === 'player').status, 'under-development');
  assert.equal(body.status.find((r) => r.league === 'ATP' && r.kind === 'winner').status, 'under-development');
  const r = (await get('/api/diine/research')).body;
  const sportsRec = [...r.top, ...r.developing].filter((x) => /^kalshi:KX(NFL|NBA)/.test(x.market.id));
  assert.equal(sportsRec.length, 0, JSON.stringify(sportsRec.map((x) => x.title)));
});

test('the Baltimore regression cases pass against the running code', async () => {
  const { body } = await get('/api/diine/sports');
  const ids = body.regressions.rows.map((x) => x.id);
  for (const id of ['sx-baltimore-internal', 'sx-baltimore-external', 'sx-baltimore-ladder', 'sx-spread-sides']) assert.ok(ids.includes(id), id);
  assert.equal(body.regressions.failing, 0, JSON.stringify(body.regressions.rows.filter((x) => x.pass === false)));
  const ex = (await get('/api/diine/sports/regressions')).body;
  assert.ok(ex.cases.find((c) => c.id === 'sx-baltimore-external').data.p === 0.43);
});

test('sports spread events are no longer strike ladders; a real structural inconsistency is found and confirmed', async () => {
  const a = (await get('/api/diine/research/arbitrage')).body;
  assert.ok(!(a.ladders || []).some((l) => /KXNFL|KXNBA/.test(JSON.stringify(l.legs))), 'no sports "ladder arbitrage"');
  const pc = a.sports.find((x) => /PITCLE/.test(x.game));
  assert.ok(pc, JSON.stringify(a.sports));
  assert.equal(pc.rule, 'subset');
  assert.deepEqual(pc.legs.map((l) => `${l.ticker.split('-').pop()} ${l.side}`), ['PIT3 yes', 'PIT7 no']);
  assert.ok(pc.sets > 0 && pc.netUsd > 0);
  assert.doesNotMatch(log, /dropped sports rows/); // nothing to drop in a fresh state
  const o = (await get('/api/diine/opportunities')).body;
  assert.ok(!o.rows.some((x) => x.markets.some((m) => /^kalshi:KX(NFL|NBA)/.test(m.id))), 'DIINE’s outcome sets and value picks leave sports alone');
});

test('a Contextual Error report becomes a permanent regression case, private to the owner', async () => {
  const { body } = await get('/api/diine/sports');
  const cd = body.candidates.find((x) => /BALCIN/.test(x.market));
  assert.ok(cd);
  const bad = await post('/api/diine/lab/feedback', { targetType: 'sports', targetId: cd.market, tags: ['contextual'], text: 'Read the wrong team' }, { 'x-review-key': 'test' });
  assert.equal(bad.status, 400);
  const noKey = await post('/api/diine/lab/feedback', { targetType: 'sports', targetId: cd.market, tags: ['contextual'], category: 'spread', text: 'x' });
  assert.equal(noKey.status, 401);
  const r = await post('/api/diine/lab/feedback', { targetType: 'sports', targetId: cd.market, tags: ['contextual'], category: 'spread', text: 'This spread is Cincinnati’s, not Baltimore’s.' }, { 'x-review-key': 'test' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const sx = r.body.interpretation.sports;
  assert.ok(sx && sx.runnable && sx.regression, JSON.stringify(sx));
  assert.match(r.body.interpretation.response, /Incorrect spread interpretation/);
  const after = (await get('/api/diine/sports')).body;
  const row = after.regressions.rows.find((x) => x.id === sx.regression);
  assert.ok(row && row.pass === true && row.type === 'suppress', JSON.stringify(row));
  const rep = after.reports.find((x) => x.id === sx.report);
  assert.ok(rep && /shown with the password/.test(rep.data.text));
  const own = (await get('/api/diine/sports', { 'x-review-key': 'test' })).body.reports.find((x) => x.id === sx.report);
  assert.match(own.data.text, /Cincinnati/);
  const integ = (await get('/api/diine/lab/integrity')).body;
  assert.ok(integ.ok && integ.appendOnlyTriggers === integ.expectedTriggers && integ.expectedTriggers === 28, JSON.stringify(integ));
});

test('shadow predictions are recorded pregame and frozen', async () => {
  const { body } = await get('/api/diine/sports');
  const bc = gameOf(body, /BALCIN$/);
  const g = (await get(`/api/diine/sports/game/${encodeURIComponent(bc.key)}`)).body;
  const win = g.contracts.find((x) => x.ticker.endsWith('-BAL'));
  const m = (await get(`/api/diine/sports/market/${encodeURIComponent(win.market)}`)).body;
  assert.ok(m.predictions.length >= 2, JSON.stringify(m.predictions));
  assert.ok(m.predictions.every((p) => p.y == null && p.q > 0 && p.q < 1));
  assert.ok(new Set(m.predictions.map((p) => p.model)).has('elo'));
  assert.ok(m.predictions.every((p) => p.source === 'forward'));
});

test('settled games are replayed as of the evening before, graded at once and kept apart from forward predictions', async () => {
  const { body } = await get('/api/diine/sports');
  assert.ok(body.replay.games >= 1, JSON.stringify(body.replay));
  const nfl = body.status.find((r) => r.league === 'NFL' && r.kind === 'winner');
  const cons = nfl.models.find((m) => m.model === 'consensus');
  assert.ok(cons.replay >= 1 && cons.graded >= cons.replay, JSON.stringify(cons));
  assert.equal(cons.forward.graded, 0);
  assert.notEqual(nfl.status, 'validated');
});
