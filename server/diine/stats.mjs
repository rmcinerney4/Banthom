// Statistics used by DIINE's detection model (server/diine/detect.mjs) and its validation. Pure functions.
//
// Conventions: prices are cents of the side named (0–100); log-odds use natural logs; "surprise" is
// −log10 of a tail probability under a market's own history, used only to rank evidence internally.
// None of these numbers is shown to users as the probability that anyone did anything.

export const clamp01 = (x) => (x == null || !Number.isFinite(x) ? 0 : Math.max(0, Math.min(1, x)));
// Linear ramp: 0 at lo, 1 at hi, clipped. Null or non-finite input gives 0.
export const ramp = (x, lo, hi) => (x == null || !Number.isFinite(x) ? 0 : clamp01((x - lo) / (hi - lo)));
export const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
export const sum = (xs) => { let s = 0; for (const x of xs) s += x; return s; };

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const mad = (xs, med = median(xs)) => (xs.length ? median(xs.map((x) => Math.abs(x - med))) : null);
export const quantile = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = q * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};
// Share of values at or below x (0–1), the empirical CDF.
export const percentileRank = (xs, x) => (xs.length && x != null ? xs.filter((v) => v <= x).length / xs.length : null);

// Log-odds of a price in cents, clipped half a cent from the bounds so 0¢ and 100¢ stay finite.
export const logit = (c) => { const p = Math.min(99.5, Math.max(0.5, c)) / 100; return Math.log(p / (1 - p)); };
// Binary entropy of a price, in bits: 1 at 50¢, 0.29 at 95¢, 0.08 at 99¢. It measures how much is still
// unknown about the outcome, which caps how much any trade can "know" that the price doesn't.
export function entropyBits(c) {
  if (c == null || !Number.isFinite(c)) return null;
  const p = Math.min(99.99, Math.max(0.01, c)) / 100;
  return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
}

// Tail model of a positive quantity (for example the potential payout of orders in one market).
// Below the 90th percentile it uses the empirical distribution; above it, an exponential tail on the
// log scale (a Pareto tail, fitted with the Hill estimator), so values beyond anything seen before still
// get a graded rarity instead of all tying at "largest so far". thetaMin keeps a market whose orders are
// all about the same size from producing extreme rarities.
export function tailModel(values, { thetaMin = 0.2, tailShare = 0.1 } = {}) {
  const y = values.filter((v) => v > 0 && Number.isFinite(v)).map(Math.log).sort((a, b) => a - b);
  const n = y.length;
  if (n < 8) return { n, weak: true, exceed: (x) => (x > 0 ? (y.filter((v) => v >= Math.log(x)).length + 1) / (n + 1) : 1) };
  const k = Math.max(4, Math.floor(n * tailShare));
  const u = y[n - k - 1];
  const theta = Math.max(thetaMin, sum(y.slice(n - k).map((v) => v - u)) / k);
  const exceed = (x) => {
    if (!(x > 0)) return 1;
    const lx = Math.log(x);
    if (lx <= u) return (y.filter((v) => v >= lx).length + 1) / (n + 1);
    return (k / n) * Math.exp(-(lx - u) / theta);
  };
  return { n, k, u: Math.exp(u), theta, weak: n < 30, exceed, max: Math.exp(y[n - 1]), median: Math.exp(y[n >> 1]) };
}

// Surprise (−log10 probability) that the largest of `draws` values from the model reaches x. Corrects for
// the number of comparisons: in a busy market the day's largest trade is expected to look extreme.
export function maxSurprise(model, x, draws = 1) {
  const q = Math.min(1, Math.max(1e-300, model.exceed(x)));
  if (q >= 1) return 0;
  const n = Math.max(1, draws);
  const p = -Math.expm1(n * Math.log1p(-Math.min(q, 1 - 1e-15)));
  return Math.min(12, Math.max(0, -Math.log10(Math.max(p, 1e-300))));
}

// Effective number of participants from their shares (1 / Herfindahl index).
export function effectiveN(amounts) {
  const xs = amounts.filter((a) => a > 0);
  const tot = sum(xs);
  if (!(tot > 0)) return 0;
  return 1 / sum(xs.map((a) => (a / tot) ** 2));
}

// Combines independent pieces of evidence that each make something more likely ("noisy OR").
export const noisyOr = (xs) => 1 - xs.reduce((p, x) => p * (1 - clamp01(x)), 1);
// Geometric mean of factors in [0, 1]: one weak factor pulls the result down without zeroing it.
export function geoMean(xs) {
  const v = xs.filter((x) => x != null && Number.isFinite(x));
  if (!v.length) return 0;
  return Math.exp(sum(v.map((x) => Math.log(Math.max(1e-6, x)))) / v.length);
}

// Wilson score interval for a proportion k/n (95% by default). Used to show how uncertain
// validation rates are on small samples.
export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n;
  const d = 1 + z * z / n;
  const c = p + z * z / (2 * n);
  const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - r) / d), Math.min(1, (c + r) / d)];
}

// Mean with a normal-approximation 95% interval (for average moves and returns in validation).
export function meanCI(xs, z = 1.96) {
  const v = xs.filter((x) => x != null && Number.isFinite(x));
  const n = v.length;
  if (!n) return { n: 0, mean: null, lo: null, hi: null };
  const m = sum(v) / n;
  if (n < 2) return { n, mean: m, lo: null, hi: null };
  const sd = Math.sqrt(sum(v.map((x) => (x - m) ** 2)) / (n - 1));
  const h = z * sd / Math.sqrt(n);
  return { n, mean: m, lo: m - h, hi: m + h };
}
