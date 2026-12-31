// Statistics for DIINE's learning system. Every comparison resamples whole events, because markets on one
// event (the strikes of a ladder, the same question on two venues) are not independent; sample sizes are
// reported as resolved decisions and as independent events.
import { rng, round, mean, wilson, clamp } from '../research/math.mjs';

const groupsOf = (rows, val, group) => {
  const g = new Map();
  for (const r of rows) { const v = val(r); if (v == null || !Number.isFinite(v)) continue; const k = group(r); const e = g.get(k) || [0, 0]; e[0] += v; e[1] += 1; g.set(k, e); }
  return [...g.values()];
};
const pct = (xs, q) => xs[Math.max(0, Math.min(xs.length - 1, Math.floor(q * (xs.length - 1))))];
export const eventOf = (r) => r.event || r.market;

// Mean with a 90% interval (5th–95th percentile of the event bootstrap).
export function meanCI(rows, val, { group = eventOf, B = 1000, seed = 17, minGroups = 5 } = {}) {
  const gs = groupsOf(rows, val, group);
  const n = gs.reduce((a, e) => a + e[1], 0);
  const m = n ? gs.reduce((a, e) => a + e[0], 0) / n : null;
  if (gs.length < minGroups) return { mean: round(m, 4), lo: null, hi: null, n, events: gs.length };
  const r = rng(seed); const vals = [];
  for (let b = 0; b < B; b++) { let sv = 0; let sn = 0; for (let i = 0; i < gs.length; i++) { const e = gs[(r() * gs.length) | 0]; sv += e[0]; sn += e[1]; } if (sn) vals.push(sv / sn); }
  vals.sort((a, b) => a - b);
  return { mean: round(m, 4), lo: round(pct(vals, 0.05), 4), hi: round(pct(vals, 0.95), 4), n, events: gs.length };
}

// Difference of means a − b, each resampled by event; one-sided p = share of resamples with a − b ≤ 0.
export function diffCI(a, b, val, { group = eventOf, B = 1000, seed = 23, minGroups = 5 } = {}) {
  const ga = groupsOf(a, val, group); const gb = groupsOf(b, val, group);
  const na = ga.reduce((s, e) => s + e[1], 0); const nb = gb.reduce((s, e) => s + e[1], 0);
  const ma = na ? ga.reduce((s, e) => s + e[0], 0) / na : null; const mb = nb ? gb.reduce((s, e) => s + e[0], 0) / nb : null;
  const out = { diff: ma != null && mb != null ? round(ma - mb, 4) : null, meanA: round(ma, 4), meanB: round(mb, 4), nA: na, nB: nb, eventsA: ga.length, eventsB: gb.length, lo: null, hi: null, p: null };
  if (ga.length < minGroups || gb.length < minGroups) return out;
  const r = rng(seed); const vals = [];
  const draw = (gs) => { let sv = 0; let sn = 0; for (let i = 0; i < gs.length; i++) { const e = gs[(r() * gs.length) | 0]; sv += e[0]; sn += e[1]; } return sn ? sv / sn : 0; };
  for (let k = 0; k < B; k++) vals.push(draw(ga) - draw(gb));
  vals.sort((x, y) => x - y);
  out.lo = round(pct(vals, 0.05), 4); out.hi = round(pct(vals, 0.95), 4);
  out.p = round((vals.filter((v) => v <= 0).length + 1) / (vals.length + 1), 4);
  return out;
}

// Benjamini–Hochberg adjusted q-values for one-sided p-values (null stays null).
export function bh(ps) {
  const idx = ps.map((p, i) => ({ p, i })).filter((x) => x.p != null).sort((a, b) => a.p - b.p);
  const m = idx.length; const q = ps.map(() => null);
  let min = 1;
  for (let k = m - 1; k >= 0; k--) { min = Math.min(min, (idx[k].p * m) / (k + 1)); q[idx[k].i] = round(Math.min(1, min), 4); }
  return q;
}

// Calibration: expected calibration error over ten bins, and the bins.
export function calibration(pairs) {
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, pred: 0, obs: 0 }));
  for (const { p, y } of pairs) { if (p == null) continue; const b = bins[Math.min(9, Math.floor(clamp(p, 0, 0.9999) * 10))]; b.n++; b.pred += p; b.obs += y; }
  const n = bins.reduce((a, b) => a + b.n, 0);
  const ece = n ? bins.reduce((a, b) => a + (b.n ? (b.n / n) * Math.abs(b.pred / b.n - b.obs / b.n) : 0), 0) : null;
  return { n, ece: round(ece, 4), bins: bins.filter((b) => b.n).map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, predicted: round(b.pred / b.n, 3), observed: round(b.obs / b.n, 3) })) };
}
export const brier = (q, y) => (q - y) ** 2;
export const logLoss = (q, y) => { const p = clamp(q, 1e-4, 1 - 1e-4); return -(y * Math.log(p) + (1 - y) * Math.log(1 - p)); };
export function rate(k, n) { const [lo, hi] = wilson(k, n, 1.645); return { rate: n ? round(k / n, 4) : null, lo: round(lo, 4), hi: round(hi, 4), k, n }; }

// Maximum drawdown of a cumulative P&L sequence (stake units).
export function drawdown(seq) { let eq = 0; let peak = 0; let dd = 0; for (const x of seq) { eq += x; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); } return round(dd, 4); }
// Split a time-ordered list into thirds and report the mean of each.
export function thirds(rows, val, time) {
  const s = [...rows].filter((r) => val(r) != null).sort((a, b) => time(a) - time(b));
  if (s.length < 9) return { available: false, n: s.length };
  const k = Math.floor(s.length / 3);
  const parts = [s.slice(0, k), s.slice(k, 2 * k), s.slice(2 * k)];
  const means = parts.map((p) => round(mean(p.map(val)), 4));
  return { available: true, means, positive: means.filter((m) => m > 0).length, n: s.length };
}
