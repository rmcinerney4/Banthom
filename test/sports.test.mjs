// Unit tests for DIINE's sports engine: contract interpretation, deterministic consistency checks, the
// per-sport game model, Elo, sportsbook de-vigging, game status, the sanity checker and the permanent
// regression cases (the Baltimore error first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { interpretKalshi, interpretFutures, canonicalTeams, gameCodeOf, leagueOf } from '../server/sports/contracts.mjs';
import { checkProbabilities, checkAgainstMarket, priceViolations, dominatedBy } from '../server/sports/consistency.mjs';
import { fitGame, pricerFromWinProb } from '../server/sports/model.mjs';
import { gamePhase } from '../server/sports/live.mjs';
import { evaluate } from '../server/sports/sanity.mjs';
import { gamesFromEvents, walkForward } from '../server/sports/elo.mjs';
import { americanToProb, devigMultiplicative, devigPower, devigShin, createSportsbook } from '../server/sports/sportsbook.mjs';
import { createSportsStore } from '../server/sports/store.mjs';
import { SEED_CASES, runCase, BALTIMORE_MARKETS } from '../server/sports/regressions.mjs';
import { buildLadder, monotoneArbs } from '../server/research/ladder.mjs';
import { openLearningDb } from '../server/learning/db.mjs';

const T = ['BAL', 'CIN'];
const EV = (type) => `KXNFL${type}-26DEC31BALCIN`;
const OT = 'All scoring in overtime periods counts toward the final margin.';
const mk = (type, sfx, k, bid, ask, extra = {}) => ({ ticker: `${EV(type)}-${sfx}`, event: EV(type), label: sfx, bid, ask, strikeType: k == null ? null : 'greater', floorStrike: k ?? null, rulesPrimary: `If the condition holds, the market resolves to Yes. ${OT}`, ...extra });
const C = (m) => interpretKalshi(m, { teams: T });
const it = (m) => ({ c: C(m), bid: m.bid, ask: m.ask, mid: (m.bid + m.ask) / 2, spread: m.ask - m.bid, observedAt: Date.now(), raw: m });

test('interpretation: each spread is its own team’s margin, strict and inclusive lines, totals, ties, periods', () => {
  assert.deepEqual(C(mk('SPREAD', 'BAL3', 2.5)).set, [3, Infinity]);
  assert.deepEqual(C(mk('SPREAD', 'CIN3', 2.5)).set, [-Infinity, -3], 'Cincinnati by 3+ is margin(BAL − CIN) ≤ −3');
  assert.deepEqual(C(mk('SPREAD', 'BAL3', 3, 1, 2, { strikeType: 'greater_or_equal' })).set, [3, Infinity]);
  assert.deepEqual(C(mk('SPREAD', 'CIN8', 7.5, 1, 2, { strikeType: 'less', floorStrike: null, capStrike: 7.5 })).set, [-7, Infinity], '“Cincinnati wins by under 7.5” is Baltimore +7.5');
  assert.deepEqual(C(mk('GAME', 'BAL', null)).set, [1, Infinity]);
  assert.deepEqual(C(mk('GAME', 'CIN', null)).set, [-Infinity, -1]);
  const tot = C(mk('TOTAL', '45', 44.5, 1, 2, { rulesPrimary: 'All statistics accumulated during regulation and overtime periods count.' }));
  assert.equal(tot.variable, 'total:game:included'); assert.deepEqual(tot.set, [45, Infinity]);
  assert.equal(C(mk('1HSPREAD', 'BAL3', 2.5, 1, 2, { rulesPrimary: 'First half only.' })).variable, 'margin:1H:excluded');
  assert.equal(C(mk('SPREAD', 'BAL3', 2.5, 1, 2, { rulesPrimary: 'Regulation time only; overtime does not count.' })).overtime, 'excluded');
  const draw = interpretKalshi({ ticker: 'KXEPLGAME-26DEC31ARSCHE-TIE', event: 'KXEPLGAME-26DEC31ARSCHE', label: 'Tie', rulesPrimary: 'Result after 90 minutes plus stoppage time.' }, { teams: ['ARS', 'CHE'] });
  assert.equal(draw.variable, 'margin:game:excluded'); assert.deepEqual(draw.set, [0, 0]);
  const unknown = interpretKalshi({ ticker: 'KXEPLGAME-26DEC31ARSCHE-ARS', event: 'KXEPLGAME-26DEC31ARSCHE', label: 'Arsenal', rulesPrimary: 'If Arsenal wins, Yes.' }, { teams: ['ARS', 'CHE'] });
  assert.equal(unknown.overtime, 'unknown'); assert.ok(unknown.reasons.some((r) => /Overtime basis unknown/.test(r)));
  assert.equal(C(mk('SPREAD', 'NYJ3', 2.5)).ok, false, 'a team not in the game is refused');
  assert.equal(interpretKalshi({ ticker: 'KXNFLFOO-26DEC31BALCIN-X', event: 'KXNFLFOO-26DEC31BALCIN' }, { teams: T }).ok, false);
  assert.deepEqual(gameCodeOf('KXNFLSPREAD-26DEC31BALCIN'), { code: '26DEC31BALCIN', date: '2026-12-31', teamsCode: 'BALCIN', gameNo: '' });
  assert.equal(leagueOf('KXNCAAFSPREAD').league, 'NCAAF');
});

test('consistency: the brief’s six relations, enforced in code', () => {
  const win = C(mk('GAME', 'BAL', null)); const by3 = C(mk('SPREAD', 'BAL3', 2.5)); const by10 = C(mk('SPREAD', 'BAL10', 9.5));
  const cover = C(mk('SPREAD', 'CIN8', 7.5, 1, 2, { strikeType: 'less', floorStrike: null, capStrike: 7.5 }));
  const o45 = C(mk('TOTAL', '45', 44.5)); const o55 = C(mk('TOTAL', '55', 54.5));
  const p20 = interpretKalshi({ ticker: 'KXNBAPTS-26DEC31LALBOS-LJ20', event: 'KXNBAPTS-26DEC31LALBOS', label: 'LeBron James', strikeType: 'greater', floorStrike: 19.5, rulesPrimary: 'Points. Overtime counts.' }, { teams: ['BOS', 'LAL'] });
  const p30 = interpretKalshi({ ticker: 'KXNBAPTS-26DEC31LALBOS-LJ30', event: 'KXNBAPTS-26DEC31LALBOS', label: 'LeBron James', strikeType: 'greater', floorStrike: 29.5, rulesPrimary: 'Points. Overtime counts.' }, { teams: ['BOS', 'LAL'] });
  const sb = interpretFutures({ ticker: 'KXSB-27', title: 'Super Bowl champion 2027' }, { ticker: 'KXSB-27-BAL', label: 'Baltimore' });
  const afc = interpretFutures({ ticker: 'KXNFLAFC-27', series: 'KXNFLAFC', title: 'AFC Championship winner' }, { ticker: 'KXNFLAFC-27-BAL', label: 'Baltimore Ravens' });
  const pairs = [
    ['win by 3+ ≤ win', by3, win], ['win by 10+ ≤ win by 3+', by10, by3], ['player 30+ ≤ player 20+', p30, p20], ['over 55 ≤ over 45', o55, o45], ['win outright ≤ cover +7.5', win, cover],
  ];
  for (const [name, small, big] of pairs) {
    assert.equal(checkProbabilities([{ c: small, p: 0.6 }, { c: big, p: 0.4 }]).ok, false, `${name}: violation caught`);
    assert.equal(checkProbabilities([{ c: small, p: 0.3 }, { c: big, p: 0.4 }]).ok, true, `${name}: consistent passes`);
  }
  const fut = canonicalTeams([{ c: sb, mid: 30 }, { c: afc, mid: 20 }]);
  assert.equal(checkProbabilities(fut.map((x) => ({ c: x.c, p: x.mid / 100 }))).ok, false, 'championship ≤ reaching the final');
  assert.equal(checkProbabilities(fut.map((x) => ({ c: x.c, p: x.c.stage === 3 ? 0.1 : 0.2 }))).ok, true);
  // Disjoint: Baltimore wins and Cincinnati wins by 3+ can't both happen.
  assert.equal(checkProbabilities([{ c: win, p: 0.4 }, { c: C(mk('SPREAD', 'CIN3', 2.5)), p: 0.7 }]).ok, false);
  // Unknown overtime basis relates to nothing.
  const u = { ...by3, overtime: 'unknown' };
  assert.equal(checkProbabilities([{ c: u, p: 0.9 }, { c: win, p: 0.1 }]).ok, true);
});

test('consistency against the market, structural price violations and dominated contracts', () => {
  const items = BALTIMORE_MARKETS.map(it);
  const bal3 = items.find((x) => x.c.ticker.endsWith('-BAL3')).c;
  const r = checkAgainstMarket(bal3, 0.43, items);
  assert.equal(r.ok, false); assert.equal(r.upper, 0.17);
  assert.equal(checkAgainstMarket(bal3, 0.13, items).ok, true);
  assert.equal(priceViolations(items).length, 0, 'the Baltimore prices are coherent');
  const bad = items.map((x) => (x.c.ticker.endsWith('-CIN10') ? { ...x, bid: 64, ask: 66, mid: 65 } : x));
  const v = priceViolations(bad, { feeCents: () => 2 });
  assert.ok(v.length && v[0].rule === 'subset' && v[0].netCents > 0);
  assert.deepEqual(v[0].legs.map((l) => l.side), ['yes', 'no']);
  const cin6 = items.find((x) => x.c.ticker.endsWith('-CIN6')).c;
  const cheap = items.map((x) => (x.c.ticker.endsWith('-CIN3') ? { ...x, ask: 55 } : x));
  assert.ok(dominatedBy(cin6, 59, cheap), 'Cincinnati by 3+ pays whenever by 6+ does and costs less');
});

test('game model: one coherent distribution, whatever the prices (fuzzed across sports)', () => {
  let s = 9; const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const leagues = [['NFL', 'KXNFL', 'BALCIN', ['BAL', 'CIN']], ['NBA', 'KXNBA', 'BOSLAL', ['BOS', 'LAL']], ['MLB', 'KXMLB', 'NYYBOS', ['BOS', 'NYY']], ['NHL', 'KXNHL', 'BOSTOR', ['BOS', 'TOR']], ['EPL', 'KXEPL', 'ARSCHE', ['ARS', 'CHE']]];
  for (const [league, pre, code, teams] of leagues) {
    for (let g = 0; g < 25; g++) {
      const ev = (t) => `${pre}${t}-26DEC31${code}`;
      const rules = 'Overtime and extra innings count. Regulation and overtime periods count.';
      const ms = [
        { ticker: `${ev('GAME')}-${teams[0]}`, event: ev('GAME'), label: teams[0], rulesPrimary: rules },
        ...[1.5, 3.5, 6.5].flatMap((k) => teams.map((tm) => ({ ticker: `${ev('SPREAD')}-${tm}${Math.ceil(k)}`, event: ev('SPREAD'), label: tm, strikeType: 'greater', floorStrike: k, rulesPrimary: rules }))),
        ...[2.5, 5.5, 40.5, 210.5].map((k) => ({ ticker: `${ev('TOTAL')}-${Math.ceil(k)}`, event: ev('TOTAL'), label: 'total', strikeType: 'greater', floorStrike: k, rulesPrimary: rules })),
      ];
      const items = ms.map((m) => { const mid = 3 + Math.round(rnd() * 94); return { c: interpretKalshi(m, { teams }), mid, bid: mid - 1, ask: mid + 1, spread: 2 }; });
      const fit = fitGame(league, items);
      assert.ok(fit.ok, `${league}: ${fit.reason}`);
      const own = items.filter((x) => fit.probs.get(x.c.market)).map((x) => ({ c: x.c, p: fit.probs.get(x.c.market).q }));
      const chk = checkProbabilities(own, { tol: 1e-9 });
      assert.ok(chk.ok, `${league} game ${g}: ${chk.violations.map((v) => v.text).join(' ')}`);
    }
  }
  // Elo's win probability turned into spreads keeps the order too.
  const pr = pricerFromWinProb('NFL', 0.3);
  const q = (k) => pr.q({ ok: true, period: 'game', variable: 'margin:game:included', set: [k, Infinity] });
  assert.ok(Math.abs(q(1) - 0.3) < 0.002 && q(3) < q(1) && q(10) < q(3));
});

test('game status: only games that have not started are evaluated', () => {
  const now = Date.parse('2026-12-31T18:00:00Z');
  assert.equal(gamePhase({ date: '2027-01-01', sport: 'football', now }).phase, 'pregame');
  assert.equal(gamePhase({ date: '2026-12-31', sport: 'football', now }).phase, 'unknown');
  assert.equal(gamePhase({ date: '2026-12-30', sport: 'football', now }).phase, 'over');
  assert.equal(gamePhase({ date: '2026-12-31', sport: 'football', start: now + 3600e3, now }).phase, 'pregame');
  assert.equal(gamePhase({ date: '2026-12-31', sport: 'football', start: now + 5 * 60e3, now }).phase, 'live');
  assert.equal(gamePhase({ date: '2026-12-31', sport: 'football', start: now - 3600e3, now }).phase, 'live');
});

const validated = { label: 'Test model', status: 'validated', league: 'NFL', kind: 'margin', graded: 400, games: 200, record: { diff: -0.01, lo: -0.015, hi: -0.004, at: Date.now() } };
function sanityInput(over = {}) {
  const now = Date.now();
  const items = BALTIMORE_MARKETS.map(it);
  const t = items.find((x) => x.c.ticker.endsWith('-CIN10'));
  const fit = fitGame('NFL', items);
  const own = items.map((x) => ({ c: x.c, p: fit.probs.get(x.c.market).q }));
  return { c: t.c, p: 0.45, side: 'yes', model: validated, quote: { bid: t.bid, ask: t.ask, mid: t.mid, observedAt: now }, items, own: own.map((x) => (x.c.market === t.c.market ? { ...x, p: 0.45 } : x)), fit, phase: gamePhase({ date: '2099-01-01', sport: 'football', now }), book: { p: 0.46, books: 4, at: now - 5 * 60e3, note: 'test' }, booksStatus: { enabled: true }, now, ...over };
}
test('sanity checker: publishes only when all ten questions are answered', () => {
  const ok = evaluate(sanityInput());
  assert.equal(ok.status, 'pass', JSON.stringify(ok.questions.filter((q) => q.verdict === 'fail')));
  assert.equal(ok.questions.length, 10); assert.equal(ok.verification.length, 8);
  const live = evaluate(sanityInput({ phase: { phase: 'live', basis: 'started', note: 'no feed' } }));
  assert.equal(live.ok, false); assert.ok(live.failed.includes('status') && live.failed.includes('state'));
  const nobook = evaluate(sanityInput({ book: null, booksStatus: { enabled: false } }));
  assert.equal(nobook.status, 'abstain'); assert.ok(nobook.failed.includes('sportsbook'));
  const testing = evaluate(sanityInput({ model: { ...validated, status: 'testing', statusLabel: 'Testing' } }));
  assert.ok(testing.failed.includes('why') && !testing.ok);
  const stale = evaluate(sanityInput({ quote: { ...sanityInput().quote, observedAt: Date.now() - 40 * 60e3 } }));
  assert.ok(stale.failed.includes('error'));
  const unread = sanityInput(); unread.c = { ...unread.c, rulesRead: false };
  assert.ok(evaluate(unread).failed.includes('contract'));
  // Disagreement tiers: 6 points needs a strong record, 12 needs the books on the same side.
  const far = evaluate(sanityInput({ p: 0.55, own: sanityInput().own.map((x) => (x.c.ticker.endsWith('-CIN10') ? { ...x, p: 0.55 } : x)), book: { p: 0.44, books: 4, at: Date.now(), note: '' } }));
  assert.equal(far.ok, false);
});

test('regression cases: the Baltimore error cannot recur, and the generic ladder refuses mixed underlyings', () => {
  for (const cs of SEED_CASES) { const r = runCase(cs); assert.equal(r.pass, true, `${cs.id}: ${r.text}`); }
  // A 43% estimate for "Baltimore by 3+" beside 17% for "Baltimore wins" is blocked.
  const items = BALTIMORE_MARKETS.map(it);
  const v = checkProbabilities([{ c: items[2].c, p: 0.43 }, { c: items[0].c, p: 0.17 }]);
  assert.equal(v.ok, false);
  // The same 43% against the market's 17% moneyline triggers an investigation before publication.
  const s = evaluate(sanityInput({ c: items[2].c, p: 0.43, quote: { bid: 11, ask: 13, mid: 12, observedAt: Date.now() }, own: [{ c: items[2].c, p: 0.43 }] }));
  assert.equal(s.status, 'investigate'); assert.ok(s.investigation && /17%/.test(s.investigation.question));
  // Mixed tickers outside sports are refused by the generic ladder too.
  const mix = [['FOO-1-A5', 5, 60, 62], ['FOO-1-A6', 6, 50, 52], ['FOO-1-B7', 7, 70, 72], ['FOO-1-B8', 8, 20, 22]].map(([t, k, b, a]) => ({ ticker: t, event: 'FOO-1', strikeType: 'greater', floorStrike: k, bid: b, ask: a, status: 'active' }));
  const l = buildLadder(mix);
  assert.equal(l.ok, false); assert.ok(l.mixed);
  assert.equal(monotoneArbs(l).length, 0);
  const one = mix.map((m, i) => ({ ...m, ticker: `FOO-1-T${i + 5}` }));
  assert.equal(buildLadder(one).ok, true, 'one underlying still builds');
  // A case of the owner's: the captured inputs must keep failing the checks.
  const r = runCase({ data: { type: 'suppress', input: { markets: BALTIMORE_MARKETS.map((m) => ({ raw: m, bid: m.bid, ask: m.ask, mid: (m.bid + m.ask) / 2 })), teams: T, target: `${EV('SPREAD')}-BAL3`, p: 0.43, side: 'yes', model: validated, quote: { bid: 11, ask: 13, mid: 12, observedAt: Date.now() }, own: [], phase: { phase: 'pregame', basis: 'x' }, book: null, capturedAt: Date.now() } } });
  assert.equal(r.pass, true, r.text);
});

test('Elo: walk-forward from settled results, home team from the title', () => {
  const ev = (code, away, home, homeWon, a = away, h = home) => ({ ticker: `KXNFLGAME-${code}${away}${home}`, title: `${a} at ${h}`, markets: [{ ticker: `KXNFLGAME-${code}${away}${home}-${away}`, label: a, result: homeWon ? 'no' : 'yes' }, { ticker: `KXNFLGAME-${code}${away}${home}-${home}`, label: h, result: homeWon ? 'yes' : 'no' }] });
  const evs = [];
  for (let i = 0; i < 40; i++) evs.push(ev(`25OCT${String(1 + (i % 28)).padStart(2, '0')}`, i % 2 ? 'BAL' : 'CIN', i % 2 ? 'CIN' : 'BAL', i % 2 === 0 ? false : true));
  const games = gamesFromEvents(evs);
  assert.equal(games.length, 40);
  assert.equal(games[0].home, 'BAL');
  const w = walkForward(games, 'NFL');
  assert.ok(w.history.n > 0);
  const p = w.predict('BAL', 'CIN', 'CIN');
  assert.ok(p != null && p < 0.5, `CIN won every game: ${p}`);
  assert.equal(gamesFromEvents([{ ticker: 'KXNFLGAME-25OCT01BALCIN', markets: [{ ticker: 'KXNFLGAME-25OCT01BALCIN-BAL', result: 'yes' }, { ticker: 'KXNFLGAME-25OCT01BALCIN-CIN', result: 'yes' }] }]).length, 0, 'impossible results are skipped');
});

test('sportsbook: odds to probabilities, margin removal, exact-contract matching, budget', async () => {
  assert.ok(Math.abs(americanToProb(-110) - 0.5238) < 1e-3); assert.ok(Math.abs(americanToProb(380) - 0.2083) < 1e-3);
  const ps = [americanToProb(380), americanToProb(-500)];
  for (const f of [devigMultiplicative, devigPower, devigShin]) { const q = f(ps); assert.ok(Math.abs(q[0] + q[1] - 1) < 1e-6, f.name); assert.ok(q[0] < ps[0]); }
  assert.ok(devigPower(ps)[0] < devigMultiplicative(ps)[0], 'power takes more off the long shot');
  const sb = createSportsbook({ fetchImpl: async () => { throw new Error('no network in tests'); } });
  assert.equal(sb.enabled(), !!process.env.ODDS_API_KEY);
  const game = { commence_time: '2027-01-01T18:00:00Z', home_team: 'Cincinnati Bengals', away_team: 'Baltimore Ravens', bookmakers: [
    { key: 'a', markets: [{ key: 'h2h', outcomes: [{ name: 'Baltimore Ravens', price: 380 }, { name: 'Cincinnati Bengals', price: -500 }] }, { key: 'spreads', outcomes: [{ name: 'Baltimore Ravens', price: -110, point: 9.5 }, { name: 'Cincinnati Bengals', price: -110, point: -9.5 }, { name: 'Baltimore Ravens', price: -110, point: 3 }, { name: 'Cincinnati Bengals', price: -110, point: -3 }] }] },
  ] };
  const cons = sb.consensus(game, { teamOf: (n) => (/Baltimore/.test(n) ? 'BAL' : /Cincinnati/.test(n) ? 'CIN' : null) });
  assert.ok(cons.winner.get('BAL').p < 0.21);
  assert.equal(cons.spreads.filter((x) => x.line === 3 || x.line === -3).length, 0, 'whole-number lines can push and are skipped');
  const cin10 = C(mk('SPREAD', 'CIN10', 9.5));
  assert.ok(Math.abs(sb.forContract(cons, cin10, T).p - 0.5) < 1e-6, 'Cincinnati −9.5 is the same set as “Cincinnati wins by over 9.5”');
  assert.equal(sb.forContract(cons, C(mk('SPREAD', 'CIN6', 5.5)), T), null);
  assert.ok(sb.matchGame([game], { names: ['Baltimore', 'Cincinnati'], date: '2027-01-01' }));
  assert.equal(sb.matchGame([game], { names: ['Baltimore', 'Cincinnati'], date: '2027-01-02' }), null);
});

test('shadow predictions: one per model, market and day; frozen in the Lab database', async () => {
  const mem = createSportsStore();
  const p = { model: 'elo', league: 'NFL', kind: 'winner', market: 'kalshi:X-BAL', game: 'NFL:X', series: 'KXNFLGAME', at: 1, day: '2026-12-31', gameDate: '2027-01-01', q: 0.3, pm: 0.17, bid: 16, ask: 18 };
  mem.predict(p); mem.predict({ ...p, q: 0.9 });
  assert.equal(mem.counts()[0].n, 1);
  assert.equal(mem.grade('kalshi:X-BAL', 1), 1);
  assert.equal(mem.graded()[0].q, 0.3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sports-db-'));
  const db = await openLearningDb(path.join(dir, 'lab.sqlite'), { log: () => {} });
  if (!db.ok) return; // node:sqlite unavailable on this Node
  const st = createSportsStore(); st.attach(db);
  st.predict(p);
  assert.throws(() => db.exec("UPDATE sports_predictions SET q = 0.9"), /cannot be changed/);
  assert.throws(() => db.exec('DELETE FROM sports_predictions'), /kept/);
  assert.equal(st.grade('kalshi:X-BAL', 0), 1);
  assert.throws(() => db.exec('UPDATE sports_predictions SET y = 1'), /cannot be changed/);
  const c = st.addCase({ kind: 'regression', source: 'test', title: 'case', data: { type: 'manual' } });
  assert.throws(() => db.exec(`UPDATE sports_cases SET title = 'x' WHERE id = '${c.id}'`), /append-only/);
  const integ = db.integrity();
  assert.ok(integ.ok && integ.appendOnlyTriggers === integ.expectedTriggers);
  db.close();
});
