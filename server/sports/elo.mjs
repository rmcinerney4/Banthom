// Elo ratings from settled Kalshi game markets: an independent pregame forecast of who wins, built only
// from results DIINE can verify (each settled winner market says which team won). Walk-forward: every
// game is predicted from games before it, then the ratings are updated, so the historical record is out
// of sample by construction.
//
// Conventional settings (rating 1500, logistic scale 400, a home-field bonus in rating points, a K-factor
// per sport, a third of the way back to the mean after a long break). No margin of victory, injuries,
// rest or lineups: DIINE has no licensed source for them, which is why this model must beat the market
// forward, in its shadow record, before it can influence anything.
import { round } from '../research/math.mjs';
import { gameCodeOf, seriesOf, leagueOf } from './contracts.mjs';

export const ELO = {
  NFL: { k: 20, hfa: 48 }, NCAAF: { k: 25, hfa: 55 }, CFL: { k: 20, hfa: 50 }, UFL: { k: 20, hfa: 40 },
  NBA: { k: 20, hfa: 70 }, WNBA: { k: 20, hfa: 60 }, NCAAMB: { k: 25, hfa: 80 }, NCAAWB: { k: 25, hfa: 80 },
  MLB: { k: 4, hfa: 24 }, NHL: { k: 6, hfa: 30 },
};
export const ELO_MIN_GAMES = 5;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// Settled game events → games: { key, league, date, teams [A, B] (alphabetical), home (code or null), y (1 if A won, 0 if B, 0.5 tie), closes }
export function gamesFromEvents(events) {
  const out = [];
  for (const e of events || []) {
    const lg = leagueOf(seriesOf(e.ticker));
    const gc = gameCodeOf(e.ticker);
    if (!lg || !gc || !ELO[lg.league]) continue;
    const ms = (e.markets || []).filter((m) => m.result === 'yes' || m.result === 'no');
    const sfx = (m) => String(m.ticker).split('-').pop();
    if (ms.length !== 2 || ms.some((m) => /^(TIE|DRAW)$/.test(sfx(m)))) continue;
    const teams = ms.map(sfx).sort();
    const wonA = ms.find((m) => sfx(m) === teams[0]).result === 'yes';
    const wonB = ms.find((m) => sfx(m) === teams[1]).result === 'yes';
    if (wonA && wonB) continue; // impossible for a two-team game: skip rather than guess
    const y = wonA ? 1 : wonB ? 0 : 0.5;
    out.push({ key: `${lg.league}:${gc.code}`, league: lg.league, date: gc.date, teams, home: homeOf(e.title, ms, sfx), y, closes: Math.max(...ms.map((m) => m.closes || 0)) || null, event: e.ticker });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.closes || 0) - (b.closes || 0)));
}
// "Baltimore at Cincinnati": the second team is at home. "X vs Y" says nothing about venue.
export function homeOf(title, ms, sfx) {
  const m = / at /i.exec(String(title || ''));
  if (!m) return null;
  const home = norm(String(title).slice(m.index + 4));
  const hit = ms.find((x) => { const l = norm(x.label); return l && (home.includes(l) || l.includes(home)); });
  return hit ? sfx(hit) : null;
}

export function walkForward(games, league) {
  const P = ELO[league];
  const r = new Map(); const n = new Map(); const last = new Map();
  const preds = [];
  const byGame = new Map(); // game key -> pregame P(A wins), from earlier games only
  const rating = (t, date) => {
    let v = r.has(t) ? r.get(t) : 1500;
    if (last.has(t) && (Date.parse(date) - Date.parse(last.get(t))) / 864e5 > 120) v = 1500 + (v - 1500) * (2 / 3);
    return v;
  };
  for (const g of games) {
    if (g.league !== league) continue;
    const [A, B] = g.teams;
    const ra = rating(A, g.date); const rb = rating(B, g.date);
    const h = g.home === A ? P.hfa : g.home === B ? -P.hfa : 0;
    const p = 1 / (1 + 10 ** (-(ra - rb + h) / 400));
    if ((n.get(A) || 0) >= ELO_MIN_GAMES && (n.get(B) || 0) >= ELO_MIN_GAMES) { preds.push({ game: g.key, date: g.date, p, y: g.y }); byGame.set(g.key, { p, home: g.home, teams: g.teams }); }
    r.set(A, ra + P.k * (g.y - p)); r.set(B, rb - P.k * (g.y - p));
    n.set(A, (n.get(A) || 0) + 1); n.set(B, (n.get(B) || 0) + 1);
    last.set(A, g.date); last.set(B, g.date);
  }
  const graded = preds.filter((x) => x.y !== 0.5);
  const br = graded.map((x) => (x.p - x.y) ** 2);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const brier = mean(br);
  // Brier score difference against a coin flip (0.25), with a normal-approximation 90% interval.
  const d = br.map((b) => b - 0.25);
  const md = mean(d);
  const sd = d.length > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - md) ** 2, 0) / (d.length - 1)) : null;
  const half = sd != null ? 1.645 * sd / Math.sqrt(d.length) : null;
  return {
    league, ratings: r, games: n, last, byGame,
    history: { n: graded.length, brier: round(brier, 4), vsCoinFlip: md == null ? null : { diff: round(md, 4), lo: round(md - half, 4), hi: round(md + half, 4) }, accuracy: graded.length ? round(graded.filter((x) => (x.p > 0.5) === (x.y === 1)).length / graded.length, 3) : null, from: graded.length ? graded[0].date : null, to: graded.length ? graded[graded.length - 1].date : null },
    predict(A, B, home = null) {
      if ((n.get(A) || 0) < ELO_MIN_GAMES || (n.get(B) || 0) < ELO_MIN_GAMES) return null;
      const today = new Date().toISOString().slice(0, 10);
      const h = home === A ? P.hfa : home === B ? -P.hfa : 0;
      return 1 / (1 + 10 ** (-(rating(A, today) - rating(B, today) + h) / 400));
    },
  };
}
