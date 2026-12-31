// Sportsbook consensus from The Odds API (the-odds-api.com), when the owner sets ODDS_API_KEY. Off
// without a key. The free plan gives 500 credits a month and one odds call for one league costs a credit
// per market per region (h2h, spreads and totals in the US region: 3 credits), so a daily budget
// (ODDS_API_DAILY_CREDITS, default 15) keeps usage within the free plan unless the owner raises it.
//
// Bookmaker prices carry a margin (the vig). Each book's prices are converted to probabilities and the
// margin removed before books are compared or combined:
//   multiplicative: divide each implied probability by their sum;
//   power:          find k with Σ pᵢᵏ = 1 (takes more margin off long shots);
//   Shin:           the probability model with insider trading (Shin 1993), solved iteratively.
// The consensus is the median across books of the power-method probabilities. DIINE records the first
// consensus it sees for each contract ("opening as observed") to measure line movement; true opening
// lines need a paid historical feed.
import { round, clamp } from '../research/math.mjs';

const env = process.env;
const KEY = env.ODDS_API_KEY || '';
const BASE = (env.ODDS_API_BASE || 'https://api.the-odds-api.com').replace(/\/+$/, '');
const DAILY = Math.max(0, Number(env.ODDS_API_DAILY_CREDITS ?? 15) || 0);
export const SPORT_KEYS = { NFL: 'americanfootball_nfl', NCAAF: 'americanfootball_ncaaf', NBA: 'basketball_nba', WNBA: 'basketball_wnba', NCAAMB: 'basketball_ncaab', MLB: 'baseball_mlb', NHL: 'icehockey_nhl', EPL: 'soccer_epl', LALIGA: 'soccer_spain_la_liga', SERIEA: 'soccer_italy_serie_a', BUNDESLIGA: 'soccer_germany_bundesliga', LIGUE1: 'soccer_france_ligue_one', MLS: 'soccer_usa_mls', UCL: 'soccer_uefa_champs_league' };

export const americanToProb = (a) => (a > 0 ? 100 / (a + 100) : -a / (-a + 100));
export function devigMultiplicative(ps) { const s = ps.reduce((a, b) => a + b, 0); return ps.map((p) => p / s); }
export function devigPower(ps) {
  let lo = 0.5; let hi = 3;
  for (let i = 0; i < 60; i++) { const k = (lo + hi) / 2; const s = ps.reduce((a, p) => a + p ** k, 0); if (s > 1) lo = k; else hi = k; }
  const k = (lo + hi) / 2; return ps.map((p) => p ** k);
}
export function devigShin(ps) {
  const S = ps.reduce((a, b) => a + b, 0); let z = 0;
  for (let i = 0; i < 100; i++) {
    const q = ps.map((p) => (Math.sqrt(z * z + 4 * (1 - z) * (p * p) / S) - z) / (2 * (1 - z)));
    const t = q.reduce((a, b) => a + b, 0);
    if (Math.abs(t - 1) < 1e-10) return q;
    z = clamp(z + (t - 1) * 0.5, 0, 0.5);
  }
  return devigMultiplicative(ps);
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export function createSportsbook({ log = () => {}, fetchImpl = globalThis.fetch } = {}) {
  const cache = new Map(); // league -> { at, games }
  const opening = new Map(); // contract key -> first consensus { p, at }
  const usage = { day: null, credits: 0, lastRemaining: null, errors: 0, lastError: null };
  const enabled = () => !!KEY;
  async function leagueOdds(league, now = Date.now()) {
    if (!KEY || !SPORT_KEYS[league]) return null;
    const c = cache.get(league);
    if (c && now - c.at < 60 * 60e3) return c.games;
    const day = new Date(now).toISOString().slice(0, 10);
    if (usage.day !== day) { usage.day = day; usage.credits = 0; }
    if (usage.credits + 3 > DAILY) return c ? c.games : null;
    usage.credits += 3;
    try {
      const url = `${BASE}/v4/sports/${SPORT_KEYS[league]}/odds?apiKey=${encodeURIComponent(KEY)}&regions=us&markets=h2h,spreads,totals&oddsFormat=american`;
      const res = await fetchImpl(url);
      usage.lastRemaining = res.headers && res.headers.get ? res.headers.get('x-requests-remaining') : null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const games = (await res.json()).map((g) => ({ ...g, fetchedAt: now }));
      cache.set(league, { at: now, games });
      return games;
    } catch (err) { usage.errors++; usage.lastError = { at: now, message: String(err.message).slice(0, 160) }; log(`[sports] odds feed ${league}: ${err.message}`); return c ? c.games : null; }
  }
  // The sportsbook game matching a Kalshi game: both team names found in the Kalshi title, same date (ET).
  function matchGame(games, { names, date }) {
    if (!games || !names || names.length !== 2) return null;
    const n0 = norm(names[0]); const n1 = norm(names[1]);
    const has = (full, short) => norm(full).includes(short) || short.split(' ').every((w) => norm(full).includes(w));
    const etDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
    return games.find((g) => etDay(Date.parse(g.commence_time)) === date && ((has(g.home_team, n0) && has(g.away_team, n1)) || (has(g.home_team, n1) && has(g.away_team, n0)))) || null;
  }
  // Consensus probabilities for one game, in the interpretation's terms. teamName(code) → the full name.
  function consensus(g, { teamOf }) {
    if (!g) return null;
    const out = { at: g.fetchedAt || Date.now(), start: Date.parse(g.commence_time), books: (g.bookmakers || []).length, bookNames: (g.bookmakers || []).map((b) => b.title || b.key).slice(0, 12), winner: new Map(), spreads: [], totals: [], threeWay: false };
    const per = { h2h: new Map(), spreads: new Map(), totals: new Map() };
    for (const b of g.bookmakers || []) {
      for (const m of b.markets || []) {
        const oc = m.outcomes || [];
        if (oc.length < 2) continue;
        if (m.key === 'h2h' && oc.length === 3) out.threeWay = true;
        const map = per[m.key]; if (!map) continue;
        // The margin is removed within each pair of opposite outcomes (one line), never across lines.
        const groups = m.key === 'h2h' ? [oc] : [...oc.reduce((g, o) => { const k = Math.abs(Number(o.point)); if (!g.has(k)) g.set(k, []); g.get(k).push(o); return g; }, new Map()).values()].filter((g) => g.length === 2);
        for (const grp of groups) {
          const fair = devigPower(grp.map((o) => americanToProb(o.price)));
          grp.forEach((o, i) => {
            const key = m.key === 'h2h' ? o.name : `${o.name}|${o.point}`;
            if (!map.has(key)) map.set(key, { name: o.name, point: o.point, ps: [] });
            map.get(key).ps.push(fair[i]);
          });
        }
      }
    }
    for (const v of per.h2h.values()) { const code = teamOf(v.name); if (code) out.winner.set(code, { p: round(median(v.ps), 4), books: v.ps.length }); else if (/draw/i.test(v.name)) out.winner.set('TIE', { p: round(median(v.ps), 4), books: v.ps.length }); }
    // Spread "Team −2.5" = team margin ≥ 3; "Team +2.5" = team margin ≥ −2. Whole-number lines can push
    // (stake refunded), so their prices are conditional on no push and are not compared.
    for (const v of per.spreads.values()) { const code = teamOf(v.name); if (code && Number.isFinite(v.point) && !Number.isInteger(v.point)) out.spreads.push({ team: code, minMargin: Math.floor(-v.point) + 1, line: v.point, p: round(median(v.ps), 4), books: v.ps.length }); }
    for (const v of per.totals.values()) if (Number.isFinite(v.point) && !Number.isInteger(v.point)) out.totals.push({ over: /over/i.test(v.name), line: v.point, p: round(median(v.ps), 4), books: v.ps.length });
    return out;
  }
  // The consensus probability of one interpreted contract, when the feed prices the same set.
  function forContract(cons, c, teams) {
    if (!cons || !c.ok || c.period !== 'game') return null;
    const isA = (t) => t === teams[0];
    const tag = (x, note) => (x ? { ...x, at: cons.at, note } : null);
    if (c.kind === 'winner' && c.team && cons.winner.has(c.team)) return tag(cons.winner.get(c.team), cons.threeWay ? 'Three-way line (draw priced separately), margin removed.' : 'Two-way moneyline: books void the bet on a tie, so this is the probability of winning given no tie (ties are rare in this sport).');
    if (c.kind === 'winner' && !c.team && cons.winner.has('TIE')) return tag(cons.winner.get('TIE'), 'Three-way line, margin removed.');
    if (c.variable.startsWith('margin:')) {
      for (const s of cons.spreads) {
        const set = isA(s.team) ? [s.minMargin, Infinity] : [-Infinity, -s.minMargin];
        if (set[0] === c.set[0] && set[1] === c.set[1]) return tag(s, `Spread ${s.line > 0 ? '+' : ''}${s.line}, margin removed.`);
      }
    }
    if (c.variable.startsWith('total:')) {
      for (const t of cons.totals) {
        const set = t.over ? [Math.floor(t.line) + 1, Infinity] : [-Infinity, Math.ceil(t.line) - 1];
        if (set[0] === c.set[0] && set[1] === c.set[1]) return tag(t, `Total ${t.over ? 'over' : 'under'} ${t.line}, margin removed.`);
      }
    }
    return null;
  }
  function noteOpening(key, p, now = Date.now()) { if (!opening.has(key)) opening.set(key, { p, at: now }); if (opening.size > 20000) opening.delete(opening.keys().next().value); return opening.get(key); }
  return { enabled, leagueOdds, matchGame, consensus, forContract, noteOpening, status: () => ({ enabled: !!KEY, source: 'The Odds API (the-odds-api.com)', dailyCredits: DAILY, usedToday: usage.credits, remaining: usage.lastRemaining, errors: usage.errors, lastError: usage.lastError, note: KEY ? null : 'Off: set ODDS_API_KEY (the free plan is 500 credits a month) to compare with sportsbook consensus. Without it DIINE publishes no sports recommendations.' }) };
}
