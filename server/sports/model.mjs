// One coherent outcome distribution per game, fitted to the game's own market prices. Every contract on
// the game (winner, spreads, totals) is then priced from the same distribution, so the probabilities are
// consistent by construction: P(wins by 10+) ≤ P(wins by 3+) ≤ P(wins) ≤ P(covers +7.5).
//
// This is the market's consensus made coherent, not an independent forecast. DIINE uses it to:
//   - give every contract a consistent reference probability, against which an estimate that disagrees
//     sharply must be investigated before publication;
//   - see which contracts are priced out of line with the rest of the game (relative value), a hypothesis
//     tested in its shadow record before it may move any recommendation.
//
// Distributions by sport (parameters are standard values from the sports-analytics literature; the
// location is fitted to prices, the spread is fixed):
//   football    margin ~ discretized Normal(μ, σ), σ = 13.5 NFL, 15.5 college, 14 CFL/UFL; total ~ Normal(T, 10.5–13)
//   basketball  margin ~ discretized Normal(μ, σ), σ = 12 NBA, 11 WNBA and college; total ~ Normal(T, 14–17.5)
//   baseball    runs ~ independent Poisson(λA), Poisson(λB) (margin Skellam, ties resolved by extra innings)
//   hockey      goals ~ independent Poisson (Skellam margin), ties broken by one goal (overtime, shootout)
//   soccer      goals ~ independent Poisson (Skellam margin, three-way result)
// Ties where the rules play to a winner (overtime, extra innings) are split evenly to one-score wins.
import { phi, round, clamp, probit } from '../research/math.mjs';

export const SPORT_PARAMS = {
  NFL: { margin: 'normal', sd: 13.5, totalSd: 10.5, noTies: true }, NCAAF: { margin: 'normal', sd: 15.5, totalSd: 13, noTies: true }, CFL: { margin: 'normal', sd: 14, totalSd: 12, noTies: true }, UFL: { margin: 'normal', sd: 13.5, totalSd: 10.5, noTies: true },
  NBA: { margin: 'normal', sd: 12, totalSd: 17.5, noTies: true }, WNBA: { margin: 'normal', sd: 11, totalSd: 14, noTies: true }, NCAAMB: { margin: 'normal', sd: 11, totalSd: 15, noTies: true }, NCAAWB: { margin: 'normal', sd: 12, totalSd: 14, noTies: true },
  MLB: { margin: 'poisson', baseRate: 4.5, noTies: true },
  NHL: { margin: 'poisson', baseRate: 3.0, noTies: true }, // overtime and the shootout break every tie by one goal
  EPL: { margin: 'poisson', baseRate: 1.4, noTies: false }, LALIGA: { margin: 'poisson', baseRate: 1.3, noTies: false }, SERIEA: { margin: 'poisson', baseRate: 1.35, noTies: false }, BUNDESLIGA: { margin: 'poisson', baseRate: 1.55, noTies: false }, LIGUE1: { margin: 'poisson', baseRate: 1.35, noTies: false }, MLS: { margin: 'poisson', baseRate: 1.5, noTies: false }, UCL: { margin: 'poisson', baseRate: 1.5, noTies: false }, UEL: { margin: 'poisson', baseRate: 1.45, noTies: false },
};
const R = 60; // margins and totals considered: −R..R (points), totals 0..2R+ for normal sports

// Probability mass of the margin M on integers for location μ.
function marginPmf(p, mu) {
  const out = new Map();
  if (p.margin === 'normal') {
    for (let m = -R; m <= R; m++) out.set(m, phi((m + 0.5 - mu) / p.sd) - phi((m - 0.5 - mu) / p.sd));
    out.set(-R, (out.get(-R) || 0) + phi((-R - 0.5 - mu) / p.sd)); out.set(R, (out.get(R) || 0) + 1 - phi((R + 0.5 - mu) / p.sd));
  } else {
    const [la, lb] = mu; // Poisson rates for A and B
    const pa = pois(la, 25); const pb = pois(lb, 25);
    for (let i = 0; i < pa.length; i++) for (let j = 0; j < pb.length; j++) out.set(i - j, (out.get(i - j) || 0) + pa[i] * pb[j]);
  }
  if (p.noTies && out.has(0)) { const t = out.get(0); out.set(0, 0); out.set(1, (out.get(1) || 0) + t / 2); out.set(-1, (out.get(-1) || 0) + t / 2); }
  return out;
}
function totalPmf(p, T) {
  const out = new Map();
  if (p.margin === 'normal') { for (let t = 0; t <= 400; t++) out.set(t, phi((t + 0.5 - T) / p.totalSd) - phi((t - 0.5 - T) / p.totalSd)); return out; }
  const pt = pois(T, 40); pt.forEach((v, i) => out.set(i, v)); return out;
}
function pois(l, n) { const out = []; let v = Math.exp(-l); for (let k = 0; k <= n; k++) { out.push(v); v *= l / (k + 1); } return out; }
const probOf = (pmf, set) => { let s = 0; for (const [k, v] of pmf) if (k >= set[0] && k <= set[1]) s += v; return clamp(s, 0, 1); };

// Fit the game. items: [{ c (interpretation), mid (Yes cents), spread }]. Returns the fitted parameters,
// a coherent probability for every interpreted contract and each contract's residual (market − model).
export function fitGame(league, items) {
  const p = SPORT_PARAMS[league];
  if (!p) return { ok: false, reason: `No outcome model for ${league}.` };
  const usable = items.filter((x) => x.c.ok && x.mid != null && x.mid > 1 && x.mid < 99 && x.c.period === 'game' && x.c.overtime !== 'unknown');
  const marg = usable.filter((x) => x.c.variable.startsWith('margin:'));
  const tots = usable.filter((x) => x.c.variable.startsWith('total:'));
  const w = (x) => 1 / Math.max(1, x.spread ?? 4);
  const loss = (pred, xs) => xs.reduce((a, x) => a + w(x) * (probit(clamp(pred(x), 0.003, 0.997)) - probit(clamp(x.mid / 100, 0.003, 0.997))) ** 2, 0);
  let marginFit = null; let totalFit = null;
  if (p.margin === 'normal') {
    if (marg.length) {
      // With four or more margin prices the spread is fitted too, within 30% of the sport's standard value.
      const sds = marg.length >= 4 ? [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3].map((f) => p.sd * f) : [p.sd];
      let best = null;
      const tryMu = (sd, mu) => { const pmf = marginPmf({ ...p, sd }, mu); const L = loss((x) => probOf(pmf, x.c.set), marg) + 0.05 * Math.log(sd / p.sd) ** 2; if (!best || L < best.L) best = { mu, sd, L }; };
      // Coarse grid, then a fine one around the best point (the loss is smooth in both parameters).
      for (const sd of sds) for (let mu = -40; mu <= 40; mu += 2) tryMu(sd, mu);
      const c0 = best;
      for (const sd of sds.filter((x) => Math.abs(x - c0.sd) <= p.sd * 0.11)) for (let mu = c0.mu - 2; mu <= c0.mu + 2; mu += 0.25) tryMu(sd, mu);
      marginFit = { mu: best.mu, sd: round(best.sd, 2), rmse: round(Math.sqrt(best.L / marg.reduce((a, x) => a + w(x), 0)), 4), n: marg.length };
    }
    if (tots.length) {
      let best = null;
      const tryT = (T) => { const pmf = totalPmf(p, T); const L = loss((x) => probOf(pmf, x.c.set), tots); if (!best || L < best.L) best = { T, L }; };
      for (let T = 20; T <= 300; T += 4) tryT(T);
      const t0 = best.T;
      for (let T = Math.max(20, t0 - 4); T <= t0 + 4; T += 0.5) tryT(T);
      totalFit = { T: best.T, sd: p.totalSd, rmse: Math.sqrt(best.L / tots.reduce((a, x) => a + w(x), 0)), n: tots.length };
    }
  } else if (marg.length || tots.length) {
    // Two Poisson rates: fitted jointly to margins (difference) and totals (sum).
    let best = null;
    const b0 = p.baseRate;
    const tryL = (la, lb) => {
      if (la <= 0.05 || lb <= 0.05) return;
      const mp = marginPmf(p, [la, lb]); const tp = totalPmf(p, la + lb);
      const L = loss((x) => probOf(mp, x.c.set), marg) + loss((x) => probOf(tp, x.c.set), tots) + 0.02 * ((la + lb) / (2 * b0) - 1) ** 2;
      if (!best || L < best.L) best = { la, lb, L };
    };
    for (let la = b0 * 0.3; la <= b0 * 2.6; la += b0 * 0.12) for (let lb = b0 * 0.3; lb <= b0 * 2.6; lb += b0 * 0.12) tryL(la, lb);
    const c0 = best;
    for (let la = c0.la - b0 * 0.12; la <= c0.la + b0 * 0.12; la += b0 * 0.02) for (let lb = c0.lb - b0 * 0.12; lb <= c0.lb + b0 * 0.12; lb += b0 * 0.02) tryL(la, lb);
    marginFit = { lambdaA: round(best.la, 3), lambdaB: round(best.lb, 3), n: marg.length };
    totalFit = { T: round(best.la + best.lb, 3), n: tots.length };
  }
  if (!marginFit && !totalFit) return { ok: false, reason: 'No full-game margin, winner or total prices to fit.' };
  const mPmf = marginFit ? marginPmf(p.margin === 'normal' ? { ...p, sd: marginFit.sd } : p, p.margin === 'normal' ? marginFit.mu : [marginFit.lambdaA, marginFit.lambdaB]) : null;
  const tPmf = totalFit ? totalPmf(p, totalFit.T) : null;
  const probs = new Map();
  for (const x of items) {
    if (!x.c.ok || x.c.period !== 'game') continue;
    const pmf = x.c.variable.startsWith('margin:') ? mPmf : x.c.variable.startsWith('total:') ? tPmf : null;
    if (!pmf) continue;
    const q = probOf(pmf, x.c.set);
    probs.set(x.c.market, { q: round(q, 4), residualCents: x.mid != null ? round(x.mid - q * 100, 2) : null });
  }
  return { ok: true, league, margin: marginFit, total: totalFit, probs, method: p.margin === 'normal' ? `discretized normal margin (σ ${marginFit ? marginFit.sd : p.sd})${totalFit ? ` and total (σ ${p.totalSd})` : ''}` : 'independent Poisson scores (Skellam margin)' };
}

// A pricer for any contract on the game from a margin location (and optionally a total), using the same
// distributions as fitGame. Used to turn a win probability (from Elo) into coherent spread probabilities.
export function pricerFromWinProb(league, pA) {
  const p = SPORT_PARAMS[league];
  if (!p || p.margin !== 'normal' || pA == null) return null;
  const win = (mu) => probOf(marginPmf(p, mu), [1, Infinity]);
  let lo = -40; let hi = 40;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (win(mid) < pA) lo = mid; else hi = mid; }
  const mu = (lo + hi) / 2;
  const pmf = marginPmf(p, mu);
  return { mu: round(mu, 2), sd: p.sd, q: (c) => (c.ok && c.period === 'game' && c.variable.startsWith('margin:') ? round(probOf(pmf, c.set), 4) : null) };
}
