// DIINE sports engine 1.0: the only part of DIINE allowed to reason about sports markets.
//
// Every research cycle:
//   1. Games are assembled from the venue snapshot: Kalshi's winner, spread and total events for one game
//      share the code after the series (KXNFLGAME-26DEC31BALCIN, KXNFLSPREAD-26DEC31BALCIN, …).
//   2. Each contract is interpreted (contracts.mjs) from its ticker, strike and rules into a set on one
//      outcome variable. Unreadable contracts are left out and DIINE abstains on them.
//   3. The game's prices are checked against each other (consistency.mjs) and fitted with one coherent
//      outcome distribution (model.mjs). Prices that break a relation by more than fees are structural
//      opportunities, confirmed on live order books before they are shown.
//   4. The game's status decides what may be evaluated (live.mjs): pregame only. DIINE has no live-score
//      feed, so live games are suspended.
//   5. Shadow models make pregame predictions, frozen when made and graded when the market settles:
//      the coherent consensus, Elo from settled Kalshi results, and sportsbook consensus when the owner
//      configures an odds feed. A model may move a published probability only once it is validated for
//      that league and market type.
//   6. Any estimate that differs from the market is run through the sanity checker (sanity.mjs), with
//      the Sports Intelligence Verification rows it produces.
//   7. Regression cases (regressions.mjs and confirmed failures) are re-run against the current code.
import { LEAGUES, leagueOf, seriesOf, gameCodeOf, splitTeams, interpretKalshi, interpretFutures, canonicalTeams } from './contracts.mjs';
import { checkProbabilities, priceViolations } from './consistency.mjs';
import { fitGame, pricerFromWinProb, SPORT_PARAMS } from './model.mjs';
import { gamePhase, canEvaluate } from './live.mjs';
import { evaluate, SANITY } from './sanity.mjs';
import { gamesFromEvents, walkForward, ELO } from './elo.mjs';
import { createSportsbook, SPORT_KEYS } from './sportsbook.mjs';
import { createSportsStore } from './store.mjs';
import { SEED_CASES, runCase, captureInput } from './regressions.mjs';
import { groupBootstrap, round } from '../research/math.mjs';
import { feeCents } from '../diine/calibrate.mjs';
import { levelsToBuy, feeFor, basketDepth } from '../diine/opportunity.mjs';

export const SPORTS_VERSION = '1.0.0';
const env = process.env;
const H = 3600e3;
const int = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const etDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));

export const MODELS = {
  consensus: { label: 'Coherent venue consensus', method: 'One outcome distribution per game (discretized normal margin and total for football and basketball, Poisson scores for baseball, hockey and soccer) fitted to all of the game’s prices on the venue. Tests whether contracts priced away from the rest of their game are mispriced.' },
  elo: { label: 'Elo ratings', method: 'Walk-forward Elo from settled Kalshi game results (home-field bonus, K-factor per sport, no margin of victory, injuries or lineups). Spreads from the win probability through the sport’s margin distribution.' },
  sportsbook: { label: 'Sportsbook consensus', method: 'Median across books of de-vigged (power method) prices from The Odds API, for the same team, line, period and overtime basis. Only with ODDS_API_KEY.' },
};
export const KIND_LABEL = { winner: 'Winner', margin: 'Spread', total: 'Total', teamtotal: 'Team total', period: 'Half and quarter', player: 'Player props', futures: 'Season and futures' };
export const STATUS = { validated: 'Validated', testing: 'Testing', 'insufficient-data': 'Insufficient data', suspended: 'Suspended', 'under-development': 'Under development' };
const VAL = { minGraded: 200, minGames: 100, testing: 50, lookbackDays: 400 };
const DEV_KINDS = new Set(['teamtotal', 'period', 'player', 'futures']);
const kindOf = (c) => (c.period && c.period !== 'game' ? 'period' : c.kind);
const modelsFor = (league, kind) => {
  const sport = LEAGUES[league] && LEAGUES[league].sport;
  if (DEV_KINDS.has(kind) || ['tennis', 'mma'].includes(sport) || !SPORT_PARAMS[league]) return [];
  const out = ['consensus'];
  if (ELO[league] && (kind === 'winner' || (kind === 'margin' && SPORT_PARAMS[league].margin === 'normal'))) out.push('elo');
  if (SPORT_KEYS[league]) out.push('sportsbook');
  return out;
};

export function createSports({ kalshi, hub, log = console.log, fetchImpl, enabled = env.DIINE_SPORTS !== 'false' }) {
  const CONFIG = {
    enabled, eventsPerCycle: int(env.DIINE_SPORTS_EVENTS, 10, 0, 60), maxGames: int(env.DIINE_SPORTS_GAMES, 40, 1, 200),
    confirmPerCycle: int(env.DIINE_SPORTS_CONFIRM, 2, 0, 10), eloEveryH: 12, gradeEveryH: 6,
    replayPerCycle: int(env.DIINE_SPORTS_REPLAY, 1, 0, 10), replayDays: int(env.DIINE_SPORTS_REPLAY_DAYS, 90, 7, 400),
  };
  const store = createSportsStore();
  const books = createSportsbook({ log, fetchImpl });
  const st = {
    cycle: 0, lastRunAt: null, lastRunMs: null, errors: [],
    interp: new Map(), // event ticker -> { at, tickers, markets (raw details), title }
    games: new Map(), // game key -> analysis
    elo: new Map(), // league -> { at, model, games, series, error }
    gradedAt: new Map(), // series -> last grading fetch
    validation: new Map(), validationAt: 0,
    arbs: [], confirmed: new Map(), blocks: [], regressions: [], regressionsAt: 0, lastStatus: new Map(), autoCaseKeys: new Set(),
    replay: { queue: [], done: null, listedAt: new Map(), games: 0, predictions: 0, errors: 0 },
  };
  const err = (where, e) => { st.errors.push({ at: Date.now(), where, message: String((e && e.message) || e).slice(0, 200) }); if (st.errors.length > 40) st.errors.splice(0, st.errors.length - 40); };
  const isSportsMarket = (m) => !!(m && ((m.category && /^sports$/i.test(m.category)) || (m.venue === 'kalshi' && leagueOf(seriesOf(m.event)))));

  // ---------------------------------------------------------------- Games
  function discover(now) {
    const snap = hub.snapshotOf('kalshi');
    if (!snap || !snap.events) return [];
    const games = new Map();
    for (const [ev, e] of snap.events) {
      const lg = leagueOf(e.series || seriesOf(ev));
      const gc = gameCodeOf(ev);
      if (!lg || !gc || !lg.typeCode) continue;
      const key = `${lg.league}:${gc.code}`;
      if (!games.has(key)) games.set(key, { key, league: lg.league, sport: lg.sport, date: gc.date, teamsCode: gc.teamsCode, events: [], vol24: 0, title: null });
      const g = games.get(key);
      const tickers = snap.byEvent.get(ev) || [];
      let vol = 0; for (const t of tickers) { const m = snap.markets.get(t); if (m && m.vol24) vol += m.vol24; }
      g.events.push({ ticker: ev, series: e.series, typeCode: lg.typeCode, title: e.title, tickers, vol24: vol });
      g.vol24 += vol;
      if (/^(GAME|MATCH)$/.test(lg.typeCode) || !g.title) g.title = e.title;
    }
    for (const g of games.values()) g.phase = gamePhase({ date: g.date, sport: g.sport, now });
    return [...games.values()].filter((g) => g.phase.phase !== 'over').sort((a, b) => (b.phase.phase === 'pregame') - (a.phase.phase === 'pregame') || b.vol24 - a.vol24).slice(0, CONFIG.maxGames);
  }
  async function interpretEvents(games, now) {
    let budget = CONFIG.eventsPerCycle;
    const need = [];
    for (const g of games) for (const e of g.events) {
      const c = st.interp.get(e.ticker);
      const missing = !c || e.tickers.some((t) => !c.tickers.has(t));
      if (missing || now - c.at > 6 * H) need.push({ e, prio: (missing ? 2 : 0) + (g.phase.phase === 'pregame' ? 1 : 0), vol: g.vol24 });
    }
    need.sort((a, b) => b.prio - a.prio || b.vol - a.vol);
    for (const { e } of need) {
      if (budget-- <= 0) break;
      try {
        const ms = await kalshi.eventMarketsDetail(e.ticker);
        st.interp.set(e.ticker, { at: now, tickers: new Set(ms.map((m) => m.ticker)), markets: ms.map(rawOf), title: e.title });
      } catch (x) { err(`sports event ${e.ticker}`, x); }
    }
    const keep = new Set(games.flatMap((g) => g.events.map((e) => e.ticker)));
    for (const k of st.interp.keys()) if (!keep.has(k)) st.interp.delete(k);
  }
  const rawOf = (m) => ({ ticker: m.ticker, event: m.event, label: m.label, noLabel: m.noLabel, status: m.status, strikeType: m.strikeType, floorStrike: m.floorStrike, capStrike: m.capStrike, rulesPrimary: String(m.rulesPrimary || '').slice(0, 1200), rulesSecondary: String(m.rulesSecondary || '').slice(0, 600), closes: m.closes, canCloseEarly: m.canCloseEarly });
  function teamsOf(g) {
    const sfx = (t) => String(t).split('-').pop();
    const win = g.events.find((e) => /^(GAME|MATCH)$/.test(e.typeCode));
    if (win) { const codes = [...new Set(win.tickers.map(sfx).filter((x) => !/^(TIE|DRAW)$/.test(x)))]; if (codes.length === 2) return codes.sort(); }
    const alpha = new Set();
    for (const e of g.events) if (/SPREAD$/.test(e.typeCode)) for (const t of e.tickers) { const a = (/^([A-Z]+)/.exec(sfx(t)) || [null, ''])[1]; if (a) alpha.add(a); }
    if (alpha.size === 2) { const s = splitTeams(g.teamsCode, [...alpha]); if (s && alpha.has(s[0]) && alpha.has(s[1])) return [...s].sort(); }
    return null;
  }
  function namesOf(g, teams) {
    // Display names from the winner markets' labels ("Baltimore"), for matching sportsbook feeds.
    const out = new Map();
    const win = g.events.find((e) => /^(GAME|MATCH)$/.test(e.typeCode));
    const c = win && st.interp.get(win.ticker);
    if (c) for (const m of c.markets) { const code = String(m.ticker).split('-').pop(); if (teams && teams.includes(code)) out.set(code, m.label); }
    return out;
  }

  // ---------------------------------------------------------------- Analysis of one game
  async function analyze(g, now) {
    const snap = hub.snapshotOf('kalshi');
    const teams = teamsOf(g);
    const items = [];
    for (const e of g.events) {
      const c = st.interp.get(e.ticker);
      if (!c) continue;
      for (const raw of c.markets) {
        const q = snap.markets.get(raw.ticker);
        if (!q) continue;
        const ci = interpretKalshi(raw, { teams, title: g.title });
        items.push({ c: ci, raw, bid: q.bid, ask: q.ask, mid: q.mid ?? (q.bid != null && q.ask != null ? (q.bid + q.ask) / 2 : null), spread: q.bid != null && q.ask != null ? q.ask - q.bid : null, bidSize: q.bidSize, askSize: q.askSize, vol24: q.vol24, observedAt: q.observedAt });
      }
    }
    const read = items.filter((x) => x.c.ok);
    const marketCheck = checkProbabilities(read.filter((x) => x.mid != null).map((x) => ({ c: x.c, p: x.mid / 100 })), { tol: 0.02 });
    const fit = read.length ? fitGame(g.league, read) : { ok: false, reason: 'No contract could be read.' };
    // Sportsbook consensus for this game, when the feed is on.
    let cons = null; let bookGame = null;
    if (books.enabled() && teams && SPORT_KEYS[g.league]) {
      try {
        const names = namesOf(g, teams);
        const odds = await books.leagueOdds(g.league, now);
        bookGame = books.matchGame(odds, { names: teams.map((t) => names.get(t)).filter(Boolean), date: g.date });
        if (bookGame) {
          const teamOf = (full) => { const hits = teams.filter((t) => names.get(t) && String(full).toLowerCase().includes(String(names.get(t)).toLowerCase())); return hits.length === 1 ? hits[0] : null; };
          cons = books.consensus(bookGame, { teamOf });
        }
      } catch (x) { err(`sportsbook ${g.key}`, x); }
    }
    const phase = gamePhase({ date: g.date, sport: g.sport, start: cons ? cons.start : null, now });
    // Models.
    const probs = { consensus: new Map(), elo: new Map(), sportsbook: new Map() };
    if (fit.ok) for (const x of read) { const f = fit.probs.get(x.c.market); if (f) probs.consensus.set(x.c.market, f.q); }
    const eloL = st.elo.get(g.league);
    let eloInfo = null;
    if (eloL && eloL.model && teams) {
      const home = homeCode(g.title, namesOf(g, teams));
      const pA = eloL.model.predict(teams[0], teams[1], home);
      if (pA != null) {
        eloInfo = { pA: round(pA, 4), home, teams };
        const pr = pricerFromWinProb(g.league, pA);
        for (const x of read) {
          if (x.c.period !== 'game' || !x.c.variable.startsWith('margin:')) continue;
          if (x.c.kind === 'winner' && SPORT_PARAMS[g.league] && SPORT_PARAMS[g.league].margin !== 'normal') { probs.elo.set(x.c.market, round(x.c.team === teams[0] ? pA : 1 - pA, 4)); continue; }
          const q = pr ? pr.q(x.c) : null;
          if (q != null) probs.elo.set(x.c.market, q);
        }
      }
    }
    const bookOf = new Map();
    if (cons) for (const x of read) { const b = books.forContract(cons, x.c, teams); if (b) { bookOf.set(x.c.market, b); probs.sportsbook.set(x.c.market, b.p); books.noteOpening(x.c.market, b.p, now); } }
    // Structural inconsistencies in the venue's own prices (pregame only).
    const arbs = canEvaluate(phase) ? priceViolations(read.filter((x) => x.c.rulesRead && !(x.c.reasons || []).some((r) => /unknown|could not/i.test(r))), { feeCents: (cents) => Math.ceil(feeCents('kalshi', cents, null, { multiplier: 1 }) - 1e-9) }).filter((a) => a.netCents > 0).map((a) => ({ ...a, game: g.key, title: g.title, league: g.league })) : [];
    // Shadow predictions (pregame only, once per contract, model and Eastern day).
    if (canEvaluate(phase)) logPredictions(g, read, probs, now);
    // Candidates: every model probability that disagrees with the market by 3 points or more, checked.
    const cands = [];
    for (const [model, map] of Object.entries(probs)) {
      const own = read.filter((x) => map.has(x.c.market)).map((x) => ({ c: x.c, p: map.get(x.c.market) }));
      const ownCheck = checkProbabilities(own);
      if (!ownCheck.ok) block(g, model, ownCheck, own, now, read);
      for (const x of read) {
        const p = map.get(x.c.market);
        if (p == null || x.bid == null || x.ask == null) continue;
        const eY = p * 100 - x.ask; const eN = (1 - p) * 100 - (100 - x.bid);
        const side = eY >= eN ? 'yes' : 'no'; const edge = Math.max(eY, eN);
        if (edge < 3) continue;
        const kind = kindOf(x.c);
        const mv = modelView(model, g.league, kind);
        const input = { c: x.c, p, side, model: mv, quote: { bid: x.bid, ask: x.ask, mid: x.mid, observedAt: x.observedAt }, items: read, own, fit, phase, book: bookOf.get(x.c.market) || null, booksStatus: books.status(), now };
        const r = evaluate(input);
        cands.push({ id: `${model}|${x.c.market}`, model, modelLabel: MODELS[model].label, market: x.c.market, ticker: x.c.ticker, text: x.c.text, league: g.league, kind, side, p: round(p, 4), mid: x.mid, bid: x.bid, ask: x.ask, edgeCents: round(edge, 2), sanity: r, input });
      }
    }
    cands.sort((a, b) => b.edgeCents - a.edgeCents);
    return {
      key: g.key, league: g.league, leagueLabel: LEAGUES[g.league].label, sport: g.sport, date: g.date, title: g.title, teams, teamsCode: g.teamsCode, phase,
      events: g.events.map((e) => ({ ticker: e.ticker, type: e.typeCode, markets: e.tickers.length, interpreted: st.interp.has(e.ticker) })),
      contracts: items.map((x) => ({ market: x.c.market, ticker: x.c.ticker, ok: x.c.ok, text: x.c.text || x.raw.label, kind: x.c.kind, variable: x.c.variable || null, set: x.c.set ? x.c.set.map((v) => (Number.isFinite(v) ? v : null)) : null, period: x.c.period, overtime: x.c.overtime, reasons: x.c.reasons, bid: x.bid, ask: x.ask, mid: x.mid, observedAt: x.observedAt, models: Object.fromEntries(Object.entries(probs).filter(([, m]) => m.has(x.c.market)).map(([k, m]) => [k, m.get(x.c.market)])), book: bookOf.get(x.c.market) || null })),
      read: read.length, unread: items.length - read.length,
      marketConsistency: { ok: marketCheck.ok, violations: marketCheck.violations.slice(0, 10) },
      fit: fit.ok ? { method: fit.method, margin: fit.margin, total: fit.total } : { error: fit.reason },
      elo: eloInfo, sportsbook: cons ? { books: cons.books, bookNames: cons.bookNames, start: cons.start, at: cons.at, matched: bookGame ? `${bookGame.away_team} at ${bookGame.home_team}` : null } : null,
      arbs, candidates: cands.slice(0, 8), analyzedAt: now,
      _items: read, _probs: probs,
    };
  }
  function homeCode(title, names) {
    const m = / at /i.exec(String(title || ''));
    if (!m) return null;
    const home = String(title).slice(m.index + 4).toLowerCase();
    for (const [code, name] of names) if (name && home.includes(String(name).toLowerCase())) return code;
    return null;
  }
  function logPredictions(g, read, probs, now) {
    const day = etDay(now);
    const pick = (list, n) => list.sort((a, b) => Math.abs(a.mid - 50) - Math.abs(b.mid - 50)).slice(0, n);
    const eligible = read.filter((x) => x.c.period === 'game' && x.mid != null && x.mid >= 3 && x.mid <= 97 && x.c.overtime !== 'unknown');
    const winners = eligible.filter((x) => x.c.kind === 'winner' && x.c.team === (teamsOf(g) || [])[0]);
    const chosen = [...winners.slice(0, 1), ...pick(eligible.filter((x) => x.c.kind === 'margin'), 6), ...pick(eligible.filter((x) => x.c.kind === 'total'), 4)];
    for (const [model, map] of Object.entries(probs)) {
      for (const x of chosen) {
        const q = map.get(x.c.market);
        if (q == null) continue;
        store.predict({ model, league: g.league, kind: kindOf(x.c), market: x.c.market, game: g.key, series: seriesOf(x.c.event), at: now, day, gameDate: g.date, q, pm: round(x.mid / 100, 4), bid: x.bid, ask: x.ask });
      }
    }
  }
  function block(g, model, check, own, now, read) {
    const key = `${g.key}|${model}|${etDay(now)}`;
    const entry = { at: now, game: g.key, title: g.title, model, violations: check.violations.slice(0, 5) };
    st.blocks.unshift(entry); if (st.blocks.length > 60) st.blocks.length = 60;
    log(`[sports] blocked ${model} on ${g.key}: ${check.violations[0].text}`);
    if (st.autoCaseKeys.has(key)) return;
    st.autoCaseKeys.add(key);
    const probabilities = Object.fromEntries(own.map((x) => [x.c.ticker, x.p]));
    const markets = read.map((x) => x.raw).filter(Boolean);
    try { store.addCase({ kind: 'regression', source: 'automatic', category: 'math', league: g.league, marketKind: 'margin', game: g.key, market: check.violations[0].a, title: `${MODELS[model].label} produced inconsistent probabilities on ${g.title || g.key}`, data: { type: 'consistency', teams: teamsOf(g), markets: markets.map((m) => ({ ...m, bid: null, ask: null })), probabilities, expect: 'violation' }, at: now }); } catch (x) { err('auto case', x); }
  }

  // ---------------------------------------------------------------- Shadow records and validation
  function validate(now) {
    if (now - st.validationAt < 20 * 60e3 && st.validation.size) return;
    st.validationAt = now;
    const rows = store.graded(now - VAL.lookbackDays * 864e5);
    const by = new Map();
    for (const r of rows) { const k = `${r.model}|${r.league}|${r.kind}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    const counts = new Map(store.counts().map((c) => [`${c.model}|${c.league}|${c.kind}`, c]));
    const out = new Map();
    for (const k of new Set([...by.keys(), ...counts.keys()])) {
      const rs = by.get(k) || [];
      const games = new Set(rs.map((r) => r.game)).size;
      const d = (r) => (r.q - r.y) ** 2 - (r.pm - r.y) ** 2;
      const mean = rs.length ? rs.reduce((a, r) => a + d(r), 0) / rs.length : null;
      const ci = groupBootstrap(rs.map((r) => ({ ...r, event: r.game })), d, { B: 300 });
      const bets = rs.map((r) => { const eY = r.q * 100 - r.ask; const eN = (1 - r.q) * 100 - (100 - r.bid); if (r.ask == null || r.bid == null || Math.max(eY, eN) < 3) return null; const yes = eY >= eN; const price = yes ? r.ask : 100 - r.bid; const fee = Math.ceil(feeCents('kalshi', price, null) - 1e-9); const win = yes ? r.y === 1 : r.y === 0; return { game: r.game, ret: ((win ? 100 : 0) - price - fee) / (price + fee) }; }).filter(Boolean);
      const betMean = bets.length ? bets.reduce((a, b) => a + b.ret, 0) / bets.length : null;
      const betCi = groupBootstrap(bets.map((b) => ({ ...b, event: b.game })), (b) => b.ret, { B: 300 });
      const c = counts.get(k) || { n: rs.length, graded: rs.length, games };
      const fw = rs.filter((r) => r.source !== 'replay');
      const fwMean = fw.length ? fw.reduce((a, r) => a + d(r), 0) / fw.length : null;
      const fwCi = groupBootstrap(fw.map((r) => ({ ...r, event: r.game })), d, { B: 300 });
      out.set(k, { predictions: c.n, graded: rs.length, replay: rs.length - fw.length, games, brierDiff: mean == null ? null : round(mean, 5), lo: round(ci.lo, 5), hi: round(ci.hi, 5), forward: { graded: fw.length, games: new Set(fw.map((r) => r.game)).size, brierDiff: fwMean == null ? null : round(fwMean, 5), lo: round(fwCi.lo, 5), hi: round(fwCi.hi, 5) }, shadow: { bets: bets.length, meanReturn: betMean == null ? null : round(betMean, 4), lo: round(betCi.lo, 4), hi: round(betCi.hi, 4), totalUnits: round(bets.reduce((a, b) => a + b.ret, 0), 3) }, at: now });
    }
    st.validation = out;
  }
  function suspendedFor(league, kind) {
    const failing = st.regressions.filter((r) => r.pass === false && r.league === league && (!r.marketKind || r.marketKind === kind));
    if (failing.length) return { reason: `${failing.length} regression case${failing.length === 1 ? '' : 's'} failing`, cases: failing.map((r) => r.id) };
    const manual = store.cases('regression', 400).filter((c) => c.data && c.data.type === 'manual' && c.league === league && (!c.marketKind || c.marketKind === kind) && Date.now() - c.at < 30 * 864e5);
    if (manual.length) return { reason: `${manual.length} confirmed error report${manual.length === 1 ? '' : 's'} in the last 30 days that DIINE could not turn into an automatic test`, cases: manual.map((c) => c.id) };
    return null;
  }
  function modelView(model, league, kind) {
    const v = st.validation.get(`${model}|${league}|${kind}`) || null;
    const applies = modelsFor(league, kind).includes(model);
    let status = !applies ? 'under-development' : !v || v.graded < VAL.testing ? 'insufficient-data' : v.graded >= VAL.minGraded && v.games >= VAL.minGames && v.hi != null && v.hi < 0 ? 'validated' : 'testing';
    let susp = suspendedFor(league, kind);
    // A model whose forward record (predictions made live, not replayed) is reliably worse than the market
    // is suspended whatever its overall record.
    if (!susp && v && v.forward && v.forward.games >= 30 && v.forward.lo != null && v.forward.lo > 0) susp = { reason: 'Its forward record is worse than the market’s price (90% interval above zero).', cases: [] };
    if (susp && status !== 'under-development') status = 'suspended';
    return { model, label: MODELS[model].label, league, kind, status, statusLabel: STATUS[status], graded: v ? v.graded : 0, replay: v ? v.replay : 0, forward: v ? v.forward : null, games: v ? v.games : 0, predictions: v ? v.predictions : 0, record: v && v.brierDiff != null ? { diff: v.brierDiff, lo: v.lo, hi: v.hi, at: v.at } : null, shadow: v ? v.shadow : null, suspension: susp };
  }
  function statusTable() {
    const rows = [];
    for (const [league, L] of Object.entries(LEAGUES)) {
      for (const kind of Object.keys(KIND_LABEL)) {
        const ms = modelsFor(league, kind).map((m) => modelView(m, league, kind));
        const order = ['suspended', 'validated', 'testing', 'insufficient-data', 'under-development'];
        const status = !ms.length ? 'under-development' : ms.some((m) => m.status === 'suspended') ? 'suspended' : order.find((s) => ms.some((m) => m.status === s)) || 'under-development';
        rows.push({ league, leagueLabel: L.label, sport: L.sport, kind, kindLabel: KIND_LABEL[kind], status, statusLabel: STATUS[status], models: ms, reason: !ms.length ? (DEV_KINDS.has(kind) ? `${KIND_LABEL[kind]} are not modeled yet.` : `No ${L.sport} model yet.`) : null });
      }
    }
    return rows;
  }

  // ---------------------------------------------------------------- Season-long contracts
  // Championship ≤ reaching the final ≤ making the playoffs, for the same team and season, on the venue's
  // prices. Shown only: these contracts are never recommended.
  function futuresCheck(now) {
    const snap = hub.snapshotOf('kalshi');
    if (!snap || !snap.events) return { checked: 0, violations: [] };
    let items = [];
    for (const [ev, e] of snap.events) {
      if (gameCodeOf(ev)) continue;
      const lg = leagueOf(e.series || seriesOf(ev));
      if (!lg && !/^sports$/i.test(e.category || '')) continue;
      for (const t of snap.byEvent.get(ev) || []) {
        const m = snap.markets.get(t);
        if (!m || m.mid == null) continue;
        const c = interpretFutures(e, m);
        if (c.ok) items.push({ c, bid: m.bid, ask: m.ask, mid: m.mid, eventTitle: e.title });
      }
    }
    items = canonicalTeams(items);
    const chk = checkProbabilities(items.map((x) => ({ c: x.c, p: x.mid / 100 })), { tol: 0.02 });
    return { at: now, checked: items.length, teams: new Set(items.map((x) => x.c.variable)).size, violations: chk.violations.slice(0, 20) };
  }

  // ---------------------------------------------------------------- Background: Elo and grading
  async function eloPass(now, leagues) {
    const due = leagues.filter((l) => ELO[l] && (!st.elo.has(l) || now - st.elo.get(l).at > CONFIG.eloEveryH * H));
    const l = due[0];
    if (!l || !kalshi.seriesEvents) return;
    const series = `KX${l}GAME`;
    try {
      const evs = await kalshi.seriesEvents(series, { status: 'settled', minCloseMs: now - VAL.lookbackDays * 864e5, maxPages: 5 });
      const games = gamesFromEvents(evs);
      const model = walkForward(games, l);
      st.elo.set(l, { at: now, series, games: games.length, model, history: model.history });
      // The same fetch grades winner predictions and feeds the historical replay.
      gradeFrom(evs, now);
      queueReplay(l, evs, now);
      log(`[sports] Elo ${l}: ${games.length} settled games; walk-forward ${model.history.n} predictions, Brier ${model.history.brier ?? '—'} (coin flip 0.25), accuracy ${model.history.accuracy ?? '—'}`);
    } catch (x) { err(`elo ${l}`, x); st.elo.set(l, { at: now, series, games: 0, model: null, error: x.message }); }
  }
  function gradeFrom(evs, now) {
    let n = 0;
    for (const e of evs) for (const m of e.markets || []) if (m.result === 'yes' || m.result === 'no') n += store.grade(`kalshi:${m.ticker}`, m.result === 'yes' ? 1 : 0, now);
    if (n) st.validationAt = 0;
    return n;
  }
  async function gradePass(now) {
    if (!kalshi.seriesEvents) return;
    const pend = store.pending(etDay(now)).filter((p) => p.series && now - (st.gradedAt.get(p.series) || 0) > CONFIG.gradeEveryH * H);
    const p = pend[0];
    if (!p) return;
    st.gradedAt.set(p.series, now);
    try {
      const evs = await kalshi.seriesEvents(p.series, { status: 'settled', minCloseMs: Date.parse(p.since) - 2 * 864e5, maxPages: 3 });
      const n = gradeFrom(evs, now);
      if (n) log(`[sports] graded ${n} shadow predictions in ${p.series}`);
    } catch (x) { err(`grade ${p.series}`, x); }
  }

  // ---------------------------------------------------------------- Historical replay
  // Settled games of the last few months, re-run as of 6 pm Eastern the day before each game (before any
  // start, whatever the sport): the venue's hourly quotes at that time, the coherent fit of those quotes,
  // and the Elo probability from earlier games only. Each prediction is stored with its outcome as
  // source "replay", apart from forward predictions. No outcome or later price enters a prediction.
  const compactRaw = (m) => ({ ticker: m.ticker, event: m.event, label: m.label, strikeType: m.strikeType, floorStrike: m.floorStrike, capStrike: m.capStrike, rulesPrimary: String(m.rulesPrimary || '').slice(0, 400), result: m.result, closes: m.closes, vol: m.vol });
  function queueReplay(league, evs, now) {
    if (!CONFIG.replayPerCycle) return;
    const cut = etDay(now - CONFIG.replayDays * 864e5); const today = etDay(now);
    const done = st.replay.done || (st.replay.done = store.replayedGames());
    const q = new Map(st.replay.queue.map((g) => [g.key, g]));
    for (const e of evs) {
      const gc = gameCodeOf(e.ticker); const lg = leagueOf(seriesOf(e.ticker));
      if (!gc || !lg || gc.date < cut || gc.date >= today) continue;
      const key = `${lg.league}:${gc.code}`;
      if (done.has(key)) continue;
      const ms = (e.markets || []).filter((m) => m.result === 'yes' || m.result === 'no').map(compactRaw);
      if (!ms.length) continue;
      if (!q.has(key)) q.set(key, { key, league: lg.league, sport: lg.sport, date: gc.date, title: null, markets: [] });
      const g = q.get(key);
      if (/^(GAME|MATCH)$/.test(lg.typeCode)) g.title = e.title;
      for (const m of ms) if (!g.markets.some((x) => x.ticker === m.ticker)) g.markets.push(m);
    }
    st.replay.queue = [...q.values()].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 400);
  }
  async function replayListing(now) {
    // The spread and total events of leagues that have an Elo model (one series listing per cycle).
    const leagues = [...st.elo.keys()].filter((l) => st.elo.get(l).model);
    for (const l of leagues) for (const t of ['SPREAD', 'TOTAL']) {
      const series = `KX${l}${t}`;
      if (now - (st.replay.listedAt.get(series) || 0) < CONFIG.eloEveryH * H) continue;
      st.replay.listedAt.set(series, now);
      try { const evs = await kalshi.seriesEvents(series, { status: 'settled', minCloseMs: now - CONFIG.replayDays * 864e5, maxPages: 3 }); queueReplay(l, evs, now); } catch (x) { err(`replay list ${series}`, x); }
      return;
    }
  }
  async function replayPass(now) {
    if (!CONFIG.replayPerCycle || !kalshi.candlesBetween) return;
    await replayListing(now);
    let n = 0;
    while (st.replay.queue.length && n < CONFIG.replayPerCycle) {
      const g = st.replay.queue.shift();
      (st.replay.done || (st.replay.done = new Set())).add(g.key);
      n++;
      try { await replayGame(g, now); } catch (x) { st.replay.errors++; err(`replay ${g.key}`, x); }
    }
  }
  async function replayGame(g, now) {
    const prev = new Date(Date.parse(`${g.date}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
    const T = Date.parse(`${prev}T23:00:00Z`);
    const sfx = (t) => String(t).split('-').pop();
    const win = g.markets.filter((m) => /GAME-|MATCH-/.test(m.ticker));
    const codes = [...new Set(win.map((m) => sfx(m.ticker)).filter((x) => !/^(TIE|DRAW)$/.test(x)))];
    const teams = codes.length === 2 ? codes.sort() : null;
    if (!teams) return;
    const ms = [...win, ...g.markets.filter((m) => !win.includes(m)).sort((a, b) => (b.vol || 0) - (a.vol || 0))].slice(0, 12);
    const items = [];
    for (const m of ms) {
      const pts = await kalshi.candlesBetween(m.ticker, { event: m.event, fromMs: T - 6 * H, toMs: T, interval: 60 }).catch(() => []);
      let pt = null; for (const x of pts) { if (x.t > T) break; if (x.bid != null && x.ask != null) pt = x; }
      if (!pt || pt.ask <= pt.bid || pt.ask - pt.bid > 10) continue;
      const c = interpretKalshi(m, { teams, title: g.title });
      if (c.ok) items.push({ c, raw: m, bid: pt.bid, ask: pt.ask, mid: (pt.bid + pt.ask) / 2, spread: pt.ask - pt.bid, y: m.result === 'yes' ? 1 : 0 });
    }
    if (!items.length) return;
    const fit = fitGame(g.league, items);
    const probs = { consensus: new Map(), elo: new Map() };
    if (fit.ok) for (const x of items) { const f = fit.probs.get(x.c.market); if (f) probs.consensus.set(x.c.market, f.q); }
    const eg = st.elo.get(g.league) && st.elo.get(g.league).model && st.elo.get(g.league).model.byGame.get(g.key);
    if (eg) {
      const pA = eg.p; const pr = pricerFromWinProb(g.league, pA);
      for (const x of items) {
        if (x.c.period !== 'game' || !x.c.variable.startsWith('margin:')) continue;
        if (x.c.kind === 'winner' && SPORT_PARAMS[g.league] && SPORT_PARAMS[g.league].margin !== 'normal') { probs.elo.set(x.c.market, round(x.c.team === teams[0] ? pA : 1 - pA, 4)); continue; }
        const q = pr ? pr.q(x.c) : null; if (q != null) probs.elo.set(x.c.market, q);
      }
    }
    const pick = (list, k) => list.sort((a, b) => Math.abs(a.mid - 50) - Math.abs(b.mid - 50)).slice(0, k);
    const eligible = items.filter((x) => x.c.period === 'game' && x.mid >= 3 && x.mid <= 97 && x.c.overtime !== 'unknown');
    const chosen = [...eligible.filter((x) => x.c.kind === 'winner' && x.c.team === teams[0]).slice(0, 1), ...pick(eligible.filter((x) => x.c.kind === 'margin'), 6), ...pick(eligible.filter((x) => x.c.kind === 'total'), 4)];
    let k = 0;
    for (const [model, map] of Object.entries(probs)) for (const x of chosen) {
      const q = map.get(x.c.market); if (q == null) continue;
      store.predict({ model, league: g.league, kind: kindOf(x.c), market: x.c.market, game: g.key, series: seriesOf(x.c.event), at: T, day: 'replay', gameDate: g.date, q, pm: round(x.mid / 100, 4), bid: x.bid, ask: x.ask, y: x.y, gradedAt: now, source: 'replay' });
      k++;
    }
    st.replay.games++; st.replay.predictions += k;
    if (k) st.validationAt = 0;
  }

  // ---------------------------------------------------------------- Structural opportunities on live books
  async function confirmArbs(now) {
    const out = [];
    let budget = CONFIG.confirmPerCycle;
    for (const a of st.arbs.slice(0, 6)) {
      const id = `sa-${a.legs.map((l) => `${l.ticker}:${l.side}`).join('-')}`;
      const prev = st.confirmed.get(id);
      if (prev && now - prev.confirmedAt < 5 * 60e3) { out.push(prev); continue; }
      if (budget-- <= 0) continue;
      try {
        const bs = await Promise.all(a.legs.map((l) => kalshi.orderbook(l.ticker, { research: true, depth: 30 })));
        const f = feeFor('kalshi', {});
        const depth = basketDepth(a.legs.map((l, i) => ({ levels: levelsToBuy(bs[i], l.side), fee: f })), 100);
        const v = { ...a, id, confirmedAt: now, sets: depth.sets || 0, netUsd: depth.netUsd ?? null, costUsd: depth.costUsd ?? null };
        st.confirmed.set(id, v); out.push(v);
      } catch (x) { err(`sports arb ${a.game}`, x); }
    }
    for (const [k, v] of st.confirmed) if (now - v.confirmedAt > 30 * 60e3) st.confirmed.delete(k);
    return out;
  }

  // ---------------------------------------------------------------- Regression cases
  function seedCases() { for (const c of SEED_CASES) { try { store.addCase({ ...c, at: c.at || Date.parse('2026-12-31T18:00:00Z') }); } catch (x) { err('seed case', x); } } }
  function runRegressions(now) {
    const cases = store.cases('regression', 1000);
    const res = cases.map((c) => ({ id: c.id, title: c.title, source: c.source, category: c.category, league: c.league, marketKind: c.marketKind, game: c.game, type: c.data && c.data.type, at: c.at, ...runCase(c, { now }) }));
    for (const r of res) {
      const prev = st.lastStatus.get(r.id);
      if (prev !== undefined && prev !== r.pass) log(`[sports] regression ${r.id} ${r.pass ? 'passes again' : 'FAILS'}: ${r.text}`);
      st.lastStatus.set(r.id, r.pass);
    }
    st.regressions = res; st.regressionsAt = now;
    return res;
  }

  // ---------------------------------------------------------------- The pass (called by the research cycle)
  async function pass(now = Date.now()) {
    if (!CONFIG.enabled || !kalshi) return { estimates: new Map(), games: 0 };
    const t0 = Date.now();
    st.cycle++;
    const est = new Map();
    try {
      if (st.cycle === 1) seedCases();
      const games = discover(now);
      await interpretEvents(games, now);
      await eloPass(now, [...new Set(games.map((g) => g.league))]);
      st.futures = futuresCheck(now);
      const next = new Map();
      const arbs = [];
      for (const g of games) {
        try {
          const a = await analyze(g, now);
          next.set(g.key, a);
          arbs.push(...a.arbs);
          // Only a validated model, with every sanity check passed, may give the research engine an estimate.
          for (const cd of a.candidates) {
            if (cd.input.model.status !== 'validated' || !cd.sanity.ok) continue;
            const x = { engine: 'sports-model', family: 'statistical', label: `${cd.modelLabel} (${a.leagueLabel} ${KIND_LABEL[cd.kind].toLowerCase()})`, q: cd.p, lo: Math.max(0, cd.p - 0.03), hi: Math.min(1, cd.p + 0.03), status: 'validated', publishWeight: 1, weightRange: [1, 1], validation: cd.input.model.record, text: `${cd.modelLabel} puts “${cd.text}” at ${round(cd.p * 100, 1)}% against ${round(cd.mid, 1)}¢; validated on ${cd.input.model.graded} graded predictions.`, sports: true, sanity: cd.sanity };
            if (!est.has(cd.market)) est.set(cd.market, []);
            est.get(cd.market).push(x);
          }
        } catch (x) { err(`sports game ${g.key}`, x); }
        await new Promise((r) => setImmediate(r)); // let requests through between games
      }
      st.games = next;
      st.arbs = arbs.sort((a, b) => b.netCents - a.netCents);
      st.arbitrage = await confirmArbs(now);
      runRegressions(now);
      await gradePass(now);
      await replayPass(now);
      validate(now);
      st.lastRunAt = now; st.lastRunMs = Date.now() - t0; st.lastEstimates = est.size;
      const cands = [...next.values()].flatMap((a) => a.candidates);
      const failing = st.regressions.filter((r) => r.pass === false).length;
      log(`[sports] cycle ${st.cycle}: ${games.length} games (${games.filter((g) => g.phase.phase === 'pregame').length} pregame), ${[...next.values()].reduce((a, g) => a + g.read, 0)} contracts read, ${[...next.values()].reduce((a, g) => a + g.unread, 0)} unread; ${cands.length} model disagreements checked → ${cands.filter((c) => c.sanity.ok).length} passed, ${cands.filter((c) => c.sanity.status === 'investigate').length} held for investigation; ${est.size} estimates to research; structural ${st.arbs.length} (${(st.arbitrage || []).filter((a) => a.sets > 0).length} on books); regressions ${st.regressions.length - failing}/${st.regressions.length} pass; replay ${st.replay.games} games (${st.replay.queue.length} queued); odds feed ${books.enabled() ? 'on' : 'off'}; ${st.lastRunMs} ms`);
    } catch (x) { err('sports pass', x); log(`[sports] pass failed: ${x.stack || x.message}`); }
    return { estimates: est, games: st.games ? st.games.size : 0 };
  }

  // ---------------------------------------------------------------- Gate for research candidates
  function gate(c) {
    if (!isSportsMarket(c.market)) return null;
    const reasons = [];
    if (c.origin !== 'sports-model') reasons.push('Sports markets are evaluated only by the sports engine (contract interpretation, consistency checks and sport models validated against the market).');
    const others = (c.estimates || []).filter((e) => e.engine !== 'sports-model');
    if (others.length) reasons.push(`Estimates from general-purpose engines (${others.map((e) => e.label).join(', ')}) are not used on sports markets.`);
    const sx = (c.estimates || []).find((e) => e.engine === 'sports-model');
    const g = [...(st.games || new Map()).values()].find((a) => a.contracts.some((x) => x.market === c.market.id));
    const cd = g ? g.candidates.find((x) => x.market === c.market.id) : null;
    const san = sx && sx.sanity ? sx.sanity : cd ? cd.sanity : null;
    if (!san) reasons.push('No sports verification for this market in the current cycle.');
    else if (!san.ok) reasons.push(`Sports sanity check: ${san.statusLabel}${san.failed.length ? ` (${san.failed.join(', ')})` : ''}.`);
    return { ok: !reasons.length, reasons, verification: san ? san.verification : null, status: san ? san.status : 'abstain' };
  }

  // ---------------------------------------------------------------- Owner reports (Contextual Error)
  function contextual({ feedbackId, category, text, marketId = null, decision = null }, now = Date.now()) {
    const cat = CONTEXT_CATEGORIES.find((x) => x.key === category) || CONTEXT_CATEGORIES.find((x) => x.key === 'other');
    const g = marketId ? [...(st.games || new Map()).values()].find((a) => a.contracts.some((x) => x.market === marketId)) : null;
    const cd = g ? g.candidates.find((x) => x.market === marketId) : null;
    const c0 = g ? g._items.find((x) => x.c.market === marketId) : null;
    const lg = marketId ? leagueOf(seriesOf(String(marketId).split(':')[1] || '')) : null;
    const league = g ? g.league : lg ? lg.league : null;
    const marketKind = c0 ? kindOf(c0.c) : null;
    const report = store.addCase({ kind: 'contextual-error', source: 'owner', category: cat.key, league, marketKind, game: g ? g.key : null, market: marketId, title: `${cat.label}${g ? `: ${g.title || g.key}` : ''}`, data: { text: text || null, decision }, feedback: feedbackId, at: now });
    let test = null;
    if (cd) test = { type: 'suppress', input: captureInput(cd.input), expect: 'not-pass' };
    const reg = store.addCase({ kind: 'regression', source: 'owner', category: cat.key, league, marketKind, game: g ? g.key : null, market: marketId, title: `Owner report — ${cat.label}${c0 ? `: ${c0.c.text}` : ''}`, data: test || { type: 'manual', text: text || null, reason: !marketId ? 'The report names no market.' : !g ? 'DIINE has no current analysis of this market to capture.' : 'No DIINE estimate on this market to capture.' }, feedback: feedbackId, at: now });
    runRegressions(now);
    const r = st.regressions.find((x) => x.id === reg.id);
    return {
      report: report.id, regression: reg.id, runnable: !!test, category: cat.label,
      text: test ? `Recorded as a permanent regression test: the same inputs must never pass DIINE’s sports checks. ${r && r.pass ? 'It holds under the current code.' : 'It FAILS under the current code, so this league and market type are suspended until it is fixed.'}` : `Recorded for review. ${reg.data.reason} ${league ? `${LEAGUES[league].label}${marketKind ? ` ${KIND_LABEL[marketKind].toLowerCase()}` : ''} recommendations are suspended for 30 days.` : ''}`.trim(),
    };
  }

  const strip = (a) => { const { _items, _probs, ...rest } = a; return { ...rest, candidates: a.candidates.map(({ input, ...c }) => c) }; };
  return {
    CONFIG, pass, gate, isSportsMarket, contextual, store, books, state: st,
    attachDb: (db) => { try { store.attach(db); } catch (x) { err('attach db', x); } },
    status: () => ({ version: SPORTS_VERSION, enabled: CONFIG.enabled, cycle: st.cycle, lastRunAt: st.lastRunAt, lastRunMs: st.lastRunMs, games: st.games ? st.games.size : 0, persistent: store.persistent(), odds: books.status(), errors: st.errors.slice(-5) }),
    overview: () => {
      const games = [...(st.games || new Map()).values()];
      const cands = games.flatMap((a) => a.candidates.map(({ input, ...c }) => ({ ...c, game: a.key, title: a.title })));
      const failing = st.regressions.filter((r) => r.pass === false);
      return {
        version: SPORTS_VERSION, at: st.lastRunAt, cycle: st.cycle, persistent: store.persistent(),
        principle: 'DIINE publishes a sports recommendation only from a model validated against the market in that league and market type, with every critical check passed. Until then it records shadow predictions and publishes none.',
        published: st.lastEstimates || 0,
        status: statusTable(),
        games: games.map((a) => ({ key: a.key, title: a.title, league: a.league, leagueLabel: a.leagueLabel, date: a.date, phase: a.phase.phase, phaseBasis: a.phase.basis, read: a.read, unread: a.unread, consistent: a.marketConsistency.ok, fit: a.fit, sportsbook: !!a.sportsbook, elo: a.elo, candidates: a.candidates.length, arbs: a.arbs.length })),
        candidates: cands.sort((a, b) => b.edgeCents - a.edgeCents).slice(0, 30),
        arbitrage: st.arbitrage || [],
        futures: st.futures || null,
        blocks: st.blocks.slice(0, 20),
        regressions: { total: st.regressions.length, passing: st.regressions.filter((r) => r.pass === true).length, failing: failing.length, review: st.regressions.filter((r) => r.pass == null).length, at: st.regressionsAt, rows: st.regressions.map(({ detail, ...r }) => r) },
        reports: store.cases('contextual-error', 50),
        investigations: cands.filter((c) => c.sanity.investigation).slice(0, 15).map((c) => ({ id: c.id, title: c.title, text: c.text, model: c.modelLabel, investigation: c.sanity.investigation })),
        replay: { queued: st.replay.queue.length, games: st.replay.games, predictions: st.replay.predictions, errors: st.replay.errors, days: CONFIG.replayDays, perCycle: CONFIG.replayPerCycle },
        elo: [...st.elo.entries()].map(([l, e]) => ({ league: l, at: e.at, series: e.series, games: e.games, history: e.history || null, error: e.error || null })),
        sources: sourcesView(),
        categories: CONTEXT_CATEGORIES,
        sanity: SANITY,
        models: MODELS,
      };
    },
    game: (key) => { const a = st.games && st.games.get(key); return a ? strip(a) : null; },
    market: (id) => {
      const a = [...(st.games || new Map()).values()].find((g) => g.contracts.some((x) => x.market === id));
      if (!a) return null;
      const x = a.contracts.find((y) => y.market === id);
      return { game: { key: a.key, title: a.title, league: a.league, leagueLabel: a.leagueLabel, date: a.date, phase: a.phase }, contract: x, candidates: a.candidates.filter((c) => c.market === id).map(({ input, ...c }) => c), predictions: store.forMarket(id) };
    },
    regressionExport: () => ({ exportedAt: Date.now(), cases: store.cases('regression', 2000), results: st.regressions }),
  };
}

export const CONTEXT_CATEGORIES = [
  { key: 'event', label: 'Misunderstood sporting event' }, { key: 'spread', label: 'Incorrect spread interpretation' }, { key: 'math', label: 'Mathematical inconsistency' },
  { key: 'live', label: 'Ignored live game conditions' }, { key: 'availability', label: 'Incorrect player availability' }, { key: 'outdated', label: 'Outdated information' },
  { key: 'matching', label: 'Incorrect market matching' }, { key: 'unsupported', label: 'Unsupported probability estimate' }, { key: 'settlement', label: 'Misunderstood settlement rules' },
  { key: 'other', label: 'Other contextual error' },
];

function sourcesView() {
  return [
    { name: 'Kalshi market data', status: 'on', use: 'Contracts, rules, quotes, order books and settled results (Elo, grading).' },
    { name: 'The Odds API', status: env.ODDS_API_KEY ? 'on' : 'off', use: 'Sportsbook consensus (DraftKings, FanDuel, BetMGM, Caesars and others in the US region). Off without ODDS_API_KEY; the free plan is 500 credits a month.', cost: 'Free plan 500 credits/month; paid plans from $30/month. Needs the owner’s approval.' },
    { name: 'Live scores and game state', status: 'none', use: 'No licensed source is connected, so DIINE suspends recommendations on games in progress.' },
    { name: 'Injury reports and lineups', status: 'none', use: 'No licensed source is connected; only sportsbook lines (when on) reflect them, indirectly.' },
    { name: 'Polymarket sports markets', status: 'excluded', use: 'Not interpreted yet: excluded from sports pairs and arbitrage until their rules are read by the interpretation layer.' },
  ];
}
