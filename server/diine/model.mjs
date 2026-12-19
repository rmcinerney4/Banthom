// DIINE anomaly model: pure functions, no I/O. Each factor turns observed market data into a
// strength from 0 (ordinary) to 1 (highly unusual), a data-quality figure from 0 (no usable data)
// to 1 (enough data to trust the number), and the evidence behind it. The composite DIINE Anomaly
// Score combines the factors with documented weights (docs/diine.md).
//
// Conventions
// - Prices are cents (0–100) of the Yes side. Changes are percentage points (pp).
// - A normalised trade is { id, t (ms), dir (+1 bought Yes / −1 bought No), price (cents the taker
//   paid for the side bought), priceYes (cents), size (contracts or shares), usd (cash paid),
//   wallet (Polymarket proxy wallet or null), tx (transaction hash or null) }.
// - Detection uses only data observed up to `now`. The one retrospective factor (preRepricing)
//   says so in its output and in the UI.

export const MODEL_VERSION = '0.1.0';
const HOUR = 3600e3;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------- Statistics
export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const mad = (xs, med = median(xs)) => (xs.length ? median(xs.map((x) => Math.abs(x - med))) : null);
// Share of values at or below x (0–1).
export const percentileRank = (xs, x) => (xs.length ? xs.filter((v) => v <= x).length / xs.length : null);
export const quantile = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))));
  return s[i];
};
// Linear ramp: 0 at lo, 1 at hi, clipped.
export const ramp = (x, lo, hi) => (x == null || !Number.isFinite(x) ? 0 : Math.max(0, Math.min(1, (x - lo) / (hi - lo))));
const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// Robust z-score of x against a sample, on whatever scale the caller passes (logs for sizes).
export function robustZ(sample, x, floor = 0.1) {
  if (sample.length < 3) return null;
  const med = median(sample);
  const scale = Math.max(1.4826 * mad(sample, med), floor);
  return (x - med) / scale;
}
// The same, with the sample's median and spread computed once for many values (same results as robustZ).
export function robustZer(sample, floor = 0.1) {
  if (sample.length < 3) return () => null;
  const med = median(sample);
  const scale = Math.max(1.4826 * mad(sample, med), floor);
  return (x) => (x - med) / scale;
}

// ---------------------------------------------------------------- Weights
// Initial, hand-set weights (sum 1). They are a documented starting point, not fitted values:
// see docs/diine.md and the validation panel, which tracks how flagged markets move afterwards.
export const WEIGHTS = {
  tradeSize: 0.22,
  volumeSpike: 0.16,
  priceMove: 0.12,
  walletProfile: 0.14,
  walletConcentration: 0.10,
  directionalFlow: 0.08,
  preRepricing: 0.08,
  lateTrading: 0.06,
  bookImbalance: 0.04,
};

export const FACTOR_INFO = {
  tradeSize: { label: 'Unusual trade size', type: 'Large trade' },
  volumeSpike: { label: 'Volume spike', type: 'Volume spike' },
  priceMove: { label: 'Sharp repricing', type: 'Sharp repricing' },
  walletProfile: { label: 'New, dormant or narrow wallet', type: 'Wallet anomaly' },
  walletConcentration: { label: 'Wallet concentration', type: 'Wallet concentration' },
  directionalFlow: { label: 'One-sided flow', type: 'One-sided flow' },
  preRepricing: { label: 'Large trades before repricing (retrospective)', type: 'Preceded repricing' },
  lateTrading: { label: 'Large trade close to scheduled close', type: 'Late trading' },
  bookImbalance: { label: 'Order-book imbalance', type: 'Book imbalance' },
};

// What else could produce each pattern. Shown with every alert.
export const ALTERNATIVES = {
  tradeSize: ['A market maker or arbitrageur rebalancing inventory', 'A hedge of a position held on another venue or market', 'Public news the trader reacted to quickly'],
  volumeSpike: ['A scheduled event or data release approaching', 'Public news coverage or the market being featured by the venue', 'Liquidity rewards or promotions drawing volume'],
  priceMove: ['Public news (check the source timeline)', 'A thin order book, where small orders move the price', 'Resolution approaching, pulling prices toward 0¢ or 100¢'],
  walletProfile: ['New wallets are common: many traders and bots create fresh addresses', 'One trader using several wallets', 'A wallet returning after a break for unrelated reasons'],
  walletConcentration: ['One large, ordinary participant in a small market', 'A market maker providing most of the liquidity'],
  directionalFlow: ['Consensus forming after public information', 'One participant working a large order in pieces'],
  preRepricing: ['Good analysis of public information', 'Coincidence: with many trades, some precede moves by chance', 'The trade itself moved the price (impact, not foresight)'],
  lateTrading: ['Ordinary last-minute trading before a scheduled close', 'Traders closing positions before resolution'],
  bookImbalance: ['Quotes from one market maker', 'Displayed size that may be withdrawn at any time'],
};

const factor = (key, f) => ({ key, label: FACTOR_INFO[key].label, weight: WEIGHTS[key], ...f });
const unavailable = (key, reason) => factor(key, { available: false, strength: 0, quality: 0, reason, evidence: [] });

// ---------------------------------------------------------------- Factors
// Splits trades into the recent window and the baseline before it.
export function windows(trades, now, recentMs = DAY) {
  const recent = trades.filter((t) => t.t >= now - recentMs && t.t <= now);
  const base = trades.filter((t) => t.t < now - recentMs);
  return { recent, base };
}

// Large trades in the recent window, with each one's robust z-score of log cash size.
export function largeTrades(trades, now, { recentMs = DAY, minUsd = 250, zMin = 2 } = {}) {
  const { recent, base } = windows(trades, now, recentMs);
  const zOf = robustZer((base.length >= 20 ? base : trades).filter((t) => t.usd > 0).map((t) => Math.log(t.usd)), 0.25);
  return recent.filter((t) => t.usd >= minUsd).map((t) => ({ ...t, z: zOf(Math.log(t.usd)) }))
    .filter((t) => t.z != null && t.z >= zMin).sort((a, b) => b.usd - a.usd);
}

// A. Unusual trade size: the largest recent trade against the market's own trade sizes.
export function tradeSizeFactor(trades, { now, recentMs = DAY, minUsd = 250, truncated = false, book = null } = {}) {
  if (!trades) return unavailable('tradeSize', 'No trade data from the venue.');
  if (!trades.length) return factor('tradeSize', { available: true, strength: 0, quality: 0.2, value: null, note: 'No trades in the last 7 days.', evidence: [] });
  const { recent, base } = windows(trades, now, recentMs);
  const ref = base.length >= 20 ? base : trades;
  const sizes = ref.map((t) => t.usd).filter((u) => u > 0);
  if (!recent.length) return factor('tradeSize', { available: true, strength: 0, quality: Math.min(1, sizes.length / 50), value: null, note: 'No trades in the last 24 hours.', evidence: [], baseline: { trades: sizes.length, medianUsd: round(median(sizes)), p95Usd: round(quantile(sizes, 0.95)) } });
  const top = recent.reduce((a, b) => (b.usd > a.usd ? b : a));
  const z = robustZ(sizes.map(Math.log), Math.log(Math.max(top.usd, 0.01)), 0.25);
  const recentUsd = sum(recent.map((t) => t.usd));
  const share = recentUsd > 0 ? top.usd / recentUsd : 0;
  let strength = Math.max(ramp(z, 2, 6), recent.length >= 5 ? 0.6 * ramp(share, 0.25, 0.8) : 0);
  if (top.usd < minUsd) strength = 0;
  // Displayed depth now, on the side the trade took (context only: the book at trade time is not public).
  let depthRatio = null;
  if (book) {
    const side = top.dir > 0 ? book.asks : book.bids;
    const best = side && side[0] ? side[0].price : null;
    if (best != null) {
      const depth = sum(side.filter((l) => Math.abs(l.price - best) <= 5).map((l) => l.size));
      if (depth > 0) depthRatio = round(top.size / depth, 2);
    }
  }
  const quality = Math.min(1, sizes.length / 50) * (truncated ? 0.85 : 1);
  return factor('tradeSize', {
    available: true, strength, quality, value: round(top.usd),
    detail: `Largest trade in 24h: $${Math.round(top.usd).toLocaleString('en-US')}${z != null ? `, ${round(z, 1)} robust SD above this market’s typical trade (log scale)` : ''}; ${Math.round(share * 100)}% of 24h traded value${depthRatio != null ? `; ${depthRatio}× the depth now shown within 5¢` : ''}.`,
    baseline: { trades: sizes.length, medianUsd: round(median(sizes)), p95Usd: round(quantile(sizes, 0.95)), percentile: round(percentileRank(sizes, top.usd), 3) },
    metrics: { z: round(z, 2), shareOf24h: round(share, 3), depthRatio },
    evidence: [top],
  });
}

// B. Volume spike: last 24h against the average day before it. Uses complete candle volume when the
// venue provides it (Kalshi), otherwise the trade feed (and says when that feed was cut short).
export function volumeFactor({ trades, candles, now, truncated = false, minUsd = 500 } = {}) {
  if (candles && candles.length) {
    const vols = candles.filter((c) => c.vol != null && c.t <= now);
    const recent = sum(vols.filter((c) => c.t > now - DAY).map((c) => c.vol));
    const days = [];
    for (let d = 1; d <= 6; d++) {
      const inDay = vols.filter((c) => c.t > now - (d + 1) * DAY && c.t <= now - d * DAY);
      if (inDay.length >= 12) days.push(sum(inDay.map((c) => c.vol)));
    }
    if (days.length < 2) return factor('volumeSpike', { available: true, strength: 0, quality: 0.2, value: recent, note: 'Less than two full days of history.', evidence: [] });
    const avg = sum(days) / days.length;
    const ratio = avg > 0 ? recent / avg : recent > 0 ? Infinity : 1;
    const recentUsd = trades ? sum(trades.filter((t) => t.t > now - DAY).map((t) => t.usd)) : null;
    const big = recentUsd == null || recentUsd >= minUsd;
    return factor('volumeSpike', {
      available: true, strength: big ? ramp(Math.log2(Math.min(ratio, 1e6)), 1, 3.5) : 0, quality: Math.min(1, days.length / 5),
      value: round(ratio, 2), unit: '× average day',
      detail: `24h volume ${Math.round(recent).toLocaleString('en-US')} contracts vs ${Math.round(avg).toLocaleString('en-US')} on an average day over the previous ${days.length} days (${Number.isFinite(ratio) ? round(ratio, 1) : 'n/a'}×).`,
      baseline: { days: days.length, avgPerDay: round(avg), source: 'venue candles' }, evidence: [],
    });
  }
  if (!trades) return unavailable('volumeSpike', 'No trade or volume history from the venue.');
  if (!trades.length) return factor('volumeSpike', { available: true, strength: 0, quality: 0.2, value: 0, note: 'No trades in the last 7 days.', evidence: [] });
  const oldest = Math.min(...trades.map((t) => t.t));
  const span = now - oldest;
  const recentWin = Math.min(DAY, span / 2);
  if (recentWin < 2 * HOUR) return factor('volumeSpike', { available: true, strength: 0, quality: 0.1, value: null, note: 'The trade feed covers too short a period to compare.', evidence: [] });
  const recentUsd = sum(trades.filter((t) => t.t > now - recentWin).map((t) => t.usd));
  const earlier = trades.filter((t) => t.t <= now - recentWin);
  const earlierSpan = Math.max(HOUR, now - recentWin - oldest);
  const rateRecent = recentUsd / recentWin;
  const rateBase = sum(earlier.map((t) => t.usd)) / earlierSpan;
  const ratio = rateBase > 0 ? rateRecent / rateBase : rateRecent > 0 ? Infinity : 1;
  const covDays = span / DAY;
  const quality = Math.min(1, covDays / 5) * (truncated ? 0.7 : 1);
  const scaled24 = recentUsd * (DAY / recentWin);
  return factor('volumeSpike', {
    available: true, strength: scaled24 >= minUsd ? ramp(Math.log2(Math.min(ratio, 1e6)), 1, 3.5) : 0, quality,
    value: round(ratio, 2), unit: '× earlier rate',
    detail: `Traded value over the last ${round(recentWin / HOUR, 0)}h ran at ${Number.isFinite(ratio) ? round(ratio, 1) : 'n/a'}× the rate of the ${round(covDays - recentWin / DAY, 1)} days before it${truncated ? ' (trade feed cut at the fetch limit, so the comparison window is shorter)' : ''}.`,
    baseline: { coveredDays: round(covDays, 1), source: 'venue trade feed' }, evidence: [],
  });
}

// Price at or just before time t from an hourly series [{t, v}].
export function priceAt(points, t) {
  let best = null;
  for (const p of points) {
    if (p.v == null) continue;
    if (p.t <= t) best = p; else break;
  }
  return best ? best.v : null;
}
// Typical one-hour change (robust SD) from a history series, ignoring the most recent `skipMs`.
export function hourlySigma(points, now, skipMs = DAY) {
  const vals = points.filter((p) => p.v != null && p.t <= now - skipMs);
  const diffs = [];
  for (let i = 1; i < vals.length; i++) {
    const dt = (vals[i].t - vals[i - 1].t) / HOUR;
    if (dt > 0 && dt <= 3) diffs.push((vals[i].v - vals[i - 1].v) / Math.sqrt(dt));
  }
  if (diffs.length < 12) return { sigma: null, n: diffs.length };
  return { sigma: Math.max(1.4826 * mad(diffs), 0.2), n: diffs.length };
}

// D. Sharp repricing: the 24h change against the market's own typical volatility.
export function priceMoveFactor(points, { now } = {}) {
  if (!points || !points.length) return unavailable('priceMove', 'No price history from the venue.');
  const pNow = priceAt(points, now);
  const p24 = priceAt(points, now - DAY);
  const { sigma, n } = hourlySigma(points, now);
  if (pNow == null || p24 == null) return factor('priceMove', { available: true, strength: 0, quality: 0.2, value: null, note: 'Not enough price history for a 24h change.', evidence: [] });
  const move = pNow - p24;
  if (sigma == null) return factor('priceMove', { available: true, strength: ramp(Math.abs(move), 8, 25), quality: 0.3, value: round(move, 1), unit: 'pp', note: 'Too little earlier history to measure typical volatility; scored on the size of the move only.', evidence: [] });
  const z = Math.abs(move) / (sigma * Math.sqrt(24));
  return factor('priceMove', {
    available: true, strength: ramp(z, 2, 6) * Math.min(1, Math.abs(move) / 3), quality: Math.min(1, n / 72),
    value: round(move, 1), unit: 'pp',
    detail: `Yes price moved ${move > 0 ? '+' : ''}${round(move, 1)} pp in 24h; a typical hour moves ${round(sigma, 2)} pp, so this is ${round(z, 1)}× the move expected over a day.`,
    baseline: { hourlySigma: round(sigma, 2), hours: n }, metrics: { z: round(z, 2) }, evidence: [],
  });
}

// One-sided taker flow in the last 24h.
export function directionalFlowFactor(trades, { now, minUsd = 1000 } = {}) {
  if (!trades) return unavailable('directionalFlow', 'No trade data from the venue.');
  const recent = trades.filter((t) => t.t > now - DAY);
  const yes = sum(recent.filter((t) => t.dir > 0).map((t) => t.usd));
  const no = sum(recent.filter((t) => t.dir < 0).map((t) => t.usd));
  const total = yes + no;
  if (!recent.length || total < minUsd) return factor('directionalFlow', { available: true, strength: 0, quality: Math.min(1, recent.length / 20), value: null, note: total ? `Only $${Math.round(total)} traded in 24h.` : 'No trades in 24h.', evidence: [] });
  const imb = (yes - no) / total;
  return factor('directionalFlow', {
    available: true, strength: ramp(Math.abs(imb), 0.5, 0.95) * Math.min(1, recent.length / 8), quality: Math.min(1, recent.length / 20),
    value: round(imb, 3),
    detail: `${Math.round(Math.abs(imb) * 50 + 50)}% of $${Math.round(total).toLocaleString('en-US')} taker value in 24h bought ${imb > 0 ? 'Yes' : 'No'}.`,
    metrics: { yesUsd: round(yes), noUsd: round(no), trades: recent.length }, evidence: [],
  });
}

// Share of 24h taker value from the largest wallets (Polymarket only).
export function walletConcentrationFactor(trades, { now, venue, minUsd = 1000 } = {}) {
  if (venue === 'kalshi') return unavailable('walletConcentration', 'Kalshi’s public trade feed has no account identifiers.');
  if (!trades) return unavailable('walletConcentration', 'No trade data from the venue.');
  const recent = trades.filter((t) => t.t > now - DAY && t.wallet);
  const total = sum(recent.map((t) => t.usd));
  if (recent.length < 5 || total < minUsd) return factor('walletConcentration', { available: true, strength: 0, quality: Math.min(1, recent.length / 20), value: null, note: 'Too little 24h trading to measure concentration.', evidence: [] });
  const by = new Map();
  for (const t of recent) by.set(t.wallet, (by.get(t.wallet) || 0) + t.usd);
  const ranked = [...by].sort((a, b) => b[1] - a[1]);
  const top1 = ranked[0][1] / total;
  const top3 = sum(ranked.slice(0, 3).map((x) => x[1])) / total;
  return factor('walletConcentration', {
    available: true, strength: ramp(top1, 0.3, 0.8) * Math.min(1, by.size / 3), quality: Math.min(1, recent.length / 20),
    value: round(top1, 3),
    detail: `The largest wallet accounts for ${Math.round(top1 * 100)}% of $${Math.round(total).toLocaleString('en-US')} taker value in 24h; the top three for ${Math.round(top3 * 100)}% (${by.size} wallets traded).`,
    metrics: { top1: round(top1, 3), top3: round(top3, 3), wallets: by.size },
    evidence: ranked.slice(0, 3).map(([wallet, usd]) => ({ wallet, usd: round(usd) })),
  });
}

// Profile of one wallet relative to one trade. info: { firstSeen, prevActivity, marketsTraded, focusShare } (any may be null).
export function walletTraits(info, tradeT) {
  const ageDays = info.firstSeen != null ? (tradeT - info.firstSeen) / DAY : null;
  const gapDays = info.prevActivity != null ? (tradeT - info.prevActivity) / DAY : null;
  const fresh = ageDays == null ? null : 1 - ramp(ageDays, 3, 21);
  const dormant = gapDays == null ? null : ramp(gapDays, 30, 180);
  const narrow = info.marketsTraded == null ? null : info.marketsTraded <= 3 ? 1 : info.marketsTraded <= 10 ? 0.5 : 0;
  const focus = info.focusShare == null ? null : ramp(info.focusShare, 0.5, 0.95);
  const parts = [[fresh, 0.35], [dormant, 0.25], [narrow, 0.2], [focus, 0.2]].filter(([v]) => v != null);
  const known = sum(parts.map(([, w]) => w));
  const score = known ? sum(parts.map(([v, w]) => v * w)) / known : null;
  return { ageDays: round(ageDays, 1), gapDays: round(gapDays, 1), fresh, dormant, narrow, focus, score, coverage: known };
}

// B (wallets). Wallets behind the largest recent trades: new, dormant, trading few markets, or
// putting most of their recent activity into this market.
export function walletProfileFactor(large, wallets, { venue } = {}) {
  if (venue === 'kalshi') return unavailable('walletProfile', 'Kalshi’s public trade feed has no account identifiers.');
  const withWallet = (large || []).filter((t) => t.wallet);
  if (!withWallet.length) return factor('walletProfile', { available: true, strength: 0, quality: large ? 0.5 : 0, value: null, note: 'No unusually large trades in 24h to profile.', evidence: [] });
  const evidence = [];
  let best = 0;
  let profiled = 0;
  for (const t of withWallet.slice(0, 5)) {
    const info = wallets && wallets.get(t.wallet);
    if (!info || info.error) continue;
    profiled++;
    const tr = walletTraits(info, t.t);
    const s = (tr.score || 0) * ramp(t.z == null ? 2 : t.z, 1.5, 4);
    best = Math.max(best, s);
    evidence.push({ wallet: t.wallet, tradeId: t.id, usd: round(t.usd), z: round(t.z, 2), ...tr, marketsTraded: info.marketsTraded, focusShare: round(info.focusShare, 3) });
  }
  const want = Math.min(5, withWallet.length);
  if (!profiled) return factor('walletProfile', { available: true, strength: 0, quality: 0, value: null, note: 'Wallet history could not be fetched.', evidence: [] });
  const top = evidence.reduce((a, b) => ((b.score || 0) > (a.score || 0) ? b : a));
  const bits = [];
  if (top.ageDays != null) bits.push(`first seen ${top.ageDays} days before the trade`);
  if (top.gapDays != null && top.gapDays >= 30) bits.push(`inactive for ${top.gapDays} days before it`);
  if (top.marketsTraded != null) bits.push(`${top.marketsTraded} market${top.marketsTraded === 1 ? '' : 's'} traded in total`);
  if (top.focusShare != null) bits.push(`${Math.round(top.focusShare * 100)}% of its 30-day trading in this market`);
  return factor('walletProfile', {
    available: true, strength: best, quality: (profiled / want) * Math.min(1, (top.coverage || 0) / 0.8),
    value: round(best, 3),
    detail: `Most unusual wallet behind a large trade: ${bits.join('; ') || 'limited history available'}.`,
    evidence,
  });
}

// C (proxy). Large trades shortly before the market's scheduled close. A news-timestamp comparison
// needs a news source, which DIINE does not have yet.
export function lateTradingFactor(large, { closes } = {}) {
  if (closes == null) return unavailable('lateTrading', 'The venue gave no scheduled close time.');
  if (!large || !large.length) return factor('lateTrading', { available: true, strength: 0, quality: 0.8, value: null, note: 'No unusually large trades in 24h.', evidence: [] });
  let best = null;
  for (const t of large) {
    const h = (closes - t.t) / HOUR;
    if (h < 0) continue;
    const s = ramp(48 - h, 0, 42) * ramp(t.z, 2, 5);
    if (!best || s > best.s) best = { s, h, t };
  }
  if (!best) return factor('lateTrading', { available: true, strength: 0, quality: 0.8, value: null, evidence: [] });
  return factor('lateTrading', {
    available: true, strength: best.s, quality: 0.8, value: round(best.h, 1), unit: 'hours before close',
    detail: `A $${Math.round(best.t.usd).toLocaleString('en-US')} trade came ${round(best.h, 1)} hours before the scheduled close.`,
    evidence: [best.t],
  });
}

// Order-book imbalance within 5¢ of the best price (current snapshot only).
export function bookFactor(book, { minUsd = 200 } = {}) {
  if (!book) return unavailable('bookImbalance', 'Order book not available.');
  const near = (side) => {
    const best = side && side[0] ? side[0].price : null;
    if (best == null) return 0;
    return sum(side.filter((l) => Math.abs(l.price - best) <= 5).map((l) => l.size * l.price / 100));
  };
  const bid = near(book.bids);
  const ask = near(book.asks);
  const total = bid + ask;
  if (total < minUsd) return factor('bookImbalance', { available: true, strength: 0, quality: 0.4, value: null, note: `Only $${Math.round(total)} shown within 5¢ of the best prices.`, evidence: [] });
  const imb = (bid - ask) / total;
  return factor('bookImbalance', {
    available: true, strength: ramp(Math.abs(imb), 0.6, 0.95), quality: 0.6, value: round(imb, 3),
    detail: `Within 5¢ of the best prices: $${Math.round(bid).toLocaleString('en-US')} bid vs $${Math.round(ask).toLocaleString('en-US')} offered (snapshot at scan time; no earlier books to compare).`,
    metrics: { bidUsd: round(bid), askUsd: round(ask) }, evidence: [],
  });
}

// E (retrospective). Large trades over 7 days that were followed by a move in their direction,
// larger than the market's typical volatility. Only trades at least `minAgeMs` old are judged.
export function preRepricingFactor(trades, points, { now, minUsd = 250, horizonMs = DAY, minAgeMs = 6 * HOUR } = {}) {
  if (!trades) return unavailable('preRepricing', 'No trade data from the venue.');
  if (!points || points.length < 24) return unavailable('preRepricing', 'Not enough price history to see what followed each trade.');
  const { sigma } = hourlySigma(points, now, 0);
  if (sigma == null) return factor('preRepricing', { available: true, strength: 0, quality: 0.2, value: null, note: 'Too little history to measure volatility.', evidence: [], retrospective: true });
  const zOf = robustZer(trades.filter((t) => t.usd > 0).map((t) => Math.log(t.usd)), 0.25);
  const judged = [];
  for (const t of trades) {
    if (t.usd < minUsd || now - t.t < minAgeMs) continue;
    const z = zOf(Math.log(t.usd));
    if (z == null || z < 2) continue;
    const p0 = priceAt(points, t.t);
    const end = Math.min(now, t.t + horizonMs);
    const p1 = priceAt(points, end);
    if (p0 == null || p1 == null) continue;
    const hrs = Math.max(1, (end - t.t) / HOUR);
    const move = t.dir * (p1 - p0);
    judged.push({ ...t, z: round(z, 2), p0, p1, move: round(move, 1), moveZ: round(move / (sigma * Math.sqrt(hrs)), 2), hours: round(hrs, 1) });
  }
  if (!judged.length) return factor('preRepricing', { available: true, strength: 0, quality: 0.6, value: 0, note: 'No large trades old enough to judge.', evidence: [], retrospective: true });
  const hits = judged.filter((j) => j.moveZ >= 2 && j.move >= 3);
  const best = judged.reduce((a, b) => (b.moveZ > a.moveZ ? b : a));
  return factor('preRepricing', {
    available: true, retrospective: true,
    strength: ramp(best.moveZ, 2, 5) * Math.min(1, best.move / 5) * (hits.length >= 2 ? 1 : 0.8),
    quality: Math.min(1, judged.length / 3) * 0.8, value: hits.length, unit: 'large trades followed by a move',
    detail: `${hits.length} of ${judged.length} large trades in 7 days were followed by a move of 3 pp or more in their direction within 24h; the strongest moved ${best.move > 0 ? '+' : ''}${best.move} pp (${best.moveZ}× typical). Judged after the fact.`,
    evidence: judged.sort((a, b) => b.moveZ - a.moveZ).slice(0, 5),
  });
}

// ---------------------------------------------------------------- Composite
// Score: quality-weighted mean of the available factors' strengths, 0–100. Factors with no data
// are left out of the score (they don't count as "nothing unusual") and lower the confidence.
export function composite(factors) {
  const all = Object.keys(WEIGHTS);
  const byKey = Object.fromEntries(factors.map((f) => [f.key, f]));
  let num = 0;
  let den = 0;
  let coverage = 0;
  for (const k of all) {
    const f = byKey[k];
    if (!f || !f.available) continue;
    const wq = WEIGHTS[k] * Math.max(0, Math.min(1, f.quality));
    num += wq * f.strength;
    den += wq;
    coverage += wq;
  }
  const score = den > 0 ? Math.round((num / den) * 100) : 0;
  const conf = coverage; // 0–1: share of the full model backed by good data
  const confidence = den < 0.2 ? 'Insufficient' : conf >= 0.6 ? 'High' : conf >= 0.4 ? 'Medium' : 'Low';
  const triggered = factors.filter((f) => f.available && f.strength >= 0.5).sort((a, b) => b.strength * b.weight - a.strength * a.weight);
  const contributions = factors.filter((f) => f.available).map((f) => ({
    key: f.key, label: f.label, strength: round(f.strength, 3), quality: round(f.quality, 3), weight: f.weight,
    points: den > 0 ? round((WEIGHTS[f.key] * Math.max(0, Math.min(1, f.quality)) * f.strength / den) * 100, 1) : 0,
  })).sort((a, b) => b.points - a.points);
  return {
    score, coverage: round(conf, 3), confidence,
    types: triggered.map((f) => FACTOR_INFO[f.key].type),
    triggered: triggered.map((f) => f.key),
    contributions,
    missing: factors.filter((f) => !f.available).map((f) => ({ key: f.key, label: f.label, reason: f.reason })),
  };
}

// Thresholds used across the app.
export const SIGNAL_MIN = 40; // an "active signal": score ≥ 40 and at least one factor at strength ≥ 0.5
export const ELEVATED_MIN = 25;
export const isSignal = (c) => c.score >= SIGNAL_MIN && c.triggered.length > 0 && c.confidence !== 'Insufficient';

// Runs every factor for one market. `data`: { venue, now, trades, truncated, candles, points, book, closes, wallets }.
export function assess(data) {
  const { venue, now, trades, truncated, candles, points, book, closes, wallets } = data;
  const large = trades ? largeTrades(trades, now) : null;
  const factors = [
    tradeSizeFactor(trades, { now, truncated, book }),
    volumeFactor({ trades, candles, now, truncated }),
    priceMoveFactor(points, { now }),
    walletProfileFactor(large, wallets, { venue }),
    walletConcentrationFactor(trades, { now, venue }),
    directionalFlowFactor(trades, { now }),
    preRepricingFactor(trades, points, { now }),
    lateTradingFactor(large, { closes }),
    bookFactor(book),
  ];
  return { factors, large: large || [], ...composite(factors) };
}
