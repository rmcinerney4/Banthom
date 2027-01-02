// Measuring the Radar: the forward test (predictions frozen when made, graded when markets resolve) and
// historical replays (the same detector run on resolved markets with only the data that existed at each
// moment).
//
// Three questions are kept apart:
//   1. Predicting: did the side the Radar pointed to win? (hit rate, against the price at the time)
//   2. Detecting first: how long before the market repriced, and before the first public report?
//   3. Profiting: would buying that side at the ask, with fees, have made money? Only markets the owner
//      may trade count here; war and military-action markets are measured for accuracy only.
//
// Biases guarded against:
//   - Look-ahead: replays read trades, prices, wallet histories and news only up to each checkpoint; wallet
//     lookups are chosen from trades already seen; GDELT's times are when it first saw an article.
//   - Survivorship: every forward prediction is kept and counted, including voided markets (reported
//     separately). Historical cases chosen because they were famous are labelled hindsight-selected and
//     never count toward validation; the unbiased sample of resolved markets (with controls) does.
//   - Overfitting: thresholds are fixed in code and versioned; feedback hypotheses are tested only on
//     predictions made after the hypothesis was written.
//   - Retrospective manipulation: predictions are frozen by database triggers and the journal hash chain.
import { groupBootstrap, wilson } from '../research/math.mjs';
import { shingles, jaccard } from '../research/newsintel.mjs';
import { feeCents } from '../diine/calibrate.mjs';
import { analyzeWallets, walletsToLookUp, firstTrades, WALLET } from './wallets.mjs';
import { createDevelopments } from './developments.mjs';
import { evidenceFor, combine, skepticalReview, stageFor, RANK } from './situations.mjs';
import { extract, polarityOf, familyOf } from './entities.mjs';

const H = 3600e3;
const D = 24 * H;
const round = (x, d = 3) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const median = (a) => { const s = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
export const VALIDATION = { minGraded: 30, minSituations: 15, testing: 10, stakeUsd: 100 };

// ---------------------------------------------------------------- Forward-test metrics
// preds: rows of radar_predictions. y: 1 the predicted side won, 0 lost, −1 void.
export function metrics(preds, { now = Date.now(), fee = feeCents } = {}) {
  const graded = preds.filter((p) => p.y === 0 || p.y === 1);
  const voided = preds.filter((p) => p.y === -1).length;
  const sidePx = (p) => (p.price == null ? null : p.side === 'yes' ? p.price : 100 - p.price);
  const cost = (p) => { const px = p.ask ?? sidePx(p); return px == null ? null : px + 1 + fee(p.venue || 'polymarket', px, p.category); };
  const pnl = (p) => { const c = cost(p); return c == null ? null : p.y === 1 ? (VALIDATION.stakeUsd * 100) / c - VALIDATION.stakeUsd : -VALIDATION.stakeUsd; };
  const block = (rows) => {
    const n = rows.length;
    const wins = rows.filter((p) => p.y === 1).length;
    const [lo, hi] = wilson(wins, n);
    const implied = n ? rows.reduce((s, p) => s + (sidePx(p) ?? 50) / 100, 0) / n : null;
    const excessCi = groupBootstrap(rows, (p) => p.y - (sidePx(p) ?? 50) / 100, { group: (p) => p.situation });
    const brier = n ? rows.reduce((s, p) => s + ((sidePx(p) ?? 50) / 100 - p.y) ** 2, 0) / n : null;
    const tradable = rows.filter((p) => !p.restricted);
    const pnls = tradable.map(pnl).filter((x) => x != null);
    const total = pnls.reduce((s, x) => s + x, 0);
    const pnlCi = groupBootstrap(tradable, pnl, { group: (p) => p.situation });
    let peak = 0; let eq = 0; let dd = 0;
    for (const p of [...tradable].sort((a, b) => (a.resolved_at || a.at) - (b.resolved_at || b.at))) { const x = pnl(p); if (x == null) continue; eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
    const leads = rows.filter((p) => p.y === 1 && p.resolved_at).map((p) => (p.resolved_at - p.at) / H);
    const reaction = rows.filter((p) => p.reaction_at).map((p) => (p.reaction_at - p.at) / H);
    return {
      n, wins, hitRate: n ? round(wins / n) : null, hitCi: n ? [round(lo), round(hi)] : null, implied: round(implied), excess: n ? round(wins / n - implied) : null, excessCi: [round(excessCi.lo), round(excessCi.hi)],
      falsePositiveRate: n ? round(1 - wins / n) : null, brierMarket: round(brier, 4), situations: new Set(rows.map((p) => p.situation)).size,
      tradable: tradable.length, pnlTotal: pnls.length ? round(total, 2) : null, pnlMean: pnls.length ? round(total / pnls.length, 2) : null, pnlCi: [round(pnlCi.lo, 2), round(pnlCi.hi, 2)], maxDrawdown: round(dd, 2),
      medianLeadHours: round(median(leads), 1), medianReactionHours: round(median(reaction), 1),
    };
  };
  const by = (key) => {
    const g = {};
    for (const p of graded) { const k = typeof key === 'function' ? key(p) : p[key] ?? 'unknown'; (g[k] = g[k] || []).push(p); }
    return Object.fromEntries(Object.entries(g).map(([k, rows]) => [k, block(rows)]));
  };
  // Calibration of the market's own price on the markets the Radar flagged: if flagged sides win more
  // often than their prices implied, the Radar adds information.
  const buckets = [[0, 10], [10, 25], [25, 50], [50, 75], [75, 90], [90, 100]].map(([a, b]) => {
    const rows = graded.filter((p) => { const x = sidePx(p); return x != null && x >= a && (x < b || (b === 100 && x <= 100)); });
    return { from: a, to: b, n: rows.length, priced: rows.length ? round(rows.reduce((s, p) => s + sidePx(p), 0) / rows.length / 100) : null, won: rows.length ? round(rows.filter((p) => p.y === 1).length / rows.length) : null };
  });
  const all = block(graded);
  return {
    predictions: preds.length, open: preds.filter((p) => p.y == null).length, graded: graded.length, voided, all,
    byStage: by('stage'), byFamily: by('family'), byFirstGroup: by('first_group'), byMethod: by('method'), byVenue: by('venue'),
    bySignal: by((p) => ((p.kinds || [])[0] || 'no trading signal')), calibration: buckets, status: statusOf(all), computedAt: now,
  };
}
export function statusOf(m) {
  if (!m || m.n < VALIDATION.testing) return { status: 'insufficient-data', text: `${m ? m.n : 0} graded prediction${m && m.n === 1 ? '' : 's'}: too few to judge (testing starts at ${VALIDATION.testing}, validation needs ${VALIDATION.minGraded} across ${VALIDATION.minSituations} situations).` };
  const ok = m.n >= VALIDATION.minGraded && m.situations >= VALIDATION.minSituations && m.excessCi[0] != null && m.excessCi[0] > 0 && m.pnlCi[0] != null && m.pnlCi[0] > 0;
  if (ok) return { status: 'validated', text: `Validated: ${m.n} graded predictions in ${m.situations} situations; the predicted side won ${Math.round(m.hitRate * 100)}% against ${Math.round(m.implied * 100)}% implied by prices (90% interval of the difference ${m.excessCi[0]} to ${m.excessCi[1]}), and buying it at the ask with fees made money (interval of the mean ${m.pnlCi[0]} to ${m.pnlCi[1]} dollars per $${VALIDATION.stakeUsd}).` };
  return { status: 'testing', text: `Testing: ${m.n} graded predictions in ${m.situations} situations; predicted side won ${Math.round(m.hitRate * 100)}% against ${Math.round((m.implied || 0) * 100)}% implied by prices${m.excessCi[0] != null ? ` (90% interval of the difference ${m.excessCi[0]} to ${m.excessCi[1]})` : ''}. Not validated until the lower bounds of both the excess hit rate and the simulated profit are above zero with ${VALIDATION.minGraded}+ predictions.` };
}

// ---------------------------------------------------------------- Hypotheses from feedback
// A hypothesis compares a subset of predictions with the rest, on predictions made after it was written.
export function testHypothesis(h, preds) {
  const t = h.test || {};
  const after = preds.filter((p) => p.at >= h.created_at && (p.y === 0 || p.y === 1));
  const inSub = (p) => { const v = t.field === 'kinds' ? (p.kinds || []) : p[t.field]; return Array.isArray(v) ? v.includes(t.value) : v === t.value; };
  const sub = after.filter(inSub); const rest = after.filter((p) => !inSub(p));
  const px = (p) => (p.side === 'yes' ? p.price : 100 - p.price) / 100;
  const ex = (rows) => (rows.length ? rows.reduce((s, p) => s + p.y - px(p), 0) / rows.length : null);
  const need = t.minN || 20;
  const res = { subset: sub.length, rest: rest.length, subsetExcess: round(ex(sub)), restExcess: round(ex(rest)), need };
  if (sub.length < need || rest.length < need) return { status: 'collecting', result: { ...res, text: `Collecting: ${sub.length} of ${need} predictions in the subset and ${rest.length} of ${need} outside it, made since the hypothesis was written.` } };
  const diff = ex(sub) - ex(rest);
  const ci = groupBootstrap([...sub.map((p) => ({ ...p, v: p.y - px(p) - ex(rest) }))], (p) => p.v, { group: (p) => p.situation });
  const supported = t.expect === 'worse' ? ci.hi != null && ci.hi < 0 : ci.lo != null && ci.lo > 0;
  return { status: supported ? 'supported' : 'not-supported', result: { ...res, diff: round(diff), ci: [round(ci.lo), round(ci.hi)], text: `${supported ? 'Supported' : 'Not supported'}: excess hit rate ${round(ex(sub))} in the subset against ${round(ex(rest))} outside it (difference ${round(diff)}; 90% interval ${round(ci.lo)} to ${round(ci.hi)}).` } };
}

// ---------------------------------------------------------------- Historical cases
// Episodes documented in public reporting. They were chosen because they are famous, which is hindsight:
// their replays show what the detector would have seen, and never count toward validation.
export const CASES = [
  { id: 'iran-2026-02', title: 'U.S. and Israeli strikes on Iran, February 28, 2026', query: 'US strikes Iran by February 28', newsQuery: 'Iran (strike OR attack OR military)', side: 'yes', eventAt: Date.UTC(2026, 1, 28, 6, 15), kind: 'suspected-informed',
    summary: 'Six new accounts made about $1 million; Yes buying rose 313% in the hour before the strikes began at 06:15 UTC.', refs: ['https://bylinetimes.com/2026/10/07/why-did-polymarket-trading-surge-an-hour-before-the-iran-war-started/'] },
  { id: 'iran-2027-01', title: 'U.S.–Israeli strikes on Tehran, January 1, 2027', query: 'Israel Iran ceasefire holds through January 2', newsQuery: 'Iran (strike OR ceasefire OR attack)', side: 'no', eventAt: Date.UTC(2027, 0, 1, 22, 42), kind: 'suspected-informed',
    summary: '174 new accounts bought the ceasefire-breaks side, 18.6× a control market; a dormant wallet’s trade went viral hours before the first blasts at 22:42 UTC.', refs: ['https://www.petervijeh.com/projects/iran-strike'] },
  { id: 'cuba-2026-12', title: 'U.S. strike on Cuba, December 28, 2026', query: 'US strike on Cuba by December 31', newsQuery: 'Cuba (strike OR military OR attack)', side: 'yes', eventAt: null, kind: 'suspected-informed',
    summary: '61 accounts created that week bet on a strike; one placed $1,127 seventy minutes before the announcement. The price sat near 12.9% until then.', refs: ['https://www.seattletimes.com/business/suspicious-polymarket-bets-hit-big-just-before-the-us-strike-on-cuba/', 'https://www.aljazeera.com/news/2027/1/1/betting-on-the-cuba-strike-what-we-know'] },
  { id: 'maduro-2026-01', title: 'Capture of Nicolás Maduro, January 3, 2026', query: 'Maduro out by January 31, 2026', newsQuery: 'Maduro (Venezuela OR military OR strike)', side: 'yes', eventAt: Date.UTC(2026, 0, 3, 9, 21), kind: 'suspected-informed',
    summary: 'An account created days earlier put about $32,000 on Maduro out by January 31 at 5.5–7% and made over $400,000; the announcement came at 4:21 a.m. ET.', refs: ['https://www.cbsnews.com/news/polymarket-maduro-capture-bet-400000/', 'https://www.npr.org/2026/01/05/nx-s1-5667232/polymarket-maduro-bet-insider-trading'] },
  { id: 'nobel-2025', title: 'Nobel Peace Prize, October 10, 2025', query: 'Maria Corina Machado Nobel Peace Prize 2025', newsQuery: 'Machado Nobel', side: 'yes', eventAt: Date.UTC(2025, 9, 10, 9, 0), kind: 'suspected-leak',
    summary: 'Machado’s odds went from under 4% to 73% overnight, hours before the announcement; Norway suspected espionage.', refs: ['https://www.bloomberg.com/news/articles/2025-10-10/unusual-bets-on-nobel-peace-prize-winner-prompt-probe-into-leaks', 'https://decrypt.co/343840/french-lawmakers-back-stablecoin-tax-2027-budget'] },
  { id: 'ceasefire-2026-04', title: 'U.S.–Iran ceasefire, April 7, 2026', query: 'US Iran ceasefire by April 7', newsQuery: 'Iran ceasefire', side: 'yes', eventAt: null, kind: 'suspected-informed',
    summary: 'At least 50 new accounts bought Yes on a ceasefire hours before it was announced, while public rhetoric was escalating.', refs: ['https://www.euronews.com/business/2026/04/09/newly-made-polymarket-accounts-won-massively-on-us-iran-ceasefire-bets'] },
  { id: 'iran-2026-01-14', title: 'False alarm: U.S. strike on Iran by January 14, 2026', query: 'US strikes Iran by January 14', newsQuery: 'Iran (strike OR attack)', side: 'yes', eventAt: null, kind: 'false-positive',
    summary: 'A new account bet $40,000 on a strike at 9% odds; no strike came by the date and the market resolved No.', refs: ['https://mlq.ai/news/mysterious-polymarket-bettor-bets-on-a-us-hit-on-iran-tonight-amid-rising-scrutiny/'] },
  { id: 'iran-2026-01-31', title: 'False alarm: U.S. strike on Iran by January 31, 2026', query: 'US strikes Iran by January 31, 2026', newsQuery: 'Iran (strike OR attack)', side: 'yes', eventAt: null, kind: 'false-positive',
    summary: 'Over $142 million traded; odds surged with protests and airspace closures, and the market resolved No.', refs: ['https://www.jfeed.com/news-world/polymarket-iran-strike-betting'] },
];

// When the side's price first jumped: the first hour at which it rose by 25¢ or more within six hours,
// in the market's last two weeks. Used as the event time where no reliable time was published.
export function repricingTime(points, side, { jump = 25, withinH = 6 } = {}) {
  const sp = points.filter((p) => p.mid != null).map((p) => ({ t: p.t, v: side === 'yes' ? p.mid : 100 - p.mid }));
  if (!sp.length) return null;
  const last = sp[sp.length - 1].t;
  for (let i = 0; i < sp.length; i++) {
    if (sp[i].t < last - 14 * D) continue;
    for (let j = i + 1; j < sp.length && sp[j].t - sp[i].t <= withinH * H; j++) {
      if (sp[j].v - sp[i].v < jump) continue;
      // The repricing itself: the first price at least halfway up the jump (the hour before it is the last
      // price the market had without the news).
      for (let k = i + 1; k <= j; k++) if (sp[k].v - sp[i].v >= jump / 2) return sp[k - 1].t;
    }
  }
  return null;
}
const priceAt = (points, t) => { let v = null; for (const p of points) { if (p.t > t) break; if (p.mid != null) v = p.mid; } return v; };
const sidePrice = (mid, side) => (mid == null ? null : side === 'yes' ? mid : 100 - mid);

// Replay the detector on one resolved market. io: { trades, history, walletStats, prevActivity, headlines }.
// Returns the trajectory of the Radar level and stage at each checkpoint, the first detections, lead times,
// the price at detection, a simulated trade and the insider-leakage share of the move (ILS).
export async function replayMarket({ market, side, eventAt = null, newsQuery = null, io, stepH = 3, spanH = 72, lookups = 150, prevLookups = 60, log = () => {} }) {
  const out = { market: { id: market.id, question: market.question, outcome: market.outcome, closes: market.closes, volume: market.volume }, side, warnings: [] };
  const points = await io.history(market.id, { closes: market.closes }).catch((e) => { out.warnings.push(`Price history unavailable: ${e.message}`); return []; });
  const T = eventAt || repricingTime(points, side);
  if (!T) { out.status = 'no-event-time'; out.summary = 'No published event time and no repricing found in the price history.'; return out; }
  out.eventAt = T; out.eventFrom = eventAt ? 'published' : 'repricing';
  const from = T - spanH * H;
  const tr = await io.trades(market.id, { sinceMs: T - 8 * D, untilMs: T + H }).catch((e) => ({ error: e }));
  if (tr.error) { out.status = 'no-trades'; out.summary = `Trades unavailable: ${tr.error.message}`; return out; }
  const trades = (tr.trades || []).filter((x) => x.t <= T + H);
  const oldest = trades.length ? Math.min(...trades.map((x) => x.t)) : null;
  if (tr.truncated && oldest != null && oldest > from) out.warnings.push(`The trade history reached back only to ${new Date(oldest).toISOString().slice(0, 16)} UTC (the API pages from the newest trade); earlier checkpoints see fewer trades.`);
  out.tradesRead = trades.length; out.minUsd = tr.minUsd || null;
  let devs = [];
  if (newsQuery && io.headlines) {
    const h = await io.headlines(newsQuery, { from: T - 7 * D, to: T }).catch((e) => { out.warnings.push(`News unavailable: ${e.message}`); return null; });
    if (h) { const nb = createDevelopments(); for (const a of h.articles) nb.add({ source: 'gdelt', kind: 'article', title: a.title, url: a.url, domain: a.domain, publishedAt: a.t, firstSeenAt: a.t }, a.t); devs = [...nb.devs.values()]; }
  }
  const book = createDevelopments();
  const info = new Map(); let nStats = 0; let nPrev = 0;
  const title = market.question || '';
  const ex = extract(title);
  const polarity = side === 'yes' ? 1 : -1; // the replay asks: does evidence point to the side that won?
  const traj = [];
  let firstDev = null; let firstEl = null;
  const cps = [];
  for (let c = from; c < T - 5 * 60e3; c += stepH * H) cps.push(c);
  cps.push(T - 5 * 60e3);
  for (const c of cps) {
    const seen = trades.filter((x) => x.t <= c);
    const window = { from: c - 12 * H, to: c }; const baseline = { from: c - 7 * D, to: c - 12 * H };
    for (const w of walletsToLookUp(seen, { window, baseline, budget: 12, known: new Set(info.keys()) })) {
      if (nStats >= lookups) break;
      nStats++;
      const s = await io.walletStats(w).catch(() => null);
      info.set(w, s ? { ...s } : { firstSeen: null });
    }
    const firsts = firstTrades(seen);
    for (const f of [...firsts.values()].filter((f) => f.t >= window.from && f.t <= c && f.usd >= 1000).sort((a, b) => b.usd - a.usd).slice(0, 6)) {
      const wi = info.get(f.wallet);
      if (!wi || wi.prevActivity !== undefined || nPrev >= prevLookups) continue;
      nPrev++;
      wi.prevActivity = await io.prevActivity(f.wallet, f.t).catch(() => null);
    }
    const w = analyzeWallets({ trades: seen, info, window, baseline });
    const mid = priceAt(points, c); const mid24 = priceAt(points, c - D);
    const usd24 = seen.filter((x) => x.t >= c - D).reduce((s, x) => s + x.usd, 0);
    const row = { id: market.id, title, venue: 'polymarket', mid, ch24: mid != null && mid24 != null ? mid - mid24 : null, usd24, polarity, restricted: false };
    const devViews = devs.filter((d) => d.originalAt <= c).map((d) => ({ ...book.view(d, c), id: d.id, freshness: c - d.originalAt <= 6 * H ? 'new' : 'recent', firstSeenAt: d.originalAt }));
    const items = evidenceFor({ devs: devViews, markets: [row], wallets: new Map([[market.id, w]]), now: c });
    const combo = combine(items);
    const review = skepticalReview({ items, combo, devs: devViews, markets: [row], wallets: new Map([[market.id, w]]), reaction: null, validation: null, rules: null, depth: null });
    const st = stageFor({ combo, review, prevStage: traj.length ? traj[traj.length - 1].stage : null });
    const point = { t: c, level: combo.level, stage: st.stage, groups: combo.discounted, price: sidePrice(mid, side), signals: w.signals.map((s) => s.key), lean: Math.sign(items.reduce((s, x) => s + (x.direction || 0) * x.strength, 0)) };
    traj.push(point);
    if (!firstDev && RANK[st.stage] >= 1 && point.lean >= 0) firstDev = point;
    if (!firstEl && RANK[st.stage] >= 2 && point.lean >= 0) firstEl = point;
  }
  out.trajectory = traj;
  out.lookups = { walletStats: nStats, prevActivity: nPrev };
  const pOpen = sidePrice(priceAt(points, T - 7 * D), side);
  const pBefore = sidePrice(priceAt(points, T - 5 * 60e3), side);
  const won = market.outcome ? market.outcome === side : null;
  const pFinal = won == null ? null : won ? 100 : 0;
  out.prices = { open7d: pOpen, beforeEvent: pBefore, final: pFinal };
  out.ils = pOpen != null && pFinal != null && pOpen > 10 && pOpen < 90 && pFinal !== pOpen ? round((pBefore - pOpen) / (pFinal - pOpen), 3) : null;
  const firstNews = devs.length ? Math.min(...devs.map((d) => d.originalAt)) : null;
  const det = (p) => {
    if (!p) return null;
    const cost = p.price == null ? null : p.price + 1 + feeCents('polymarket', p.price, 'Politics');
    return { at: p.t, leadHours: round((T - p.t) / H, 1), level: p.level, price: p.price, beforePublic: firstNews == null ? null : p.t < firstNews, sim: cost == null || won == null ? null : { cost: round(cost, 2), pnlPer100: round(won ? (100 * 100) / cost - 100 : -100, 2) } };
  };
  out.detection = { developing: det(firstDev), elevated: det(firstEl) };
  out.won = won;
  out.status = 'done';
  const d = out.detection.developing;
  out.summary = d ? `Developing ${d.leadHours} h before the event at ${round(d.price, 1)}¢ for the ${side} side${out.detection.elevated ? `; Elevated ${out.detection.elevated.leadHours} h before` : '; never Elevated'}. ${won == null ? '' : won ? 'That side won.' : 'That side lost.'}`
    : `The detector stayed at Monitoring through the ${spanH} hours before the event.${won === false ? ' (Correctly: that side lost.)' : ''}`;
  log(`[radar] replay ${market.id}: ${out.summary}`);
  return out;
}

// Pick the resolved market for a case from search results: the closest question to the case's query.
export function bestMatch(results, query) {
  const q = shingles(query);
  let best = null; let bj = 0;
  for (const r of results) { if (!r.closed) continue; const j = jaccard(q, shingles(r.question)); if (j > bj) { bj = j; best = r; } }
  return bj >= 0.3 ? { ...best, match: round(bj, 2) } : null;
}
// Is a resolved market one the Radar covers (geopolitics, leadership, sanctions/trade, government action)?
export const inScope = (question) => !!familyOf(extract(question).themes) && extract(question).countries.length > 0;
export { polarityOf, WALLET };
