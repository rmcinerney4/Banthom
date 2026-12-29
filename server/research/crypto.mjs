// Crypto threshold markets (Kalshi "Bitcoin above $X at 5 pm ET" and similar): an independent price model.
//
// P(S_T > K) under a fat-tailed random walk in log price: standardized Student-t (ν = 5) with volatility
// from an exponentially weighted average of hourly log returns (λ = 0.97, last 7 days), spot from
// Coinbase Exchange's public candles. No drift.
//
// Limits, stated wherever the model is shown:
//   - Kalshi settles these markets on the CF Benchmarks Bitcoin Real Time Index (a 60-second average before
//     the deadline), not on Coinbase. The gap is usually a few basis points; it is included in the interval.
//   - Volatility clusters and jumps around news; an hourly EWMA reacts with a lag.
//   - The model is experimental until the replay of settled markets validates it (validation.mjs).
import { tCdf, round, clamp } from './math.mjs';

export const CRYPTO_PAIRS = [
  [/^KXBTC/, 'BTC-USD', 'Bitcoin'], [/^KXETH/, 'ETH-USD', 'Ether'], [/^KXSOL/, 'SOL-USD', 'Solana'],
  [/^KXXRP/, 'XRP-USD', 'XRP'], [/^KXDOGE/, 'DOGE-USD', 'Dogecoin'],
];
export const pairOf = (seriesOrEvent) => { const s = String(seriesOrEvent || '').toUpperCase(); const hit = CRYPTO_PAIRS.find(([re]) => re.test(s)); return hit ? { pair: hit[1], name: hit[2] } : null; };

const NU = 5;
const T_SCALE = Math.sqrt(NU / (NU - 2)); // a t(5) draw divided by this has unit variance
export const BASIS = 0.001; // ±0.1% spot uncertainty for the index-vs-exchange gap

// Hourly volatility of log returns (EWMA). candles ascending [{t, close}]; uses those at or before `atMs`.
export function ewmaVol(candles, atMs, { lambda = 0.97, hours = 168 } = {}) {
  const pts = candles.filter((c) => c.t <= atMs).slice(-(hours + 1));
  if (pts.length < 24) return null;
  let v = null;
  for (let i = 1; i < pts.length; i++) {
    const r = Math.log(pts[i].close / pts[i - 1].close);
    if (!Number.isFinite(r)) continue;
    v = v == null ? r * r : lambda * v + (1 - lambda) * r * r;
  }
  return v == null ? null : Math.sqrt(v);
}
export function spotAt(candles, atMs, { maxAgeMs = 2 * 3600e3 } = {}) {
  let pt = null;
  for (const c of candles) { if (c.t > atMs) break; pt = c; }
  return pt && atMs - pt.t <= maxAgeMs ? pt.close : null;
}

// P(price above K at settlement). hours: time to settlement; volH: hourly volatility.
export function probAbove({ spot, strike, hours, volH, scale = 1 }) {
  if (!(spot > 0 && strike > 0 && hours > 0 && volH > 0)) return null;
  const s = volH * scale * Math.sqrt(hours);
  const z = Math.log(spot / strike) / s;
  return clamp(tCdf(z * T_SCALE, NU), 1e-4, 1 - 1e-4);
}
// The estimate with its interval: volatility 0.8×–1.25× and spot ±BASIS.
export function estimate({ spot, strike, hours, volH, side = 'above' }) {
  const f = (sp, sc) => probAbove({ spot: sp, strike, hours, volH, scale: sc });
  const p = f(spot, 1);
  if (p == null) return null;
  const vals = [f(spot * (1 - BASIS), 0.8), f(spot * (1 + BASIS), 0.8), f(spot * (1 - BASIS), 1.25), f(spot * (1 + BASIS), 1.25)].filter((x) => x != null);
  const lo = Math.min(p, ...vals); const hi = Math.max(p, ...vals);
  return side === 'above' ? { q: round(p, 4), lo: round(lo, 4), hi: round(hi, 4) } : { q: round(1 - p, 4), lo: round(1 - hi, 4), hi: round(1 - lo, 4) };
}

// Model estimate for one Kalshi market detail at time `atMs`.
export function marketEstimate(m, candles, atMs) {
  const above = m.strikeType === 'greater' || m.strikeType === 'greater_or_equal';
  const below = m.strikeType === 'less' || m.strikeType === 'less_or_equal';
  const strike = above ? m.floorStrike : below ? m.capStrike : null;
  const settle = m.closes || m.expectedExpiration;
  if (!strike || !settle) return null;
  const hours = (settle - atMs) / 3600e3;
  if (!(hours > 0.05)) return null;
  const spot = spotAt(candles, atMs, { maxAgeMs: 90 * 60e3 });
  const volH = ewmaVol(candles, atMs);
  if (spot == null || volH == null) return null;
  const e = estimate({ spot, strike, hours, volH, side: above ? 'above' : 'below' });
  return e && { ...e, spot: round(spot, 2), strike, hours: round(hours, 2), volH: round(volH, 5), annualVol: round(volH * Math.sqrt(24 * 365), 3), side: above ? 'above' : 'below' };
}
