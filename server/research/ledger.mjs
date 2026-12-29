// The recommendation ledger: every recommendation DIINE publishes (Top and Developing), recorded at the
// moment it is first published with everything DIINE knew then, followed up afterwards and graded when the
// market resolves. Nothing is removed or edited after the fact, losers included, so the performance figures
// cannot be improved by forgetting: no survivorship, no selection after the outcome, no look-ahead.
//
// Per recommendation: publish time, market price, executable price, DIINE probability (and the
// experimental estimate), expected return, confidence, evidence, news sources, model version; then the
// price 1, 6, 24 and 72 hours later, the last price before close, the outcome and the simulated return of
// a $100 stake at the executable price after fees, held to resolution.
//
// Performance: Brier score and log loss of DIINE's probability against the market price at publication
// (the market is the benchmark), calibration bins, win rate, net simulated return, maximum drawdown,
// closing-line value, by tier, category, engine and conviction. An engine or a category whose resolved
// record, after 30 recommendations, is worse than the market with its interval clear of zero, or whose
// simulated return interval lies wholly below zero, is suspended from Top Opportunities.
import { round, mean, groupBootstrap, brier, logLoss, wilson } from './math.mjs';

const H = 3600e3;
export const FOLLOW = [1, 6, 24, 72];
export const SUSPEND_AFTER = 30;

export function createLedger({ modelVersion }) {
  const recs = new Map(); // id -> record
  const openKey = new Map(); // market|side -> id of the latest record
  function publish(c, now = Date.now()) {
    const key = `${c.market.id}|${c.side}`;
    const prevId = openKey.get(key);
    const prev = prevId && recs.get(prevId);
    if (prev && !prev.outcome && now - prev.lastSeenAt < 24 * H) {
      // Same recommendation still live: note the re-evaluation, never rewrite what was published.
      prev.lastSeenAt = now; prev.lastEvaluatedAt = now; prev.evaluations++;
      if (c.tier === 'top' && prev.tier !== 'top') { prev.tier = 'top'; prev.promotedAt = now; prev.promotedPrice = c.execPriceCents; }
      prev.current = { tier: c.tier, p: c.p, ev: c.ev, price: c.market.mid, at: now };
      return prev;
    }
    const id = `r${now.toString(36)}${hash(key).slice(0, 5)}`;
    const rec = {
      id, key, publishedAt: now, lastSeenAt: now, lastEvaluatedAt: now, evaluations: 1, modelVersion, tier: c.tier, firstTier: c.tier, conviction: c.conviction,
      market: { id: c.market.id, venue: c.market.venue, ticker: c.market.ticker, label: c.market.label, eventTitle: c.market.eventTitle, event: c.market.event, category: c.market.category, closes: c.market.closes, url: c.market.url },
      side: c.side, priceAtPublish: c.market.mid, execPriceCents: c.execPriceCents, p: c.p, pLo: c.pLo, pHi: c.pHi, experimentalQ: c.experimentalQ, ev: c.ev, evLo: c.evLo,
      confidence: c.confidence, evidenceGrade: c.evidenceGrade, executionGrade: c.executionGrade, engines: c.engines, primaryEngine: c.primaryEngine, families: c.families,
      sources: (c.sources || []).slice(0, 12), news: (c.newsIds || []).slice(0, 8), thesis: c.thesis,
      follow: {}, closePrice: null, outcome: null, resolvedAt: null, simReturn: null,
    };
    recs.set(id, rec);
    openKey.set(key, id);
    return rec;
  }
  // Due follow-ups: [{ rec, h }] for prices still to record.
  function due(now = Date.now()) {
    const out = [];
    for (const r of recs.values()) {
      if (r.outcome) continue;
      for (const h of FOLLOW) if (r.follow[h] == null && now >= r.publishedAt + h * H && now < r.publishedAt + (h + 12) * H) out.push({ rec: r, h });
    }
    return out;
  }
  function note(id, h, mid) { const r = recs.get(id); if (r && r.follow[h] == null && mid != null) r.follow[h] = round(mid, 2); }
  function resolve(id, { outcome, closePrice = null, at = Date.now() }) {
    const r = recs.get(id);
    if (!r || r.outcome || (outcome !== 'yes' && outcome !== 'no')) return;
    r.outcome = outcome; r.resolvedAt = at; if (closePrice != null) r.closePrice = round(closePrice, 2);
    const won = r.side === outcome;
    r.won = won;
    r.simReturn = r.execPriceCents ? round(((won ? 100 : 0) - r.execPriceCents) / r.execPriceCents, 4) : null;
  }
  const unresolved = (now = Date.now()) => [...recs.values()].filter((r) => !r.outcome && r.market.closes && now > r.market.closes);
  return {
    publish, due, note, resolve, unresolved, recs,
    get: (id) => recs.get(id) || null,
    list: ({ tier = null, limit = 200 } = {}) => [...recs.values()].filter((r) => !tier || r.tier === tier).sort((a, b) => b.publishedAt - a.publishedAt).slice(0, limit),
    toJSON: () => [...recs.values()],
    load(list) { for (const r of list || []) if (r && r.id) { recs.set(r.id, r); const k = openKey.get(r.key); if (!k || recs.get(k).publishedAt < r.publishedAt) openKey.set(r.key, r.id); } },
  };
}
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

// ---------------------------------------------------------------- Performance
function block(rs) {
  const done = rs.filter((r) => r.outcome);
  const y = (r) => (r.outcome === 'yes' ? 1 : 0);
  const pm = (r) => r.priceAtPublish / 100;
  const rows = done.map((r) => ({ ...r, event: r.market.event || r.market.id, w: 1 }));
  const won = done.filter((r) => r.won).length;
  const wl = wilson(won, done.length);
  const rets = done.map((r) => r.simReturn).filter((x) => x != null);
  const bR = groupBootstrap(rows.filter((r) => r.simReturn != null), (r) => r.simReturn, { seed: 31 });
  const bB = groupBootstrap(rows, (r) => brier(r.p, y(r)) - brier(pm(r), y(r)), { seed: 37 });
  // Drawdown of cumulative P&L ($100 per recommendation) in order of resolution.
  let eq = 0; let peak = 0; let dd = 0;
  for (const r of [...done].sort((a, b) => a.resolvedAt - b.resolvedAt)) { eq += 100 * (r.simReturn || 0); peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  const clv = done.filter((r) => r.closePrice != null).map((r) => (r.side === 'yes' ? r.closePrice - r.priceAtPublish : r.priceAtPublish - r.closePrice));
  const moved24 = rs.filter((r) => r.follow && r.follow[24] != null).map((r) => (r.side === 'yes' ? r.follow[24] - r.priceAtPublish : r.priceAtPublish - r.follow[24]));
  return {
    published: rs.length, resolved: done.length, open: rs.length - done.length,
    winRate: done.length ? round(won / done.length, 3) : null, winLo: round(wl[0], 3), winHi: round(wl[1], 3),
    brier: done.length ? { diine: round(mean(done.map((r) => brier(r.p, y(r)))), 4), market: round(mean(done.map((r) => brier(pm(r), y(r)))), 4), diff: round(mean(done.map((r) => brier(r.p, y(r)) - brier(pm(r), y(r)))), 4), lo: round(bB.lo, 4), hi: round(bB.hi, 4) } : null,
    logLoss: done.length ? { diine: round(mean(done.map((r) => logLoss(r.p, y(r)))), 4), market: round(mean(done.map((r) => logLoss(pm(r), y(r)))), 4) } : null,
    roi: rets.length ? { mean: round(mean(rets), 4), lo: round(bR.lo, 4), hi: round(bR.hi, 4), pnlUsd: round(rets.reduce((a, b) => a + 100 * b, 0), 2), stakeUsd: 100 * rets.length } : null,
    maxDrawdownUsd: done.length ? round(dd, 2) : null,
    closingLine: clv.length ? { meanCents: round(mean(clv), 2), positive: round(clv.filter((x) => x > 0).length / clv.length, 3), n: clv.length } : null,
    move24h: moved24.length ? { meanCents: round(mean(moved24), 2), n: moved24.length } : null,
  };
}
function calibration(rs) {
  const done = rs.filter((r) => r.outcome);
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, pred: 0, obs: 0 }));
  for (const r of done) { const b = bins[Math.min(9, Math.floor(r.p * 10))]; b.n++; b.pred += r.p; b.obs += r.outcome === 'yes' ? 1 : 0; }
  return bins.filter((b) => b.n).map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, predicted: round(b.pred / b.n, 3), observed: round(b.obs / b.n, 3) }));
}
const groupBy = (rs, f) => { const m = new Map(); for (const r of rs) { const k = f(r); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };

export function performance(ledger, now = Date.now()) {
  const all = [...ledger.recs.values()];
  const top = all.filter((r) => r.firstTier === 'top' || r.tier === 'top');
  const dev = all.filter((r) => !(r.firstTier === 'top' || r.tier === 'top'));
  const by = (rs, f) => [...groupBy(rs, f).entries()].map(([k, v]) => ({ key: k, ...block(v) })).sort((a, b) => b.published - a.published);
  const suspended = suspensions(all);
  return {
    asOf: now, total: all.length, top: block(top), developing: block(dev), all: block(all), calibration: calibration(all),
    byCategory: by(all, (r) => r.market.category), byEngine: by(all, (r) => r.primaryEngine), byConviction: by(all, (r) => r.conviction || 'WATCH'), byVenue: by(all, (r) => r.market.venue),
    suspended, note: all.some((r) => r.outcome) ? null : 'No recommendation has resolved yet, so there is no track record to report.',
  };
}
export function suspensions(all) {
  const out = [];
  const test = (label, key, rs) => {
    const done = rs.filter((r) => r.outcome);
    if (done.length < SUSPEND_AFTER) return;
    const b = block(rs);
    if ((b.brier && b.brier.lo != null && b.brier.lo > 0) || (b.roi && b.roi.hi != null && b.roi.hi < 0)) out.push({ key, label, resolved: done.length, brierDiff: b.brier && b.brier.diff, roi: b.roi && b.roi.mean, reason: b.brier && b.brier.lo > 0 ? 'Probabilities worse than the market price, interval clear of zero.' : 'Simulated return interval wholly below zero.' });
  };
  for (const [k, v] of groupBy(all, (r) => r.primaryEngine)) test(`Engine: ${k}`, k, v);
  for (const [k, v] of groupBy(all, (r) => `${r.primaryEngine}|${r.market.category}`)) test(`Engine in category: ${k.replace('|', ' · ')}`, k, v);
  return out;
}
