// DIINE detection model 0.2: pure functions, no I/O.
//
// What changed from model 0.1 (server/diine/model.mjs, kept for comparison):
// - It asks one question per market: did someone take an unusual position *before* the price moved, in a
//   way that ordinary explanations don't cover? Trading after a repricing, or in a market whose outcome is
//   already evident, is treated as public information, never as a lead.
// - Positions are measured by what they pay if right (potential payout), not by cash spent, so buying a
//   near-certain side at 98¢ carries little weight and a large bet on a long shot carries a lot.
// - "Unusually large" is judged against the market's own positions with a tail model, corrected for how
//   many positions there were (the largest of thousands always looks extreme).
// - Size alone can't make a finding: it needs corroboration (trades well ahead of a repricing, flow
//   concentrated in few traders, atypical wallets), and each ordinary explanation found (momentum, broad
//   participation, the other venue moving first, live games, scheduled releases, market making, near-
//   certain prices, thin books) raises a separate false-positive risk.
// - Results are six separate dimensions (anomaly, false-positive risk, reliability, market quality,
//   freshness, confidence) with the parts behind each one, and a class: suspicious activity, public
//   information, ordinary trading, or excluded (resolved, too little data). Arbitrage and mispricing come
//   from the opportunity engine (server/diine/opportunity.mjs).
//
// Every number shown to users is either a measured fact (a trade, a price, a count) or one of these
// indices, which are rankings of evidence and never probabilities.
import { timingAt } from './news.mjs';
import { clamp01, ramp, round, sum, median, mad, logit, entropyBits, tailModel, maxSurprise, effectiveN, noisyOr, geoMean } from './stats.mjs';

export const MODEL_VERSION = '0.3.0';
const HOUR = 3600e3;
const DAY = 24 * HOUR;

// Decision settings, documented in docs/diine.md. The evidence scales they apply to are relative to each
// market's own history; these are the cut-offs for calling something a finding, to be revisited as the
// validation record grows.
export const POLICY = {
  focusHours: 24, // window of positioning examined before a repricing, and for live positioning
  reactionHours: 12, // trading during and after a repricing is reaction, left out of the baseline
  liveSettleHours: 2, // after a repricing ends, wait before judging new positioning
  liveMinHours: 3, // a live window shorter than this is not judged
  retroLookbackHours: 72, // repricings that ended this recently are examined
  windows: [1, 2, 3, 4, 6, 8, 12, 16, 24], // repricing scan, hours
  repricingMinCents: 2, // a repricing moves at least two ticks
  nearCertainBits: 0.25, // under a quarter bit of uncertainty left (about 96¢ / 4¢)
  econLo: 250, // potential payout below this carries no weight…
  econHi: 5000, // …and full weight from here (log scale between)
  suspiciousAnomaly: 45,
  suspiciousFpMax: 0.5,
  minLead: 0.3, // positions "ahead of a repricing" must clearly precede it
  minReliability: 0.35,
  sizeOnlyShare: 0.35, // size without corroboration reaches at most 35% of the anomaly scale
  corroboration: { lead: 1, wallet: 1, cluster: 0.8, concentration: 0.6, flow: 0.5 },
  halfLifeHours: { live: 12, retro: 24 },
};

export const CLASSES = {
  suspicious: { label: 'Suspicious activity', help: 'Unusual positioning that ordinary explanations DIINE can check do not account for. A research lead, not evidence of wrongdoing.' },
  'public-info': { label: 'Public information', help: 'The price moved, but positioning before the move was ordinary, or the move lines up with public signals (the other venue, a live game, a scheduled release, a widely shared view).' },
  ordinary: { label: 'Ordinary trading', help: 'Nothing unusual against this market’s own history.' },
  resolved: { label: 'Resolved or resolving', help: 'The venue reports a result or a resolution under way, or has stopped trading. Excluded from findings.' },
  insufficient: { label: 'Too little data', help: 'Too few trades or prices to judge. Excluded from findings.' },
};
export const PATTERNS = {
  'ahead-of-repricing': 'Positioned ahead of a repricing',
  'unusual-positioning': 'Unusual positioning, no repricing yet',
  'repricing-public': 'Repricing explained by public signals',
  'outcome-known': 'Outcome already reflected in the price',
  'venue-resolving': 'Resolution under way',
  explained: 'Unusual positioning with an ordinary explanation',
  unconfirmed: 'Unusual positioning, not confirmed',
  none: 'Nothing unusual',
};
export const LINE_INFO = {
  size: { label: 'Unusually large position', kind: 'evidence', help: 'The largest position (Polymarket: one wallet’s orders added up; Kalshi: one order) against this market’s positions in earlier windows of the same length, by potential payout, corrected for how many positions there were.' },
  flow: { label: 'Directional flow above normal', kind: 'evidence', help: 'Total potential payout bought on the flagged side in the window, against the same side in earlier windows.' },
  concentration: { label: 'Concentrated in few traders', kind: 'evidence', help: 'How few traders account for the flagged side’s buying, against how many usually do (effective number of traders).' },
  lead: { label: 'Ahead of the repricing', kind: 'evidence', help: 'The positions came before the price moved, the move was large for this market, and most of it came after the trades’ own hour (so it isn’t just their price impact).' },
  wallet: { label: 'Atypical wallet', kind: 'evidence', help: 'Polymarket only: a new or long-idle wallet, one that trades few markets or mostly this one, or a position far larger than the wallet’s own trades elsewhere.' },
  cluster: { label: 'Co-timed new wallets', kind: 'evidence', help: 'Polymarket only: several new wallets started buying the same side within two hours of each other. Behaviour only; DIINE never links wallets to people.' },
  favourite: { label: 'Near-certain side', kind: 'ordinary', help: 'The flagged side was bought at a price close to $1, where the most anyone can gain is small (typical of collecting yield on a near-certain outcome).' },
  priorTrend: { label: 'Following a trend', kind: 'ordinary', help: 'The price was already moving that way before the positions, so they may have followed it.' },
  broad: { label: 'Broad participation', kind: 'ordinary', help: 'More traders than usual bought the same side: what a widely shared view looks like.' },
  otherVenueFirst: { label: 'Other venue moved first', kind: 'ordinary', help: 'The matching market on the other venue moved the same way before these positions, so they may have followed a public price.' },
  scheduled: { label: 'Live or scheduled event', kind: 'ordinary', help: 'The positions fall in a live game or around a scheduled release, when public information arrives continuously.' },
  newsFirst: { label: 'News came first', kind: 'ordinary', help: 'News coverage matching the market (GDELT, by keywords from its title) picked up in the 12 hours before the positions, against the topic’s own rate in the days before. Checked for candidate findings only.' },
  twoSided: { label: 'Trades both sides', kind: 'ordinary', help: 'The largest trader bought both Yes and No here, which looks like market making or arbitrage.' },
  thin: { label: 'Thin order book', kind: 'ordinary', help: 'Wide spread or little resting size, so prices move on small orders and price-based evidence is weaker.' },
  block: { label: 'Block trade', kind: 'ordinary', help: 'Kalshi only: a negotiated block trade, large by design and outside the order book.' },
};
// Which ordinary explanations point to public information, and which to ordinary trading behaviour.
const INFORMATIONAL = new Set(['priorTrend', 'broad', 'otherVenueFirst', 'scheduled', 'newsFirst']);
const PUBLIC_SHORT = { breadth: 'broad buying once it began', coMove: 'the other venue moved too', scheduled: 'live or scheduled event', decided: 'outcome now evident', news: 'news coverage at the time' };

// ---------------------------------------------------------------- Formatting for plain-English text
export const fUsd = (n) => {
  if (n == null || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const s = a >= 1e6 ? `$${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e4 ? `$${Math.round(a / 1e3)}K` : a >= 1e3 ? `$${(a / 1e3).toFixed(1)}K` : `$${Math.round(a)}`;
  return n < 0 ? `−${s}` : s;
};
export const fC = (c) => (c == null || !Number.isFinite(c) ? '—' : `${c >= 10 || Math.abs(c - Math.round(c)) < 0.05 ? Math.round(c) : c.toFixed(1)}¢`);
export const fH = (h) => (h == null ? '—' : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`);
export const fPP = (d) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d) < 10 ? Math.abs(d).toFixed(1) : Math.round(Math.abs(d))} pp`;
const fX = (r) => (r >= 10 ? `${Math.round(r)}×` : `${r.toFixed(1)}×`);
const pct = (x) => `${Math.round(x * 100)}%`;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- Orders and prices
// Reassembles taker orders from the venues' fills. Kalshi: fills with the same timestamp and side (one
// order sweeping several resting orders). Polymarket: fills in one transaction by one wallet. Each order
// carries its cost, shares, volume-weighted price paid for the side bought, and potential payout (what it
// gains if that side wins).
export function toOrders(trades, venue) {
  const by = new Map();
  for (const t of trades || []) {
    if (!t || !(t.size > 0) || t.price == null) continue;
    const key = venue === 'polymarket' ? `${t.tx || t.t}|${t.wallet || t.id}|${t.dir}` : `${t.t}|${t.dir}`;
    let o = by.get(key);
    if (!o) { o = { id: t.id, t: t.t, dir: t.dir, wallet: t.wallet || null, tx: t.tx || null, usd: 0, shares: 0, gain: 0, prints: 0, pMin: t.price, pMax: t.price, block: !!t.block }; by.set(key, o); }
    o.usd += t.usd;
    o.shares += t.size;
    o.gain += (t.size * (100 - t.price)) / 100;
    o.prints++;
    o.pMin = Math.min(o.pMin, t.price);
    o.pMax = Math.max(o.pMax, t.price);
    if (t.t < o.t) o.t = t.t;
  }
  return [...by.values()].map((o) => ({ ...o, vwap: o.shares > 0 ? (o.usd / o.shares) * 100 : null })).sort((a, b) => a.t - b.t);
}

export const pricePath = (points) => (points || []).filter((p) => p && p.v != null && Number.isFinite(p.v) && Number.isFinite(p.t)).sort((a, b) => a.t - b.t);

export function priceAt(pts, t) {
  let lo = 0;
  let hi = pts.length - 1;
  let best = null;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (pts[m].t <= t) { best = pts[m].v; lo = m + 1; } else hi = m - 1;
  }
  return best;
}

// Typical hourly change in log-odds (robust), with a floor of a one-cent move at the market's usual price.
export function logitSigma(pts) {
  const d = [];
  for (let i = 1; i < pts.length; i++) {
    const h = (pts[i].t - pts[i - 1].t) / HOUR;
    if (h > 0 && h <= 3) d.push((logit(pts[i].v) - logit(pts[i - 1].v)) / Math.sqrt(h));
  }
  const pm = Math.min(98, Math.max(2, median(pts.map((p) => p.v)) ?? 50));
  const floor = 100 / (pm * (100 - pm));
  if (d.length < 12) return { sigma: null, n: d.length, floor };
  return { sigma: Math.max(1.4826 * mad(d), floor), n: d.length, floor };
}

// Repricings: windows of 1–24 hours whose log-odds move is large against the market's own hourly
// volatility. Scanning many windows finds large-looking moves by chance, so a move counts only above
// sqrt(2 ln M) volatility units, M being the number of windows scanned (the expected largest of M
// standard-normal draws). Overlapping windows keep the strongest. Strength: 0 at that bar, 1 three units above.
export function findRepricings(pts, { now, sigma, windows = POLICY.windows, minCents = POLICY.repricingMinCents } = {}) {
  const P = pts.filter((p) => p.t <= now);
  if (P.length < 12 || !sigma) return { list: [], scanned: 0, threshold: null };
  const L = P.map((p) => logit(p.v));
  let M = 0;
  const cands = [];
  for (let j = 1; j < P.length; j++) {
    for (const w of windows) {
      const i = j - w;
      if (i < 0) continue;
      const hours = (P[j].t - P[i].t) / HOUR;
      if (hours <= 0 || hours > w * 1.5 + 0.01) continue;
      M++;
      const dL = L[j] - L[i];
      const dc = P[j].v - P[i].v;
      if (Math.abs(dc) < minCents) continue;
      cands.push({ i, j, z: Math.abs(dL) / (sigma * Math.sqrt(hours)), dL, dc, hours });
    }
  }
  const thr = Math.sqrt(2 * Math.log(Math.max(2, M)));
  cands.sort((a, b) => b.z - a.z);
  const chosen = [];
  for (const c of cands) {
    if (c.z <= thr) break;
    if (chosen.some((x) => !(c.j <= x.i || c.i >= x.j))) continue;
    chosen.push(c);
    if (chosen.length >= 4) break;
  }
  const list = chosen.map((c) => ({
    a: P[c.i].t, b: P[c.j].t, pA: P[c.i].v, pB: P[c.j].v, dir: Math.sign(c.dL), cents: round(c.dc, 2), hours: round(c.hours, 1),
    z: round(c.z, 2), zExcess: round(c.z - thr, 2), strength: round(ramp(c.z - thr, 0, 3), 3),
  })).sort((x, y) => x.a - y.a);
  return { list, scanned: M, threshold: round(thr, 2) };
}

// ---------------------------------------------------------------- Market state
// From the venue's own status where it has one, otherwise from the price: "decided" when the price
// moved into the near-certain zone through a repricing and has stayed there, or sits there after the
// scheduled event time.
export function marketState({ now, p, pts, meta = {}, repricings = [] }) {
  const out = { p, bits: p == null ? null : round(entropyBits(p), 3), favoured: p == null ? 0 : p >= 50 ? 1 : -1, pFav: p == null ? null : Math.max(p, 100 - p), state: 'open', since: null, reasons: [] };
  if (meta.result) { out.state = 'settled'; out.reasons.push(`The venue reports the result: ${String(meta.result).toUpperCase()}.`); return out; }
  if (meta.status && !['active', 'open', 'initialized'].includes(String(meta.status).toLowerCase())) { out.state = 'closed'; out.reasons.push(`The venue lists this market as ${String(meta.status).toLowerCase()}.`); return out; }
  if (meta.closed) { out.state = 'closed'; out.reasons.push('The venue has closed this market.'); return out; }
  if (meta.resolving) { out.state = 'resolving'; out.reasons.push(`A resolution is under way at the venue (${meta.resolving}).`); return out; }
  if (meta.halted) { out.state = 'halted'; out.reasons.push('The venue is not accepting orders on this market.'); return out; }
  if (p == null) { out.state = 'unpriced'; out.reasons.push('No two-sided quote right now.'); return out; }
  if (out.bits < POLICY.nearCertainBits) {
    const side = p >= 50 ? 1 : -1;
    const inZone = (v) => v != null && entropyBits(v) < POLICY.nearCertainBits && (v >= 50 ? 1 : -1) === side;
    const r = [...repricings].reverse().find((x) => x.dir === side && inZone(x.pB));
    if (r && pts.filter((q) => q.t >= r.b && q.t <= now).every((q) => inZone(q.v))) {
      out.state = 'decided';
      out.since = r.b;
      out.reasons.push(`The price moved from ${fC(r.pA)} to ${fC(r.pB)} and has stayed near certainty since.`);
    } else if (meta.expectedExpiration && meta.expectedExpiration < now) {
      out.state = 'decided';
      out.since = meta.expectedExpiration;
      out.reasons.push('The scheduled event time has passed and the price sits near certainty.');
    } else {
      out.state = 'near-certain';
      out.reasons.push(`The favoured side trades at ${fC(out.pFav)}: at most ${pct((100 - out.pFav) / out.pFav)} to gain on it.`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Scheduled and live windows
// Returns the windows when public information arrives continuously: live games (sports) and the hours
// around a scheduled release or expiration.
export function eventWindows(meta = {}, category) {
  const w = [];
  const sports = category === 'Sports' || category === 'Esports';
  if (sports && meta.gameStart) w.push({ from: meta.gameStart, to: meta.gameStart + 5 * HOUR, kind: 'live', label: 'during the game' });
  if (meta.expectedExpiration) {
    if (sports) w.push({ from: meta.expectedExpiration - 5 * HOUR, to: meta.expectedExpiration, kind: 'live', label: 'during the game' });
    else w.push({ from: meta.expectedExpiration - 6 * HOUR, to: meta.expectedExpiration + HOUR, kind: 'scheduled', label: 'around the scheduled event time' });
  }
  if (meta.strikeDate && !sports) w.push({ from: meta.strikeDate - 6 * HOUR, to: meta.strikeDate + HOUR, kind: 'scheduled', label: 'around the scheduled event time' });
  if (sports && !meta.gameStart && !meta.expectedExpiration && meta.closes) w.push({ from: meta.closes - 6 * HOUR, to: meta.closes, kind: 'live', label: 'in the hours before the scheduled end (likely in-game)' });
  return w;
}

// ---------------------------------------------------------------- Wallets
const wilsonLo = (k, n, z = 1.96) => { const p = k / n; const d = 1 + z * z / n; return Math.max(0, (p + z * z / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d); };
// One wallet against its own history (Polymarket). info: { firstSeen, prevActivity, marketsTraded,
// focusShare, largestOtherUsd } (any may be null). Scales are logarithmic: a day-old wallet is "new", a
// month-old one is not; idle for two weeks is a little unusual, six months fully.
export function walletAtypicality(info, unit) {
  const t = unit.t0;
  const ageDays = info.firstSeen != null ? Math.max(0, (t - info.firstSeen) / DAY) : null;
  const gapDays = info.prevActivity != null ? Math.max(0, (t - info.prevActivity) / DAY) : null;
  const lg = (x) => Math.log10(Math.max(x, 0.01));
  const fresh = ageDays == null ? null : 1 - ramp(lg(ageDays), 0, lg(30));
  const dormant = gapDays == null ? null : ramp(lg(gapDays), lg(14), lg(180));
  const narrow = info.marketsTraded == null ? null : 1 - ramp(lg(Math.max(1, info.marketsTraded)), 0, 1.3);
  const focus = info.focusShare == null ? null : ramp(info.focusShare, 0.5, 0.95);
  const sizeVsOther = info.largestOtherUsd > 0 ? unit.usd / info.largestOtherUsd : null;
  const big = sizeVsOther == null ? null : ramp(lg(sizeVsOther), 0.5, 2);
  // Track record: positions this wallet had closed before the trade (so nothing later leaks in). A wallet
  // that has won clearly more often than chance on many earlier positions is atypical in a different way.
  const rec = info.record && info.record.n ? info.record : null;
  const winLo = rec && rec.n >= 15 ? wilsonLo(rec.wins, rec.n) : null;
  const skilled = winLo == null ? null : ramp(winLo, 0.55, 0.75);
  const parts = [[fresh, 0.3], [dormant, 0.2], [narrow, 0.15], [focus, 0.15], [big, 0.2], [skilled, 0.15]].filter(([v]) => v != null);
  const known = sum(parts.map(([, w]) => w));
  return {
    ageDays: round(ageDays, 1), gapDays: round(gapDays, 1), marketsTraded: info.marketsTraded ?? null, focusShare: round(info.focusShare, 3), sizeVsOther: round(sizeVsOther, 1),
    allTimePnl: info.allTimePnl ?? null, fresh: round(fresh, 2), dormant: round(dormant, 2), narrow: round(narrow, 2), focus: round(focus, 2), big: round(big, 2),
    record: rec ? { n: rec.n, wins: rec.wins, winRate: round(rec.wins / rec.n, 3), winLo: round(winLo, 3), pnl: round(rec.pnl, 2), roi: rec.cost > 0 ? round(rec.pnl / rec.cost, 3) : null, truncated: !!rec.truncated } : null, skilled: round(skilled, 2),
    score: known ? round(sum(parts.map(([v, w]) => v * w)) / known, 3) : null, coverage: round(known, 2),
  };
}

// ---------------------------------------------------------------- Units, baselines, books
function unitsBy(orders, keyFn) {
  const m = new Map();
  for (const o of orders) {
    const k = keyFn(o);
    let u = m.get(k);
    if (!u) { u = { key: k, wallet: o.wallet, dir: o.dir, gain: 0, usd: 0, shares: 0, orders: [], tw: 0 }; m.set(k, u); }
    u.gain += o.gain;
    u.usd += o.usd;
    u.shares += o.shares;
    u.orders.push(o);
    u.tw += o.t * Math.max(o.gain, 1e-9);
  }
  for (const u of m.values()) {
    const wsum = sum(u.orders.map((o) => Math.max(o.gain, 1e-9)));
    u.tw = u.tw / wsum;
    u.vwap = u.shares > 0 ? (u.usd / u.shares) * 100 : null;
    u.t0 = u.orders[0].t;
    u.t1 = u.orders[u.orders.length - 1].t;
  }
  return [...m.values()];
}

export function bookDepthUsd(book, within = 5) {
  if (!book) return null;
  const near = (side) => {
    const best = side && side[0] ? side[0].price : null;
    if (best == null) return 0;
    return sum(side.filter((l) => Math.abs(l.price - best) <= within).map((l) => (l.size * l.price) / 100));
  };
  return round(near(book.bids) + near(book.asks), 2);
}
const spreadOf = (row, book) => {
  if (row && row.bid != null && row.ask != null) return row.ask - row.bid;
  if (book && book.bids && book.asks && book.bids[0] && book.asks[0]) return book.asks[0].price - book.bids[0].price;
  return null;
};

// Rank of x in a sorted population (0–1), or null when the population is too small to rank against.
export function popRank(sorted, x) {
  if (!sorted || sorted.length < 50 || x == null || !Number.isFinite(x)) return null;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= x) lo = m + 1; else hi = m; }
  return lo / sorted.length;
}

// ---------------------------------------------------------------- Examining one window of positioning
function examine(ctx, spec) {
  const { orders, unitKey, venue, pts, sigma, now, N } = ctx;
  const { kind, f0, f1, repricing } = spec;
  const len = f1 - f0;
  const exclTo = repricing ? Math.min(now, repricing.b + POLICY.reactionHours * HOUR) : f1;
  const focus = orders.filter((o) => o.t >= f0 && o.t < f1);
  // Earlier windows of the same length (and later ones, after the reaction period) are the comparison.
  const buckets = [];
  for (let k = 1; f0 - k * len >= ctx.dataStart - 60e3; k++) buckets.push([f0 - k * len, f0 - (k - 1) * len]);
  for (let s = exclTo; s + len <= now; s += len) buckets.push([s, s + len]);
  const base = { gains: [], tot: { 1: [], '-1': [] }, neff: { 1: [], '-1': [] }, units: 0, orders: 0 };
  for (const [a, b] of buckets) {
    const list = orders.filter((o) => o.t >= a && o.t < b);
    base.orders += list.length;
    for (const d of [1, -1]) {
      const us = unitsBy(list.filter((o) => o.dir === d), unitKey);
      base.units += us.length;
      for (const u of us) base.gains.push(u.gain);
      base.tot[d].push(sum(us.map((u) => u.gain)));
      if (us.length) base.neff[d].push(effectiveN(us.map((u) => u.gain)));
    }
  }
  const tail = tailModel(base.gains);
  const dirs = kind === 'retro' ? [spec.dir] : [1, -1];
  const per = dirs.map((d) => {
    const us = unitsBy(focus.filter((o) => o.dir === d), unitKey).sort((a, b) => b.gain - a.gain);
    return { d, units: us, total: sum(us.map((u) => u.gain)) };
  });
  const draws = Math.max(1, per.reduce((n, x) => n + x.units.length, 0));
  for (const x of per) x.surprise = x.units.length ? maxSurprise(tail, x.units[0].gain, draws) : 0;
  const pick = per.reduce((a, b) => (b.surprise > a.surprise ? b : a));
  const d = pick.d;
  const top = pick.units[0] || null;
  const out = {
    kind, d, focus: [f0, f1], repricing: repricing || null, empty: !top, total: round(pick.total, 2), draws,
    baseline: { windows: buckets.length, units: base.units, orders: base.orders, tailWeak: !!tail.weak },
    lines: {}, fp: {}, anomaly: 0, fpRisk: 0, corroboration: 0, top: null, units: [], needs: { wallets: [] },
  };
  if (!top) {
    out.lines.size = line('size', 0, `No ${kind === 'retro' ? `${sideName(N, d)} positions in the ${POLICY.focusHours} hours before the move` : 'positions in this window'}.`);
    return out;
  }
  // Size: rarity of the largest position, and whether its potential payout matters economically.
  let baseMax = 0;
  for (const g of base.gains) if (g > baseMax) baseMax = g;
  const above = base.gains.filter((g) => g >= top.gain).length;
  const sizeS = ramp(pick.surprise, 1, 4);
  // Economic weight: the geometric mean of cash at risk and potential gain, so neither a $50,000 buy at 99¢
  // (gain $500) nor a $20 lottery ticket at 1¢ (gain $2,000) counts as a large stake.
  const stake = Math.sqrt(Math.max(top.usd, 0) * Math.max(top.gain, 0));
  const econ = ramp(Math.log10(Math.max(stake, 1)), Math.log10(POLICY.econLo), Math.log10(POLICY.econHi));
  const who = venue === 'polymarket' ? 'one wallet' : top.orders.length > 1 ? `${top.orders.length} orders` : 'one order';
  const cmp = !base.gains.length ? 'There are no earlier positions to compare it with.'
    : top.gain > baseMax ? `That is ${fX(top.gain / Math.max(baseMax, 1e-9))} the largest of ${plural(base.gains.length, 'earlier position')} in comparable windows.`
      : `Only ${plural(above, 'earlier position')} of ${base.gains.length.toLocaleString('en-US')} in comparable windows paid as much.`;
  out.lines.size = line('size', sizeS * econ,
    `Largest ${sideName(N, d)} position${kind === 'retro' ? ` in the ${POLICY.focusHours} h before the move` : ''}: ${fUsd(top.usd)} from ${who} at ${fC(top.vwap)}, paying ${fUsd(top.shares)} if ${sideName(N, d)} (potential gain ${fUsd(top.gain)}). ${cmp}`,
    { value: round(top.gain, 2), rarity: round(pick.surprise, 2), comparisons: draws, econ: round(econ, 2), stake: round(stake, 2), compare: cmp, largestEarlier: round(baseMax, 2) });
  // Flow: the side's total potential payout against the same side in comparable windows.
  const tots = base.tot[d];
  const medTot = tots.length ? median(tots) : null;
  const flowRatio = medTot > 0 ? pick.total / medTot : pick.total > 0 ? Infinity : 0;
  out.lines.flow = tots.length >= 2
    ? line('flow', ramp(Math.log2(Math.min(flowRatio, 1e6)), 1, 3.5), `${sideName(N, d)} buying in the window could pay ${fUsd(pick.total)} in potential gains, ${Number.isFinite(flowRatio) ? fX(flowRatio) : 'far above'} the median of ${plural(tots.length, 'comparable window')} (${fUsd(medTot)}).`, { value: Number.isFinite(flowRatio) ? round(flowRatio, 2) : null })
    : unavailable('flow', 'Not enough earlier windows to compare flow with.');
  // Concentration: effective number of traders on the flagged side, against usual.
  const nf = effectiveN(pick.units.map((u) => u.gain));
  const nb = base.neff[d].length >= 2 ? median(base.neff[d]) : null;
  const topShare = pick.total > 0 ? top.gain / pick.total : 0;
  const unitWord = venue === 'polymarket' ? 'wallet' : 'order';
  out.lines.concentration = nb != null
    ? line('concentration', ramp(Math.log2(nb / Math.max(nf, 1)), 0, 3) * (venue === 'polymarket' ? 1 : 0.6),
      `The largest ${unitWord} is ${pct(topShare)} of ${sideName(N, d)} buying; the effective number of ${unitWord}s is ${nf.toFixed(1)} against a usual ${nb.toFixed(1)}.${venue === 'kalshi' ? ' Kalshi’s tape has no account identifiers, so separate orders may be one trader (weaker evidence).' : ''}`,
      { value: round(nf, 2), usual: round(nb, 2), topShare: round(topShare, 3) })
    : unavailable('concentration', 'Not enough earlier windows to know the usual number of traders.');
  // Lead (retrospective only): positions clearly before a large move, most of which came after them.
  if (kind === 'retro') {
    const p1 = priceAt(pts, top.tw + HOUR) ?? priceAt(pts, top.tw);
    const move = repricing.pB - repricing.pA;
    const drift = p1 == null || !move ? 0 : clamp01((d * (repricing.pB - p1)) / Math.abs(move));
    const leadHours = Math.max(0, (repricing.a - top.tw) / HOUR);
    // A move that has since reversed is weaker evidence that the positions knew something.
    const pNow = priceAt(pts, now);
    const held = pNow == null || !move ? 1 : clamp01((d * (pNow - repricing.pA)) / Math.abs(move));
    const lead = repricing.strength * drift * (0.5 + 0.5 * ramp(leadHours, 0, 3)) * Math.sqrt(held);
    out.lines.lead = line('lead', lead,
      `The position was built about ${fH(leadHours)} before the price moved from ${fC(repricing.pA)} to ${fC(repricing.pB)} over ${fH(repricing.hours)} (${round(repricing.z, 1)}× this market’s usual swing for that span); ${pct(drift)} of the move came after the position’s own hour${held < 0.8 ? `, and only ${pct(held)} of it has held since` : ''}.`,
      { value: round(leadHours, 1), drift: round(drift, 3), held: round(held, 3) });
  } else {
    out.lines.lead = unavailable('lead', 'No repricing after these positions yet, so it’s too early to see whether the price follows.');
  }
  // Wallets (Polymarket): profiles of the largest contributors, when fetched.
  const trait = [];
  if (venue === 'polymarket') {
    for (const u of pick.units.slice(0, 3)) {
      if (!u.wallet) continue;
      const info = ctx.wallets.get(u.wallet);
      if (!info || info.error) { if (!info && pick.total > 0 && u.gain / pick.total >= 0.1) out.needs.wallets.push({ wallet: u.wallet, t0: u.t0 }); continue; }
      trait.push({ u, share: pick.total > 0 ? u.gain / pick.total : 0, ...walletAtypicality(info, u) });
    }
    if (trait.length) {
      const best = trait.reduce((a, b) => ((b.score || 0) * Math.min(1, b.share / 0.5) > (a.score || 0) * Math.min(1, a.share / 0.5) ? b : a));
      out.lines.wallet = line('wallet', (best.score || 0) * Math.min(1, best.share / 0.5), walletText(best), { wallet: best.u.wallet });
      const freshOnes = trait.filter((t) => t.ageDays != null && t.ageDays <= 7).sort((a, b) => a.u.t0 - b.u.t0);
      let group = [];
      for (let i = 0; i < freshOnes.length; i++) {
        const g = freshOnes.filter((x) => Math.abs(x.u.t0 - freshOnes[i].u.t0) <= 2 * HOUR);
        if (g.length > group.length) group = g;
      }
      const gShare = sum(group.map((x) => x.share));
      out.lines.cluster = group.length >= 2
        ? line('cluster', ramp(group.length, 1, 3) * Math.min(1, gShare / 0.5), `${group.length} wallets first seen within the past week started buying ${sideName(N, d)} within two hours of each other (${pct(gShare)} of the side’s buying). That is a timing pattern only; DIINE doesn’t know who controls them.`, { value: group.length })
        : line('cluster', 0, trait.length > 1 ? 'The largest buyers don’t look like a co-timed group of new wallets.' : 'Only one large buyer was profiled.');
    } else {
      out.lines.wallet = unavailable('wallet', out.needs.wallets.length ? 'The wallets behind the largest positions haven’t been profiled yet.' : 'No wallet addresses on these trades.');
      out.lines.cluster = unavailable('cluster', 'Needs wallet profiles.');
    }
  } else {
    out.lines.wallet = unavailable('wallet', 'Kalshi’s public trades carry no account identifiers.');
    out.lines.cluster = unavailable('cluster', 'Kalshi’s public trades carry no account identifiers.');
  }
  // ---- Ordinary explanations (false-positive risk)
  const fav = top.vwap;
  out.fp.favourite = line('favourite', ramp(fav, 85, 97), fav >= 85 ? `${sideName(N, d)} was bought at ${fC(fav)}: at most ${pct((100 - fav) / fav)} to gain, typical of collecting yield on a near-certain outcome.` : `${sideName(N, d)} was bought at ${fC(fav)}, not a near-certain price.`);
  const pBefore = priceAt(pts, top.t0 - 24 * HOUR);
  const pAt = priceAt(pts, top.t0);
  let trendZ = null;
  if (pBefore != null && pAt != null) trendZ = (d * (logit(pAt) - logit(pBefore))) / (sigma * Math.sqrt(24));
  out.fp.priorTrend = trendZ == null ? unavailable('priorTrend', 'Not enough price history before the positions.')
    : line('priorTrend', 0.7 * ramp(trendZ, 1, 3), trendZ >= 1 ? `The price was already moving toward ${sideName(N, d)} in the 24 h before (${fC(pBefore)} → ${fC(pAt)}), so the buying may have followed the trend.` : `No trend toward ${sideName(N, d)} beforehand (${fC(pBefore)} → ${fC(pAt)} over the previous 24 h).`, { value: round(trendZ, 2) });
  out.fp.broad = nb != null && pick.units.length >= 3
    ? line('broad', 0.6 * ramp(Math.log2(nf / nb), 0, 2), nf > nb ? `${plural(pick.units.length, unitWord)} bought ${sideName(N, d)}, an effective ${nf.toFixed(1)} against a usual ${nb.toFixed(1)}: a widely shared view.` : `Buying was not broader than usual (${nf.toFixed(1)} effective ${unitWord}s against ${nb.toFixed(1)}).`)
    : line('broad', 0, `Few ${unitWord}s bought ${sideName(N, d)} in the window.`);
  // The other venue: did the matching market move the same way before these positions?
  if (ctx.pair && ctx.pair.pts && ctx.pair.pts.length >= 12) {
    const o = ctx.pair;
    const s = logitSigma(o.pts).sigma || 0.05;
    const a0 = priceAt(o.pts, top.t0 - 6 * HOUR);
    const a1 = priceAt(o.pts, top.t0);
    const zo = a0 != null && a1 != null ? (d * (logit(a1) - logit(a0))) / (s * Math.sqrt(6)) : null;
    const w = o.status === 'verified' ? 1 : 0.6;
    out.fp.otherVenueFirst = zo == null ? unavailable('otherVenueFirst', `${o.venueName}’s matching market has no prices for that time.`)
      : line('otherVenueFirst', w * ramp(zo, 1.5, 3.5), zo >= 1.5 ? `${o.venueName}’s matching market had already moved toward ${sideName(N, d)} in the 6 h before (${fC(a0)} → ${fC(a1)}), so the buying may have followed a public price.` : `${o.venueName}’s matching market hadn’t moved first (${fC(a0)} → ${fC(a1)} in the 6 h before).${o.status === 'verified' ? '' : ' The pair is suggested from titles, not verified.'}`, { value: round(zo, 2) });
  } else {
    out.fp.otherVenueFirst = unavailable('otherVenueFirst', ctx.pair ? 'The matching market’s price history wasn’t fetched in this scan.' : 'No matching market on the other venue to check against.');
  }
  const ev = ctx.windows.find((w) => top.t1 >= w.from && top.t0 <= w.to);
  out.fp.scheduled = ev ? line('scheduled', ev.kind === 'live' ? 0.85 : 0.5, `The positions came ${ev.label}, when public information arrives continuously.`) : line('scheduled', 0, ctx.windows.length ? 'Not during a live game or around a scheduled release.' : 'No live or scheduled event window known for this market.');
  out.fp.newsFirst = newsLine(ctx, top, N, d);
  if (venue === 'polymarket' && top.wallet) {
    const s = ctx.sides.get(top.wallet);
    const tsd = s && s.y + s.n > 0 ? 1 - Math.abs(s.y - s.n) / (s.y + s.n) : 0;
    out.fp.twoSided = line('twoSided', ramp(tsd, 0.3, 0.8) * Math.min(1, topShare / 0.5), tsd >= 0.3 ? `The largest wallet bought both sides here over 7 days (${pct(s.y / (s.y + s.n))} of its potential gains on ${N.yes}), which looks like market making or arbitrage.` : 'The largest wallet traded one side only.');
  } else out.fp.twoSided = unavailable('twoSided', venue === 'kalshi' ? 'Needs account identifiers.' : 'No wallet on the largest position.');
  out.fp.thin = ctx.thin;
  if (venue === 'kalshi') {
    const blocks = top.orders.filter((o) => o.block).length;
    out.fp.block = line('block', blocks ? 0.4 : 0, blocks ? 'The largest position includes a negotiated block trade, which is large by design and doesn’t go through the order book.' : 'Not a block trade.');
  }
  // ---- Combine
  const L = out.lines;
  const cw = POLICY.corroboration;
  out.corroboration = round(noisyOr([(L.lead.strength || 0) * cw.lead, (L.wallet.strength || 0) * cw.wallet, (L.cluster.strength || 0) * cw.cluster, (L.concentration.strength || 0) * cw.concentration, (L.flow.strength || 0) * cw.flow]), 3);
  out.anomaly = Math.round(100 * (L.size.strength || 0) * (POLICY.sizeOnlyShare + (1 - POLICY.sizeOnlyShare) * out.corroboration));
  out.fpRisk = round(noisyOr(Object.values(out.fp).map((f) => f.strength || 0)), 3);
  out.top = unitView(top, d, pick.total, trait.find((x) => x.u === top));
  out.units = pick.units.slice(0, 6).map((u) => unitView(u, d, pick.total, trait.find((x) => x.u === u)));
  if (out.anomaly < 15) out.needs.wallets = [];
  return out;
}

const hhmm = (t) => new Date(t).toISOString().slice(11, 16);
const dayHm = (t) => `${new Date(t).toISOString().slice(5, 10).replace('-', '/')} ${hhmm(t)} UTC`;
function newsLine(ctx, top, N, d) {
  const cov = ctx.news;
  if (!cov) return unavailable('newsFirst', 'News coverage is checked for candidate findings only; it wasn’t checked here.');
  if (cov.error) return unavailable('newsFirst', `News coverage couldn’t be checked (${cov.error}).`);
  if (!cov.query) return unavailable('newsFirst', cov.skipped || 'Too few distinctive words in the title to search news.');
  const tm = timingAt(cov, top.t0);
  const kw = cov.terms.join(', ');
  if (!tm) return unavailable('newsFirst', 'News coverage couldn’t be checked.');
  if (tm.strength > 0) {
    const f = tm.first;
    return line('newsFirst', tm.strength, `News matching “${kw}” picked up in the 12 h before the positions: ${tm.recent} articles against about ${tm.expected} expected, the first seen ${dayHm(f.t)}${f.domain ? ` (${f.domain})` : ''}. The buying may have followed public news.`, { value: tm.spike, articles: tm.examples });
  }
  const lead = tm.firstAfter && tm.firstAfter.t > top.t0 ? ` The first matching article afterwards was seen ${fH((tm.firstAfter.t - top.t0) / HOUR)} after the positions began${tm.firstAfter.domain ? ` (${tm.firstAfter.domain})` : ''}.` : '';
  return line('newsFirst', 0, `No unusual news matching “${kw}” in the 12 h before the positions (${tm.recent} articles, about ${tm.expected} expected).${lead}`, { value: tm.spike, articles: tm.firstAfter ? [tm.firstAfter] : [] });
}

function unitView(u, d, total, trait) {
  return {
    key: u.key, wallet: u.wallet || null, dir: d, usd: round(u.usd, 2), shares: round(u.shares, 2), gain: round(u.gain, 2), vwap: round(u.vwap, 2),
    share: total > 0 ? round(u.gain / total, 3) : null, t0: u.t0, t1: u.t1, tw: Math.round(u.tw), orders: u.orders.length,
    tx: (u.orders.find((o) => o.tx) || {}).tx || null,
    fills: u.orders.slice(-5).map((o) => ({ t: o.t, usd: round(o.usd, 2), vwap: round(o.vwap, 2), tx: o.tx || null })),
    profile: trait ? { ageDays: trait.ageDays, gapDays: trait.gapDays, marketsTraded: trait.marketsTraded, focusShare: trait.focusShare, sizeVsOther: trait.sizeVsOther, allTimePnl: trait.allTimePnl, record: trait.record || null, score: trait.score } : null,
  };
}

function walletText(t) {
  const bits = [];
  if (t.ageDays != null) bits.push(t.ageDays < 1 ? 'first seen less than a day before' : `first seen ${Math.round(t.ageDays)} days before`);
  if (t.gapDays != null && t.gapDays >= 14) bits.push(`idle for ${Math.round(t.gapDays)} days before this`);
  if (t.marketsTraded != null) bits.push(`${plural(t.marketsTraded, 'market')} traded in total`);
  if (t.focusShare != null) bits.push(`${pct(t.focusShare)} of its last 30 days of trading here`);
  if (t.sizeVsOther != null) bits.push(`this position is ${fX(t.sizeVsOther)} its largest trade elsewhere`);
  if (t.record && t.record.n >= 5) bits.push(`won ${t.record.wins} of ${t.record.n} positions it had closed before${t.record.n >= 15 && t.record.winLo >= 0.55 ? ' (clearly better than chance)' : ''}`);
  return `Largest wallet (${pct(t.share)} of the side’s buying): ${bits.join('; ') || 'little history available'}.`;
}

const line = (key, strength, text, extra = {}) => ({ key, label: LINE_INFO[key].label, kind: LINE_INFO[key].kind, available: true, strength: round(clamp01(strength), 3), text, ...extra });
const unavailable = (key, text) => ({ key, label: LINE_INFO[key].label, kind: LINE_INFO[key].kind, available: false, strength: null, text });
const sideName = (N, d) => (d > 0 ? N.yes : N.no);

// ---------------------------------------------------------------- Dimensions
export function qualityOf({ row, book, orders, venue, population }) {
  const spread = spreadOf(row, book);
  const depth = bookDepthUsd(book, 5);
  const traders = venue === 'polymarket' ? new Set(orders.map((o) => o.wallet).filter(Boolean)).size : orders.length;
  const pop = population || {};
  const parts = [];
  const add = (label, value, display, ranked, fallback, invert = false) => {
    if (value == null || !Number.isFinite(value)) return;
    const r = popRank(ranked, value);
    const score = r != null ? (invert ? 1 - r : r) : fallback(value);
    parts.push({ label, display, score: round(clamp01(score), 3), basis: r != null ? `ranks against ${ranked.length.toLocaleString('en-US')} markets DIINE scanned recently` : 'fixed scale until enough markets have been scanned' });
  };
  add('Liquidity near the price', depth, `${fUsd(depth)} within 5¢`, pop.depth, (x) => ramp(Math.log10(x + 1), 2.3, 4.7));
  add('Spread', spread, fC(spread), pop.spread, (x) => 1 - ramp(x, 1, 10), true);
  add('24-hour volume', row && row.usd24, fUsd(row && row.usd24), pop.usd24, (x) => ramp(Math.log10(x + 1), 3, 6));
  add(venue === 'polymarket' ? 'Distinct traders, 7 days' : 'Trades, 7 days', traders, traders.toLocaleString('en-US'), venue === 'polymarket' ? pop.traders : pop.trades, (x) => ramp(Math.log10(x + 1), 1, 3));
  const value = parts.length ? sum(parts.map((p) => p.score)) / parts.length : null;
  return { value: value == null ? null : Math.round(value * 100), parts, raw: { spread, depth, traders } };
}

export function reliabilityOf({ venue, now, trades, truncated, pts, opens, baselineUnits, errors, needIds, profiledShare }) {
  const parts = [];
  const span = 7 * DAY;
  const life = opens ? Math.max(HOUR, Math.min(span, now - opens)) : span;
  let oldest = null;
  for (const t of trades || []) if (oldest == null || t.t < oldest) oldest = t.t;
  const cov = oldest == null ? 0 : Math.min(1, (now - oldest) / life);
  parts.push({ label: 'Trade history', score: round(ramp(cov, 0.2, 0.9) * (truncated ? 0.8 : 1), 3), display: trades ? `${trades.length.toLocaleString('en-US')} trades over ${fH((now - (oldest ?? now)) / HOUR)}${truncated ? ' (cut at the fetch limit)' : ''}` : 'not available' });
  parts.push({ label: 'Comparison sample', score: round(ramp(Math.log10((baselineUnits || 0) + 1), 1, 2.5), 3), display: `${(baselineUnits || 0).toLocaleString('en-US')} earlier positions` });
  const expect = Math.max(1, Math.min(168, life / HOUR));
  parts.push({ label: 'Price history', score: round(ramp(pts.length / expect, 0.3, 0.9), 3), display: `${pts.length} hourly prices` });
  if (venue === 'kalshi') parts.push({ label: 'Trader identity', score: 0.6, display: 'Kalshi’s public tape has no account identifiers' });
  else parts.push({ label: 'Trader identity', score: round(needIds ? 0.5 + 0.5 * (profiledShare || 0) : 1, 3), display: needIds ? `${pct(profiledShare || 0)} of the flagged buying from profiled wallets` : 'public wallet addresses on every trade' });
  parts.push({ label: 'Source errors', score: errors && errors.length ? 0.5 : 1, display: errors && errors.length ? errors.join('; ') : 'none' });
  return { value: Math.round(100 * geoMean(parts.map((p) => p.score))), parts };
}

const halfLife = (ageMs, hours) => Math.pow(0.5, Math.max(0, ageMs) / (hours * HOUR));

// ---------------------------------------------------------------- The analysis
// data: { venue, now, trades, truncated, points, book, row, meta, wallets, pair: { pts, status, venueName,
// row } | null, population, names: { yes, no }, category, errors }
export function analyzeMarket(data) {
  const { venue, now, trades, truncated = false, points, book = null, row = null, meta = {}, wallets = new Map(), pair = null, population = null, errors = [] } = data;
  const N = { yes: (data.names && data.names.yes) || (row && row.yes) || 'Yes', no: (data.names && data.names.no) || (row && row.no) || 'No' };
  const category = data.category || (row && row.category) || null;
  const pts = pricePath(points).filter((p) => p.t <= now);
  const orders = trades ? toOrders(trades.filter((t) => t.t <= now), venue) : [];
  const mid = row && row.mid != null ? row.mid : pts.length ? pts[pts.length - 1].v : null;
  const sig = logitSigma(pts);
  const sigma = sig.sigma || sig.floor || 0.05;
  const rep = findRepricings(pts, { now, sigma: sig.sigma });
  const state = marketState({ now, p: mid, pts, meta, repricings: rep.list });
  const oldest = orders.length ? orders[0].t : now;
  const dataStart = truncated ? oldest : Math.max(now - 7 * DAY, meta.opens || 0);
  const sides = new Map();
  if (venue === 'polymarket') for (const o of orders) { if (!o.wallet) continue; const s = sides.get(o.wallet) || { y: 0, n: 0 }; if (o.dir > 0) s.y += o.gain; else s.n += o.gain; sides.set(o.wallet, s); }
  const spread = spreadOf(row, book);
  const depth = bookDepthUsd(book, 5);
  const pop = population || {};
  const sr = popRank(pop.spread, spread);
  const dr = popRank(pop.depth, depth);
  const thinS = Math.max(spread == null ? 0 : sr != null ? ramp(sr, 0.75, 0.98) : ramp(spread, 3, 10), depth == null ? 0 : dr != null ? ramp(1 - dr, 0.75, 0.98) : 1 - ramp(Math.log10(depth + 1), 2.3, 3.3));
  const thin = spread == null && depth == null ? unavailable('thin', 'No order book or quote to judge depth.')
    : line('thin', 0.5 * thinS, thinS > 0.3 ? `The book is thin (${spread != null ? `${fC(spread)} spread` : 'spread unknown'}${depth != null ? `, ${fUsd(depth)} within 5¢ of the price` : ''}), so prices here move on small orders.` : `The book is not unusually thin (${spread != null ? `${fC(spread)} spread` : ''}${depth != null ? `${spread != null ? ', ' : ''}${fUsd(depth)} within 5¢` : ''}).`);
  const ctx = {
    venue, now, orders, pts, sigma, N, wallets, dataStart, sides, thin,
    unitKey: venue === 'polymarket' ? (o) => `${o.wallet || o.id}|${o.dir}` : (o) => `${o.t}|${o.dir}|${o.id}`,
    pair: pair && pair.pts ? { ...pair, pts: pricePath(pair.pts) } : pair,
    windows: eventWindows({ ...meta, closes: meta.closes ?? (row && row.closes) }, category),
    news: data.news || null,
  };
  // Retrospective: positioning before the strongest recent repricings.
  const recent = rep.list.filter((r) => r.b >= now - POLICY.retroLookbackHours * HOUR).sort((a, b) => b.strength - a.strength).slice(0, 2);
  const retros = recent.map((r) => examine(ctx, { kind: 'retro', f0: r.a - POLICY.focusHours * HOUR, f1: r.a, dir: r.dir, repricing: r }));
  const retro = retros.length ? retros.reduce((a, b) => (b.anomaly * (1 - b.fpRisk) > a.anomaly * (1 - a.fpRisk) ? b : a)) : null;
  // Live: positioning since the last repricing settled (never in a market whose outcome is evident).
  const last = rep.list.length ? rep.list.reduce((a, b) => (b.b > a.b ? b : a)) : null;
  const liveStart = Math.max(now - POLICY.focusHours * HOUR, last ? last.b + POLICY.liveSettleHours * HOUR : -Infinity);
  const closedish = ['settled', 'closed', 'resolving', 'halted', 'decided'].includes(state.state);
  const live = !closedish && now - liveStart >= POLICY.liveMinHours * HOUR ? examine(ctx, { kind: 'live', f0: liveStart, f1: now + 1, dir: null }) : null;

  // Reliability needs to know whether trader identities matter for the leading evidence.
  const lead = [retro, live].filter(Boolean).reduce((a, b) => (!a || b.anomaly > a.anomaly ? b : a), null);
  const profiledShare = lead && lead.units.length ? sum(lead.units.filter((u) => u.profile).map((u) => u.share || 0)) : 0;
  const reliability = reliabilityOf({ venue, now, trades, truncated, pts, opens: meta.opens, baselineUnits: lead ? lead.baseline.units : 0, errors, needIds: !!(lead && lead.anomaly >= 15), profiledShare });
  const quality = qualityOf({ row, book, orders, venue, population });
  const rel = reliability.value / 100;

  const isSus = (ex) => !!ex && !ex.empty && ex.anomaly >= POLICY.suspiciousAnomaly && ex.fpRisk <= POLICY.suspiciousFpMax && rel >= POLICY.minReliability && (ex.kind === 'live' || (ex.lines.lead.strength || 0) >= POLICY.minLead);
  const prio = (ex) => ex.anomaly * (1 - ex.fpRisk);
  // Unusual positioning that an ordinary explanation accounts for.
  const isExplained = (ex) => !!ex && !ex.empty && ex.anomaly >= POLICY.suspiciousAnomaly && ex.fpRisk > POLICY.suspiciousFpMax;
  const isUnusual = (ex) => !!ex && !ex.empty && ex.anomaly >= POLICY.suspiciousAnomaly;
  const explainedBy = (ex) => Object.values(ex.fp).filter((f) => f.available).sort((a, b) => (b.strength || 0) - (a.strength || 0))[0];
  let cls;
  let pattern;
  let pick = null;
  if (!orders.length && pts.length < 12) { cls = 'insufficient'; pattern = 'none'; }
  else if (isSus(live) && (!isSus(retro) || prio(live) >= prio(retro))) { cls = 'suspicious'; pattern = 'unusual-positioning'; pick = live; }
  else if (isSus(retro)) { cls = 'suspicious'; pattern = 'ahead-of-repricing'; pick = retro; }
  else if (['settled', 'closed', 'resolving', 'halted'].includes(state.state)) { cls = 'resolved'; pattern = 'venue-resolving'; pick = retro; }
  else if (isExplained(retro) || isExplained(live)) {
    pick = isExplained(retro) && (!isExplained(live) || retro.anomaly >= live.anomaly) ? retro : live;
    pattern = 'explained';
    cls = INFORMATIONAL.has(explainedBy(pick).key) ? 'public-info' : 'ordinary';
  }
  else if (isUnusual(retro) || isUnusual(live)) {
    // Unusual positioning that didn't clearly lead a lasting move, or rests on too little data.
    pick = isUnusual(retro) && (!isUnusual(live) || retro.anomaly >= live.anomaly) ? retro : live;
    cls = 'ordinary';
    pattern = 'unconfirmed';
  }
  else if (rel < POLICY.minReliability && !retro) { cls = 'insufficient'; pattern = 'none'; pick = live; }
  else if (state.state === 'decided') { cls = 'public-info'; pattern = 'outcome-known'; pick = retro; }
  else if (retro && retro.repricing.strength >= 0.2) {
    // A repricing with ordinary positioning before it is attributed to public information only when
    // something public points that way, or the move was large in a market liquid enough to trust its price.
    const pv = publicSignals(ctx, retro, state, row);
    const outside = noisyOr(pv.items.filter((i) => i.key !== 'quiet').map((i) => i.strength));
    pick = retro;
    if (outside >= 0.2 || (retro.repricing.strength >= 0.5 && (quality.value ?? 0) >= 30)) { cls = 'public-info'; pattern = 'repricing-public'; }
    else { cls = 'ordinary'; pattern = 'none'; }
  }
  else { cls = 'ordinary'; pattern = 'none'; pick = live || retro; }

  // Public signals behind a repricing, for the "public information" explanation.
  const publicView = pick && pick.kind === 'retro' && cls === 'public-info' && pattern !== 'explained' ? publicSignals(ctx, pick, state, row) : null;
  const anomaly = pick ? pick.anomaly : 0;
  // False-positive risk describes a flagged pattern, so it is reported only where positioning was unusual.
  const fpRisk = pick && !pick.empty && (cls === 'suspicious' || pattern === 'explained') ? pick.fpRisk : null;
  const freshness = pick && cls === 'suspicious'
    ? Math.round(100 * (pick.kind === 'live' ? halfLife(now - pick.top.t1, POLICY.halfLifeHours.live) : halfLife(now - pick.repricing.b, POLICY.halfLifeHours.retro)))
    : pick && pick.kind === 'retro' && cls === 'public-info' ? Math.round(100 * halfLife(now - pick.repricing.b, POLICY.halfLifeHours.retro)) : null;
  let confidence = null;
  if (cls === 'suspicious') confidence = Math.round(100 * Math.sqrt(rel * (1 - fpRisk)));
  else if (cls === 'public-info' && publicView) confidence = Math.round(100 * Math.sqrt(rel * publicView.strength));
  else if (pattern === 'explained') confidence = Math.round(100 * Math.sqrt(rel * fpRisk));
  const q = (quality.value ?? 50) / 100;
  const f = (freshness ?? 50) / 100;
  const priority = cls === 'suspicious' ? Math.round(anomaly * (1 - fpRisk) * Math.sqrt(rel) * (0.5 + 0.5 * q) * (0.5 + 0.5 * f))
    : cls === 'public-info' && pick && pick.repricing ? Math.round(100 * pick.repricing.strength * (publicView ? publicView.strength : 0.5) * (0.5 + 0.5 * q) * (0.5 + 0.5 * f)) : 0;
  const direction = pick && !pick.empty ? pick.d : 0;
  // Yes price just before the flagged positions began (retrospective: before the repricing).
  const priceBefore = pick && !pick.empty ? (pick.kind === 'retro' ? pick.repricing.pA : priceAt(pts, pick.top.t0 - 60e3)) : null;
  const text = describe({ cls, pattern, pick, state, N, venue, publicView, now, mid, row, book, priceBefore, rel });
  return {
    model: MODEL_VERSION, venue, now, cls, classLabel: CLASSES[cls].label, pattern, patternLabel: PATTERNS[pattern], direction,
    side: direction ? sideName(N, direction) : null, names: N,
    dims: {
      anomaly, fpRisk: fpRisk == null ? null : Math.round(fpRisk * 100), reliability: reliability.value, quality: quality.value, freshness, confidence,
      grade: confidence == null ? null : confidence >= 65 ? 'High' : confidence >= 40 ? 'Medium' : 'Low', priority,
    },
    parts: { reliability: reliability.parts, quality: quality.parts },
    state, repricings: rep.list, repricingThreshold: rep.threshold, sigmaLogit: round(sigma, 4),
    retro: retro ? slim(retro) : null, live: live ? slim(live) : null, pick: pick ? pick.kind : null,
    publicSignals: publicView, ...text,
    needs: {
      wallets: [...new Map([...(retro ? retro.needs.wallets : []), ...(live ? live.needs.wallets : [])].map((w) => [w.wallet, w])).values()].slice(0, 4),
      pair: !!(pair && !pair.pts && ((pick && pick.anomaly >= 20) || (retro && retro.repricing.strength >= 0.2))),
    },
    focusTimes: pick && !pick.empty ? { from: pick.focus[0], to: pick.focus[1], top: [pick.top.t0, pick.top.t1] } : null,
    news: data.news ? (data.news.error ? { error: data.news.error } : { terms: data.news.terms, query: data.news.query, skipped: data.news.skipped || null, from: data.news.from, to: data.news.to, count: data.news.articles ? data.news.articles.length : 0,
      articles: (data.news.articles || []).filter((a) => !pick || !pick.focus || (a.t >= pick.focus[0] - 24 * HOUR)).slice(-12), source: data.news.source }) : null,
    counts: { orders: orders.length, trades: trades ? trades.length : 0, points: pts.length },
  };
}

const slim = (ex) => ({ kind: ex.kind, d: ex.d, focus: ex.focus, repricing: ex.repricing, empty: ex.empty, total: ex.total, draws: ex.draws, baseline: ex.baseline, lines: ex.lines, fp: ex.fp, anomaly: ex.anomaly, fpRisk: ex.fpRisk, corroboration: ex.corroboration, top: ex.top, units: ex.units });

// Signals that a repricing was public: broad buying after it began, the other venue moving at the same
// time, a live game or scheduled release, an outcome now evident, and ordinary positioning before it.
function publicSignals(ctx, ex, state, row) {
  const r = ex.repricing;
  const d = r.dir;
  const after = ctx.orders.filter((o) => o.t > r.a && o.t <= Math.min(ctx.now, r.b + POLICY.reactionHours * HOUR) && o.dir === d);
  const us = unitsBy(after, ctx.unitKey);
  const nAfter = effectiveN(us.map((u) => u.gain));
  const items = [];
  items.push({ key: 'quiet', strength: round(0.6 * (1 - ex.anomaly / 100), 3), text: ex.empty ? `No ${sideName(ctx.N, d)} positions before the move.` : `Positioning before the move was ${ex.anomaly < 25 ? 'ordinary' : 'only somewhat unusual'} (largest ${fUsd(ex.top.usd)}).` });
  if (us.length) items.push({ key: 'breadth', strength: round(ramp(Math.log2(Math.max(nAfter, 1)), 1, 4), 3), text: `${plural(us.length, ctx.venue === 'polymarket' ? 'wallet' : 'order')} bought ${sideName(ctx.N, d)} once the move began (effective ${nAfter.toFixed(1)}).` });
  if (ctx.pair && ctx.pair.pts && ctx.pair.pts.length >= 12) {
    const o = ctx.pair;
    const a0 = priceAt(o.pts, r.a);
    const a1 = priceAt(o.pts, r.b);
    if (a0 != null && a1 != null) {
      const ratio = (d * (logit(a1) - logit(a0))) / Math.abs(logit(r.pB) - logit(r.pA));
      items.push({ key: 'coMove', strength: round(ramp(ratio, 0.3, 0.8) * (o.status === 'verified' ? 1 : 0.6), 3), text: `${o.venueName}’s matching market moved ${fC(a0)} → ${fC(a1)} over the same hours.` });
    }
  } else if (ctx.pair && ctx.pair.row && ctx.pair.row.ch24 != null && row && row.ch24) {
    const same = Math.sign(ctx.pair.row.ch24) === Math.sign(row.ch24) && Math.abs(ctx.pair.row.ch24) >= 0.4 * Math.abs(row.ch24);
    items.push({ key: 'coMove', strength: same ? 0.4 : 0, text: `${ctx.pair.venueName}’s matching market changed ${fPP(ctx.pair.row.ch24)} over 24 h (timing not checked).` });
  }
  const ev = ctx.windows.find((w) => r.b >= w.from && r.a <= w.to);
  if (ev) items.push({ key: 'scheduled', strength: ev.kind === 'live' ? 0.85 : 0.5, text: `The move came ${ev.label}.` });
  if (ctx.news && ctx.news.query) {
    const tm = timingAt(ctx.news, r.b, { recentHours: Math.max(6, (r.b - r.a) / HOUR + 6) });
    if (tm && tm.strength > 0) items.push({ key: 'news', strength: round(0.8 * tm.strength, 3), text: `${tm.recent} news articles matching “${ctx.news.terms.join(', ')}” appeared around the move (about ${tm.expected} expected), the first seen ${dayHm(tm.first.t)}${tm.first.domain ? ` (${tm.first.domain})` : ''}.`, articles: tm.examples });
  }
  if (state.state === 'decided') items.push({ key: 'decided', strength: 0.5, text: state.reasons[0] });
  return { strength: round(noisyOr(items.map((i) => i.strength)), 3), items };
}

// ---------------------------------------------------------------- Plain-English text
function remainingFor(d, row, book) {
  if (!d) return null;
  const yesAsk = row && row.ask != null ? row.ask : book && book.asks && book.asks[0] ? book.asks[0].price : null;
  const yesBid = row && row.bid != null ? row.bid : book && book.bids && book.bids[0] ? book.bids[0].price : null;
  const ask = d > 0 ? yesAsk : yesBid != null ? 100 - yesBid : null;
  return ask == null ? null : { ask: round(ask, 2), payout: round(100 - ask, 2), maxReturnPct: ask > 0 ? round(((100 - ask) / ask) * 100, 1) : null };
}

function describe({ cls, pattern, pick, state, N, venue, publicView, now, mid, row, book, priceBefore, rel }) {
  const risks = [];
  let headline;
  let summary;
  const d = pick && !pick.empty ? pick.d : 0;
  const side = d ? sideName(N, d) : null;
  const top = pick && !pick.empty ? pick.top : null;
  const who = () => {
    if (venue !== 'polymarket') return top.orders > 1 ? `${top.orders} orders` : 'A single order';
    const p = top.profile;
    if (p && p.ageDays != null && p.ageDays < 7) return `A wallet first seen ${p.ageDays < 1 ? 'that day' : `${Math.round(p.ageDays)} days earlier`}`;
    if (p && p.gapDays != null && p.gapDays >= 30) return `A wallet idle for ${Math.round(p.gapDays)} days`;
    return 'One wallet';
  };
  if (cls === 'suspicious' && pattern === 'ahead-of-repricing') {
    const r = pick.repricing;
    const leadH = Math.max(0, (r.a - top.tw) / HOUR);
    headline = `${who()} bought ${fUsd(top.usd)} of ${side} at ${fC(top.vwap)}, ${fH(leadH)} before a ${fPP(r.pB - r.pA)} repricing`;
    summary = [
      `${who()} built a ${side} position of ${fUsd(top.usd)} at ${fC(top.vwap)} (potential gain ${fUsd(top.gain)}) about ${fH(leadH)} before the price moved from ${fC(r.pA)} to ${fC(r.pB)}.`,
      pick.lines.size.compare,
      concentrationClause(pick, venue, N),
      ruledOutSentence(pick),
    ].filter(Boolean).join(' ');
  } else if (cls === 'suspicious') {
    headline = `${who()} bought ${fUsd(top.usd)} of ${side} at ${fC(top.vwap)} (pays ${fUsd(top.shares)} if ${side}); no repricing yet`;
    summary = [
      `${who()} bought ${fUsd(top.usd)} of ${side} at ${fC(top.vwap)} in the last ${fH((now - pick.focus[0]) / HOUR)}, a position that pays ${fUsd(top.shares)} if ${side} wins.`,
      pick.lines.size.compare,
      concentrationClause(pick, venue, N),
      'The price hasn’t moved yet, so this is unusual positioning, not a confirmed lead.',
    ].filter(Boolean).join(' ');
  } else if (pattern === 'unconfirmed') {
    const r = pick.repricing;
    const why = [];
    if (rel < POLICY.minReliability) why.push('there is too little trading and price history here to judge it reliably');
    if (pick.kind === 'retro') {
      const L = pick.lines.lead;
      if (L.held != null && L.held < 0.5) why.push(`the move has since reversed (${pct(L.held)} of it has held)`);
      if (L.drift != null && L.drift < 0.5) why.push('most of the move came in the same hour as the buying, which looks like the trade’s own price impact');
      if (L.value != null && L.value < 0.5 && !(L.drift != null && L.drift < 0.5)) why.push('the buying came as the move began, not clearly before it');
    } else if (!why.length) why.push('the evidence falls short of a finding');
    headline = `Unusual ${side} positioning${r ? ` before a ${fPP(r.pB - r.pA)} move` : ''}, not confirmed`;
    summary = [
      `The largest position was ${fUsd(top.usd)} of ${side} at ${fC(top.vwap)}${r ? `, before the price moved from ${fC(r.pA)} to ${fC(r.pB)}` : ''}.`,
      pick.lines.size.compare,
      `DIINE doesn’t treat it as a lead because ${why.join('; ') || 'the evidence falls short of a finding'}.`,
    ].filter(Boolean).join(' ');
  } else if (pattern === 'explained') {
    const why = Object.values(pick.fp).filter((x) => x.available).sort((a, b) => (b.strength || 0) - (a.strength || 0))[0];
    const r = pick.repricing;
    headline = `Large ${side} positioning${r ? ` before a ${fPP(r.pB - r.pA)} move` : ''}, likely explained: ${why.label.toLowerCase()}`;
    summary = [
      `${top.orders > 1 || venue === 'polymarket' ? 'The largest position' : 'The largest order'} was ${fUsd(top.usd)} of ${side} at ${fC(top.vwap)}${r ? `, before the price moved from ${fC(r.pA)} to ${fC(r.pB)}` : ''}.`,
      pick.lines.size.compare,
      why.text,
      'DIINE does not treat it as a lead.',
    ].filter(Boolean).join(' ');
  } else if (cls === 'public-info') {
    const r = pick && pick.repricing;
    const best = publicView ? [...publicView.items].sort((a, b) => b.strength - a.strength).filter((i) => i.strength >= 0.2).map((i) => i.text) : [];
    if (pattern === 'outcome-known') {
      headline = `${state.favoured > 0 ? N.yes : N.no} at ${fC(state.pFav)}: outcome already reflected in the price`;
      summary = [state.reasons[0], r ? `Positioning in the day before that move was ${pick.anomaly < 25 ? 'ordinary' : 'only somewhat unusual'}${pick.top ? ` (largest ${fUsd(pick.top.usd)})` : ''}, so DIINE treats it as public information.` : null, 'Trading after an outcome is evident (for example buying the winner at 98–99¢) is not treated as a lead.'].filter(Boolean).join(' ');
    } else {
      const outside = publicView ? publicView.items.filter((i) => i.key !== 'quiet' && i.strength >= 0.2) : [];
      headline = `Repriced ${fC(r.pA)} → ${fC(r.pB)}${outside.length ? `: ${outside.map((i) => PUBLIC_SHORT[i.key]).filter(Boolean).join(', ')}` : ''}; ordinary positioning before it`;
      summary = [`The price moved from ${fC(r.pA)} to ${fC(r.pB)} over ${fH(r.hours)}.`, ...best.slice(0, 3)].join(' ');
    }
  } else if (cls === 'resolved') {
    headline = state.reasons[0] || 'Resolved or resolving at the venue';
    summary = `${state.reasons.join(' ')} Activity in a market whose outcome is being settled is excluded from findings.`;
  } else if (cls === 'insufficient') {
    headline = 'Too little trading or price history to judge';
    summary = 'DIINE needs trades and hourly prices to compare current activity with this market’s own history. Too few were available.';
  } else if (pick && pick.kind === 'retro' && pick.repricing) {
    const r = pick.repricing;
    headline = `Moved ${fC(r.pA)} → ${fC(r.pB)} with ordinary positioning before it`;
    summary = `The price moved from ${fC(r.pA)} to ${fC(r.pB)} over ${fH(r.hours)}. Positioning in the day before was ordinary${top ? ` (largest ${fUsd(top.usd)})` : ''}, and nothing public that DIINE can check lines up with it; in a market this ${(pick.fp.thin && (pick.fp.thin.strength || 0) >= 0.2) ? 'thin' : 'quiet'}, small orders can move the price.`;
  } else {
    headline = top ? `Nothing unusual: largest recent position ${fUsd(top.usd)} (${top.vwap != null ? fC(top.vwap) : ''})` : 'Nothing unusual';
    summary = top ? `${pick.lines.size.text} Nothing else stands out against this market’s own history.` : 'No meaningful positioning in the window examined.';
  }
  if (pick && !pick.empty && (cls === 'suspicious' || cls === 'public-info')) {
    for (const f of Object.values(pick.fp)) if (f.available && (f.strength || 0) >= 0.15) risks.push(f.text);
  }
  if (venue === 'kalshi') risks.push('Kalshi’s public trades carry no account identifiers, so one trader can’t be told from many.');
  if (pick && pick.lines && pick.lines.wallet && !pick.lines.wallet.available && venue === 'polymarket' && cls === 'suspicious') risks.push(pick.lines.wallet.text);
  if (state.state === 'near-certain' && cls !== 'suspicious') risks.push(state.reasons[0]);
  const nf = pick && pick.fp ? pick.fp.newsFirst : null;
  if (!nf || !nf.available) risks.push(nf && /couldn’t be checked/.test(nf.text) ? nf.text : 'News timing wasn’t checked for this market, so trading on public announcements can’t be ruled out.');
  else risks.push('News is matched by keywords from the title, so relevant coverage can be missed, and coverage that only appears later (or not in English) isn’t seen.');
  const rem = remainingFor(d, row, book);
  const moved = priceBefore != null && mid != null && d ? round(d * (mid - priceBefore), 1) : null;
  return {
    headline, summary, risks: [...new Set(risks)],
    prices: { now: mid, before: priceBefore, movedTowardFlagged: moved, remaining: rem, flaggedVwap: top ? top.vwap : null },
  };
}

// One short clause on how concentrated the buying was (the full evidence is listed separately).
function concentrationClause(pick, venue, N) {
  const c = pick.lines.concentration;
  if (!c || !c.available || (c.strength || 0) < 0.3 || c.topShare == null) return '';
  return `It was ${pct(c.topShare)} of all ${sideName(N, pick.d)} buying in the window${venue === 'kalshi' ? '' : ', from one wallet'}.`;
}
function ruledOutSentence(pick) {
  const checked = Object.values(pick.fp).filter((f) => f.available);
  const low = checked.filter((f) => (f.strength || 0) < 0.15).map((f) => f.label.toLowerCase());
  return low.length ? `Ruled out: ${low.join(', ')}.` : '';
}
