// Probability distributions and small numerical helpers for DIINE's research engines.
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const quantile = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const i = clamp(q, 0, 1) * (s.length - 1); const lo = Math.floor(i); return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (i - lo); };

// Standard normal CDF (Abramowitz–Stegun 7.1.26 via erf, |error| < 1.5e-7) and its inverse (Acklam).
export function erf(x) {
  const s = Math.sign(x); const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
export const phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
export function probit(p) {
  const q = clamp(p, 1e-9, 1 - 1e-9);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (q < pl) { const r = Math.sqrt(-2 * Math.log(q)); return (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1); }
  if (q > 1 - pl) { const r = Math.sqrt(-2 * Math.log(1 - q)); return -(((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1); }
  const r = q - 0.5; const s = r * r;
  return (((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1);
}

// Student-t CDF with ν degrees of freedom, through the regularized incomplete beta function.
function lgamma(x) {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x; const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const c of g) ser += c / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function betacf(a, b, x) {
  const MAXIT = 200; const EPS = 3e-14; const FPMIN = 1e-300;
  const qab = a + b; const qap = a + 1; const qam = a - 1;
  let c = 1; let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d; let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
export function ibeta(a, b, x) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
export function tCdf(t, nu) {
  if (!Number.isFinite(nu) || nu > 1e6) return phi(t);
  const x = nu / (nu + t * t);
  const tail = 0.5 * ibeta(nu / 2, 0.5, x);
  return t >= 0 ? 1 - tail : tail;
}

// Seeded random numbers (mulberry32) for reproducible resampling.
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Bootstrap over groups (events): 5th and 95th percentiles of a weighted mean of per-row values.
export function groupBootstrap(rows, val, { B = 400, seed = 11, group = (r) => r.event, weight = (r) => r.w ?? 1 } = {}) {
  const g = new Map();
  for (const r of rows) { const v = val(r); if (v == null || !Number.isFinite(v)) continue; const k = group(r); const e = g.get(k) || [0, 0]; const w = weight(r); e[0] += w * v; e[1] += w; g.set(k, e); }
  const groups = [...g.values()]; const n = groups.length;
  if (n < 5) return { lo: null, hi: null, n };
  const rnd = rng(seed); const vals = [];
  for (let b = 0; b < B; b++) { let sv = 0; let sw = 0; for (let i = 0; i < n; i++) { const e = groups[(rnd() * n) | 0]; sv += e[0]; sw += e[1]; } if (sw) vals.push(sv / sw); }
  vals.sort((a, b) => a - b);
  return { lo: vals[Math.floor(0.05 * (vals.length - 1))], hi: vals[Math.floor(0.95 * (vals.length - 1))], n };
}
export const brier = (q, y) => (q - y) ** 2;
export const logLoss = (q, y) => { const p = clamp(q, 1e-6, 1 - 1e-6); return -(y * Math.log(p) + (1 - y) * Math.log(1 - p)); };
export const wilson = (k, n, z = 1.96) => { if (!n) return [null, null]; const p = k / n; const d = 1 + (z * z) / n; const c = p + (z * z) / (2 * n); const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n)); return [(c - r) / d, (c + r) / d]; };
