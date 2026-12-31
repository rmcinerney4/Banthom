// Decisions: every market-and-side DIINE's research engine reviews in depth becomes a decision record,
// whatever the verdict (Top, Developing or rejected). A record is opened the first time the market is
// reviewed and stays the same decision while DIINE keeps re-evaluating it; it closes when the market
// resolves. The record keeps:
//   - at opening, everything DIINE knew: prices, the order book read, the estimate of every engine, the
//     scores, gates, challenges, linked news with original times, resolution rules (journal, compressed);
//   - revisions whenever the verdict, the probability or the price changes materially;
//   - the outcome, the closing price and the return a $100 stake at the opening executable price would
//     have made, for rejected candidates too (the missed-opportunity record).
import { round } from '../research/math.mjs';
import { jsonOr } from './db.mjs';
import crypto from 'node:crypto';

const H = 3600e3;
const TIER_RANK = { rejected: 0, developing: 1, top: 2 };
const FRESH_RANK = { new: 0, recent: 1, recycled: 2 };
const REACT_RANK = { priced: 4, partly: 3, moved: 2, 'little change': 1, 'not yet': 0 };
export { TIER_RANK };

export function featuresOf({ c, s, q, rv, tier }, now = Date.now()) {
  const m = c.market;
  const fill = c.execution && c.execution.fill && c.execution.fill.ok ? c.execution.fill : null;
  const news = c.news || [];
  const outlets = new Set(news.flatMap((n) => n.outlets || [n.domain]).filter(Boolean));
  const fresh = news.length ? news.map((n) => n.freshness).sort((a, b) => (FRESH_RANK[a] ?? 1) - (FRESH_RANK[b] ?? 1))[0] : null;
  const allRecycled = news.length && news.every((n) => n.freshness === 'recycled');
  const reactions = news.map((n) => n.reaction && n.reaction.known ? n.reaction.verdict : null).filter(Boolean).sort((a, b) => (REACT_RANK[b] ?? 0) - (REACT_RANK[a] ?? 0));
  const sideSign = c.side === 'yes' ? 1 : -1;
  const exp = s.experimental;
  return {
    venue: m.venue, category: m.category, origin: c.origin, side: c.side, tier,
    sidePrice: s.ev ? s.ev.costCents : c.side === 'yes' ? m.ask : m.bid != null ? 100 - m.bid : null,
    pm: m.mid != null ? round(m.mid / 100, 4) : null,
    pSide: s.probability.moved ? round(c.side === 'yes' ? s.probability.p : 1 - s.probability.p, 4) : null,
    qSide: exp ? round(c.side === 'yes' ? exp.q : 1 - exp.q, 4) : null,
    edgeCents: s.ev ? s.ev.edgeCents : s.evExperimental ? s.evExperimental.edgeCents : null,
    evPerDollar: s.ev ? s.ev.perDollar : s.evExperimental ? s.evExperimental.perDollar : null,
    families: s.evidence.families.map((f) => f.family), trustedFamilies: s.evidence.trustedFamilies, against: s.evidence.against.length,
    modelConfidence: s.modelConfidence.level, engines: c.estimates.map((e) => `${e.engine}:${e.status}`),
    hoursToClose: m.closes ? round((m.closes - now) / H, 1) : null,
    spread: c.execution ? c.execution.spread : null, depth2cUsd: fill ? fill.depth2cUsd : null, execGrade: c.execution ? c.execution.grade : null,
    resolutionLevel: c.resolution ? c.resolution.level : null, resolutionFlags: c.resolution ? c.resolution.flags.map((f) => f.key) : [],
    newsCount: news.length, newsFreshness: allRecycled ? 'recycled' : fresh, newsSources: outlets.size, newsMaxRepeats: news.reduce((a, n) => Math.max(a, n.repeats || 1), 0),
    reaction: reactions[0] || null, preMove24: m.ch24 != null ? round(sideSign * m.ch24, 2) : null,
    concerns: rv.challenges.filter((x) => x.verdict !== 'pass').map((x) => x.key), failedGates: q.failed, rejects: q.rejects.map((r) => r.key),
    fact: c.factInfo ? { id: c.factInfo.fact.id, implied: c.factInfo.implied } : null,
  };
}

// The compact record of what DIINE knew, for the journal: numbers and verdicts in full, prose trimmed.
// Rejected candidates keep a shorter record (features, prices, estimates and the reasons).
const cut = (t, n) => (t == null ? null : String(t).length > n ? `${String(t).slice(0, n - 1)}…` : String(t));
export function snapshotOf(view, c, features) {
  const m = c.market;
  const base = {
    features,
    market: { id: m.id, venue: m.venue, ticker: m.ticker, label: m.label, eventTitle: m.eventTitle, event: m.event, category: m.category, bid: m.bid, ask: m.ask, mid: m.mid, ch24: m.ch24, usd24: m.usd24, closes: m.closes, observedAt: m.observedAt, url: m.url },
    tier: view.tier, action: view.action, origin: c.origin, probability: view.probability, marketProbability: view.marketProbability,
    experimental: view.experimental ? { q: view.experimental.q } : null, edge: view.edge, edgeExperimental: view.edgeExperimental, ev: view.ev,
    estimates: (view.estimates || []).map((e) => ({ engine: e.engine, family: e.family, q: e.q, lo: e.lo, hi: e.hi, status: e.status, publishWeight: e.publishWeight, text: cut(e.text, 220) })),
    signals: (c.signals || []).map((x) => ({ family: x.family, engine: x.engine, direction: x.direction, validated: !!x.validated, text: cut(x.text, 160) })),
    rejects: (view.rejects || []).map((r) => ({ key: r.key, text: cut(r.text, 160) })),
    gates: (view.gates || []).map((g) => ({ key: g.key, status: g.status, value: g.value ?? null })),
    execution: view.execution ? { grade: view.execution.grade, spread: view.execution.spread, bookAgeS: view.execution.bookAgeS, fill: view.execution.fill && view.execution.fill.ok ? { avgCents: view.execution.fill.avgCents, allInCents: view.execution.fill.allInCents, bestCents: view.execution.fill.bestCents, depth2cUsd: view.execution.fill.depth2cUsd, filled: view.execution.fill.filled, feesUsd: view.execution.fill.feesUsd } : null } : null,
    resolution: c.resolution ? { level: c.resolution.level, flags: (c.resolution.flags || []).map((f) => f.key), source: cut(c.resolution.source, 120) } : null,
    news: (c.news || []).map((n) => ({ id: n.id, title: cut(n.title, 140), url: n.url, domain: n.domain, tier: n.tier, originalAt: n.originalAt, firstSeenAt: n.firstSeenAt, freshness: n.freshness, repeats: n.repeats, sources: n.sources, reaction: n.reaction ? { known: n.reaction.known, verdict: n.reaction.verdict || null, move: n.reaction.move ?? null, incorporated: n.reaction.incorporated ?? null } : null })),
    fact: c.factInfo ? { id: c.factInfo.fact.id, title: cut(c.factInfo.fact.title, 140), url: c.factInfo.fact.url, publishedAt: c.factInfo.fact.publishedAt, implied: c.factInfo.implied, text: cut(c.factInfo.fact.text, 200) } : null,
  };
  if (view.tier === 'rejected') return { ...base, why: (view.why || []).map((w) => cut(w, 160)).slice(0, 6) };
  return {
    ...base, thesis: cut(view.thesis, 400), counterargument: cut(view.counterargument, 400), invalidation: (view.invalidation || []).map((x) => cut(x, 160)),
    evidence: { grade: view.evidence.grade, families: (view.evidence.families || []).map((f) => ({ family: f.family, engine: f.engine, trusted: f.trusted })), against: (view.evidence.against || []).map((a) => ({ family: a.family, engine: a.engine, trusted: a.trusted, text: cut(a.text, 160) })) },
    challenges: (view.challenges || []).map((x) => ({ key: x.key, verdict: x.verdict, finding: cut(x.finding, 200) })),
    sensitivity: view.sensitivity ? { worstEV: view.sensitivity.worstEV, cases: (view.sensitivity.cases || []).map((k) => ({ label: cut(k.label, 60), ev: k.ev })) } : null,
    sources: (view.sources || []).slice(0, 10).map((x) => ({ label: cut(x.label, 100), url: x.url, at: x.at || null, tier: x.tier || null })),
  };
}
const light = (view, c, features) => ({ tier: view.tier, p: view.probability ? view.probability.p : null, q: view.experimental ? view.experimental.q : null, mid: c.market.mid, bid: c.market.bid, ask: c.market.ask, cost: view.ev ? view.ev.costCents : null, ev: view.ev ? view.ev.perDollar : view.edgeExperimental ? view.edgeExperimental.perDollar : null, failedGates: features.failedGates, rejects: features.rejects, concerns: features.concerns });

export function createDecisionBook(db) {
  const q = {
    openFor: db.prepare("SELECT * FROM decisions WHERE market = ? AND side = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1"),
    ins: db.prepare(`INSERT INTO decisions (id, market, venue, ticker, event, category, side, title, origin, opened_at, last_at, closes, first_tier, best_tier, tier, evaluations,
      p0, pm0, q0, cost0, ev0, evlo0, edge0, p_last, pm_last, cost_last, cost_min, mid_last, mid_last_at, reasons, features, rec_id, imported)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    upd: db.prepare(`UPDATE decisions SET last_at = ?, tier = ?, best_tier = ?, evaluations = evaluations + 1, p_last = ?, pm_last = ?, cost_last = ?,
      cost_min = CASE WHEN ? IS NOT NULL AND (cost_min IS NULL OR ? < cost_min) THEN ? ELSE cost_min END, mid_last = ?, mid_last_at = ?, closes = COALESCE(?, closes),
      rec_id = COALESCE(rec_id, ?), cost0 = COALESCE(cost0, ?), ev0 = COALESCE(ev0, ?), evlo0 = COALESCE(evlo0, ?) WHERE id = ?`),
    get: db.prepare('SELECT * FROM decisions WHERE id = ?'),
    resolve: db.prepare("UPDATE decisions SET status = 'resolved', outcome = ?, resolved_at = ?, close_mid = ?, sim_return = ? WHERE id = ? AND status = 'open'"),
    lastMeta: db.prepare("SELECT seq, at, data FROM journal WHERE subject = ? AND kind IN ('decision.opened', 'decision.revised') ORDER BY seq DESC LIMIT 1"),
    dueOpen: db.prepare("SELECT * FROM decisions WHERE status = 'open' AND (closes IS NULL OR closes < ?) ORDER BY closes LIMIT ?"),
    staleOpen: db.prepare("SELECT * FROM decisions WHERE status = 'open' AND last_at < ? ORDER BY last_at LIMIT ?"),
    resolvedSince: db.prepare("SELECT * FROM decisions WHERE status = 'resolved' AND resolved_at >= ? ORDER BY resolved_at"),
    resolvedAll: db.prepare("SELECT id, market, side, category, origin, venue, event, opened_at, resolved_at, first_tier, best_tier, cost0, sim_return, outcome, p0, pm0, q0, features, title FROM decisions WHERE status = 'resolved' AND sim_return IS NOT NULL ORDER BY resolved_at DESC LIMIT ?"),
  };
  const decisionId = (market, side, at) => `d${at.toString(36)}${crypto.createHash('sha1').update(`${market}|${side}`).digest('hex').slice(0, 6)}`;

  // Record one research evaluation. Returns the decision id and whether it was new. A decision is one
  // episode of attention to a market and side: it continues while DIINE keeps evaluating it and a new one
  // opens if DIINE comes back to the market more than a week after it last looked (the old one stays open
  // until the market resolves, so both are graded).
  const GAP = 7 * 24 * H;
  function record({ c, s, q: qual, rv, view, tier, recId = null }, now = Date.now()) {
    const features = featuresOf({ c, s, q: qual, rv, tier }, now);
    const m = c.market;
    const pYes = s.probability.moved ? s.probability.p : null;
    const cost = s.ev ? s.ev.costCents : null;
    const ev = s.ev ? s.ev.perDollar : s.evExperimental ? s.evExperimental.perDollar : null;
    const evLo = s.ev ? s.ev.perDollarLo : s.evExperimental ? s.evExperimental.perDollarLo : null;
    const found = q.openFor.get(m.id, c.side);
    const existing = found && now - found.last_at <= GAP ? found : null;
    const cur = light(view, c, features);
    return db.tx(() => {
      if (!existing) {
        const id = decisionId(m.id, c.side, now);
        const reasons = { failedGates: qual.failed, rejects: qual.rejects, concerns: features.concerns };
        q.ins.run(id, m.id, m.venue, m.ticker, m.event || null, m.category || null, c.side, view.title, c.origin, now, now, m.closes || null, tier, tier, tier,
          pYes, m.mid != null ? m.mid / 100 : null, s.experimental ? s.experimental.q : null, cost, ev, evLo, features.edgeCents,
          pYes, m.mid != null ? m.mid / 100 : null, cost, cost, m.mid, now, JSON.stringify(reasons), JSON.stringify(features), recId, 0);
        db.append('decision.opened', id, { ...snapshotOf(view, c, features), light: cur, previousEpisode: found ? found.id : null }, now);
        return { id, created: true, features };
      }
      const best = TIER_RANK[tier] > TIER_RANK[existing.best_tier || 'rejected'] ? tier : existing.best_tier;
      q.upd.run(now, tier, best, pYes, m.mid != null ? m.mid / 100 : null, cost, cost, cost, cost, m.mid, now, m.closes || null, recId, cost, ev, evLo, existing.id);
      // Revisions are kept for decisions DIINE published at some point (Top or Developing): when the verdict,
      // the probability, the price or the failed gates change materially, and otherwise every 12 hours.
      // A decision that was only ever rejected keeps its opening record and, later, its outcome.
      if (TIER_RANK[best] > 0) {
        const lastRow = q.lastMeta.get(existing.id);
        const lastAt = lastRow ? lastRow.at : 0;
        const last = lastRow ? (db.unpack(lastRow.data) || {}).light || null : null;
        const tierChanged = !last || last.tier !== tier;
        const material = tierChanged || Math.abs((last.p ?? 0) - (cur.p ?? 0)) >= 0.02 || Math.abs((last.q ?? 0) - (cur.q ?? 0)) >= 0.03
          || (cur.cost != null && last.cost != null && Math.abs(cur.cost - last.cost) >= 3) || (cur.cost == null) !== (last.cost == null)
          || JSON.stringify(last.failedGates || []) !== JSON.stringify(cur.failedGates || []);
        if (tierChanged || (material && now - lastAt >= H) || now - lastAt >= 12 * H) db.append('decision.revised', existing.id, tierChanged && TIER_RANK[tier] > 0 ? { ...snapshotOf(view, c, features), light: cur, revision: true } : { light: cur, revision: true, periodic: !material }, now);
      }
      return { id: existing.id, created: false, features };
    });
  }

  // Import the research engine 1.0 ledger (Top and Developing recommendations, recorded live since Dec 30).
  // Each keeps its original publication time and is marked imported; 1.0 did not record rejected candidates.
  function importLedger(records, now = Date.now()) {
    let n = 0;
    db.tx(() => {
      for (const r of records || []) {
        if (!r || !r.id || !r.market) continue;
        if (db.prepare('SELECT 1 FROM decisions WHERE rec_id = ? LIMIT 1').get(r.id)) continue;
        const id = `d${r.publishedAt.toString(36)}${crypto.createHash('sha1').update(`${r.market.id}|${r.side}|imp`).digest('hex').slice(0, 6)}`;
        const features = { venue: r.market.venue, category: r.market.category, origin: r.primaryEngine, side: r.side, tier: r.firstTier, sidePrice: r.execPriceCents, pm: r.priceAtPublish != null ? round(r.priceAtPublish / 100, 4) : null,
          pSide: r.p != null && r.confidence !== 'experimental' ? round(r.side === 'yes' ? r.p : 1 - r.p, 4) : null, qSide: r.experimentalQ != null ? round(r.side === 'yes' ? r.experimentalQ : 1 - r.experimentalQ, 4) : null,
          evPerDollar: r.ev, families: r.families || [], engines: r.engines || [], modelConfidence: r.confidence, hoursToClose: r.market.closes ? round((r.market.closes - r.publishedAt) / H, 1) : null, execGrade: r.executionGrade, newsCount: (r.news || []).length, imported: true };
        const resolved = r.outcome === 'yes' || r.outcome === 'no';
        db.prepare(`INSERT INTO decisions (id, market, venue, ticker, event, category, side, title, origin, opened_at, last_at, closes, first_tier, best_tier, tier, evaluations, p0, pm0, q0, cost0, ev0, evlo0,
          p_last, pm_last, cost_last, cost_min, mid_last, reasons, features, rec_id, imported, status, outcome, resolved_at, close_mid, sim_return)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`).run(...[
          id, r.market.id, r.market.venue, r.market.ticker, r.market.event || null, r.market.category || null, r.side, r.market.eventTitle && r.market.label && r.market.eventTitle !== r.market.label ? `${r.market.eventTitle}: ${r.market.label}` : r.market.eventTitle || r.market.label,
          r.primaryEngine || null, r.publishedAt, r.lastSeenAt || r.publishedAt, r.market.closes || null, r.firstTier, r.tier, (r.current && r.current.tier) || r.tier, r.evaluations || 1,
          r.confidence !== 'experimental' ? r.p : null, r.priceAtPublish != null ? r.priceAtPublish / 100 : null, r.experimentalQ, r.execPriceCents, r.ev, r.evLo,
          r.current ? r.current.p : r.p, r.current && r.current.price != null ? r.current.price / 100 : null, r.execPriceCents, r.execPriceCents, r.closePrice ?? (r.current ? r.current.price : null),
          JSON.stringify({ imported: true }), JSON.stringify(features), r.id, resolved ? 'resolved' : 'open', resolved ? r.outcome : null, resolved ? r.resolvedAt : null, resolved ? r.closePrice : null, resolved ? r.simReturn : null].map((v) => (v === undefined ? null : v)));
        db.append('decision.imported', id, { ledgerRecord: r, importedAt: now }, now);
        n++;
      }
    });
    cache.at = 0;
    return n;
  }

  // Price trail for open decisions: the Yes mid 1, 6 and 24 hours after DIINE first looked (markouts, the
  // measure of whether the market later moved toward DIINE's side), and the latest mid, every 30 minutes,
  // until ten minutes before the close.
  const trackQ = {
    open: db.prepare("SELECT id, market, opened_at, closes, mo1, mo6, mo24, mid_last_at FROM decisions WHERE status = 'open'"),
    mo: { 1: db.prepare('UPDATE decisions SET mo1 = ? WHERE id = ?'), 6: db.prepare('UPDATE decisions SET mo6 = ? WHERE id = ?'), 24: db.prepare('UPDATE decisions SET mo24 = ? WHERE id = ?') },
    mid: db.prepare('UPDATE decisions SET mid_last = ?, mid_last_at = ? WHERE id = ?'),
  };
  function track(rowOf, now = Date.now()) {
    let n = 0;
    db.tx(() => {
      for (const d of trackQ.open.all()) {
        if (d.closes && now > d.closes - 10 * 60e3) continue;
        const row = rowOf(d.market);
        if (!row || row.mid == null) continue;
        for (const h of [1, 6, 24]) {
          if (d[`mo${h}`] == null && now >= d.opened_at + h * H && now < d.opened_at + (h + 6) * H) { trackQ.mo[h].run(row.mid, d.id); n++; }
        }
        if (!d.mid_last_at || now - d.mid_last_at >= 30 * 60e3) { trackQ.mid.run(row.mid, now, d.id); n++; }
      }
    });
    return n;
  }

  // The return a stake at the opening executable price made: payout $1 per contract if the side won.
  const simReturn = (side, cost, outcome) => (cost > 0 && cost < 100 ? ((outcome === side ? 100 : 0) - cost) / cost : null);
  function resolve(id, { outcome, at, closeMid = null }, now = Date.now()) {
    const d = q.get.get(id);
    if (!d || d.status !== 'open') return null;
    const isVoid = outcome === 'void';
    const r = isVoid ? 0 : simReturn(d.side, d.cost0, outcome);
    return db.tx(() => {
      if (isVoid) db.prepare("UPDATE decisions SET status = 'void', outcome = 'void', resolved_at = ?, close_mid = ?, sim_return = 0 WHERE id = ? AND status = 'open'").run(at, closeMid ?? d.mid_last, id);
      else q.resolve.run(outcome, at, closeMid ?? d.mid_last, r, id);
      db.append('decision.resolved', id, { outcome, at, closeMid: closeMid ?? d.mid_last, simReturn: r, cost0: d.cost0, side: d.side }, now);
      cache.at = 0;
      return q.get.get(id);
    });
  }

  // Similar resolved decisions: a weighted match on what was known at the time (Gower-style, explainable).
  let cache = { at: 0, rows: [] };
  function resolvedRows(limit = 5000) {
    if (Date.now() - cache.at > 10 * 60e3) cache = { at: Date.now(), rows: q.resolvedAll.all(limit).map((r) => ({ ...r, features: jsonOr(r.features, {}) })) };
    return cache.rows;
  }
  function similarity(a, b) {
    let s = 0; let w = 0;
    const add = (weight, v) => { w += weight; s += weight * v; };
    add(2, a.category && a.category === b.category ? 1 : 0);
    add(2, a.origin && a.origin === b.origin ? 1 : 0);
    add(1, a.venue === b.venue ? 1 : 0);
    add(0.5, a.side === b.side ? 1 : 0);
    add(1, a.sidePrice != null && b.sidePrice != null ? Math.max(0, 1 - Math.abs(a.sidePrice - b.sidePrice) / 20) : 0);
    add(1, a.hoursToClose > 0 && b.hoursToClose > 0 ? Math.max(0, 1 - Math.abs(Math.log(a.hoursToClose / b.hoursToClose)) / 2) : 0);
    const fa = new Set(a.families || []); const fb = new Set(b.families || []);
    const inter = [...fa].filter((x) => fb.has(x)).length; const uni = new Set([...fa, ...fb]).size;
    add(1.5, uni ? inter / uni : 1);
    add(0.5, a.newsFreshness === b.newsFreshness ? 1 : 0);
    add(0.5, a.resolutionLevel === b.resolutionLevel ? 1 : 0);
    add(0.5, a.reaction === b.reaction ? 1 : 0);
    return s / w;
  }
  function similar(features, { k = 8, exclude = null, before = Infinity } = {}) {
    const rows = resolvedRows().filter((r) => r.id !== exclude && r.opened_at < before);
    const scored = rows.map((r) => ({ r, sim: similarity(features, r.features) })).filter((x) => x.sim >= 0.55).sort((a, b) => b.sim - a.sim).slice(0, k);
    const rets = scored.map((x) => x.r.sim_return).filter((x) => x != null);
    return {
      n: scored.length, won: scored.filter((x) => x.r.outcome === x.r.side).length,
      meanReturn: rets.length ? round(rets.reduce((a, b) => a + b, 0) / rets.length, 4) : null,
      cases: scored.map((x) => ({ id: x.r.id, title: x.r.title, side: x.r.side, outcome: x.r.outcome, won: x.r.outcome === x.r.side, simReturn: round(x.r.sim_return, 4), similarity: round(x.sim, 2), tier: x.r.best_tier, openedAt: x.r.opened_at })),
    };
  }
  return { record, importLedger, track, resolve, similar, resolvedRows, get: (id) => q.get.get(id), dueOpen: (now, n) => q.dueOpen.all(now, n), staleOpen: (t, n) => q.staleOpen.all(t, n), resolvedSince: (t) => q.resolvedSince.all(t), simReturn, invalidate: () => { cache.at = 0; } };
}
