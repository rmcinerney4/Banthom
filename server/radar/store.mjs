// The Radar's permanent record, in DIINE Lab's SQLite file (tables in server/learning/db.mjs):
//   radar_items        every development first seen (append-only)
//   radar_signals      every piece of evidence the first time it counted for a situation (append-only)
//   radar_assessments  every change of a situation's stage (append-only)
//   radar_predictions  the forward test: when a situation first reaches Developing or higher, the side of
//                      each directly affected market it points to, at the price then. Frozen when made;
//                      the outcome and the prices 1, 6 and 24 hours later are each written once.
//   radar_reviews      post-resolution reviews (append-only)
//   radar_feedback     the owner's feedback (append-only); radar_hypotheses what it turned into
//   radar_cases        historical replays (append-only), with the code version that produced them
//   radar_wallets      a cache of wallet first-activity dates (facts that do not change)
// Each write is also a journal event, so the Lab's hash chain covers the Radar.
import crypto from 'node:crypto';

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const J = (x) => JSON.stringify(x === undefined ? null : x);
const P = (s, d = null) => { if (s == null) return d; try { return JSON.parse(s); } catch { return d; } };

export function createRadarStore() {
  let db = null; let q = null;
  const mem = { items: [], signals: [], assessments: [], predictions: new Map(), reviews: [], feedback: [], hypotheses: new Map(), cases: [], wallets: new Map() };
  function attach(labDb) {
    db = labDb;
    const p = (sql) => db.prepare(sql);
    q = {
      itemIns: p('INSERT OR IGNORE INTO radar_items (id, at, source, kind, title, url, published_at, countries, themes, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      itemCount: p('SELECT COUNT(*) AS n FROM radar_items'),
      itemsSince: p('SELECT * FROM radar_items WHERE at >= ? ORDER BY at DESC LIMIT ?'),
      sigIns: p('INSERT OR IGNORE INTO radar_signals (id, at, situation, grp, kind, market, strength, direction, source_at, text, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      sigFor: p('SELECT * FROM radar_signals WHERE situation = ? ORDER BY at'),
      sigCount: p('SELECT COUNT(*) AS n FROM radar_signals'),
      sigGroups: p('SELECT grp, kind, COUNT(*) AS n FROM radar_signals GROUP BY grp, kind'),
      asIns: p('INSERT INTO radar_assessments (id, at, situation, stage, prev_stage, level, groups, verdict, lean, title, family, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      asFor: p('SELECT * FROM radar_assessments WHERE situation = ? ORDER BY at'),
      asLast: p('SELECT * FROM radar_assessments WHERE situation = ? ORDER BY at DESC LIMIT 1'),
      asCount: p('SELECT COUNT(*) AS n FROM radar_assessments'),
      asRecent: p('SELECT * FROM radar_assessments ORDER BY at DESC LIMIT ?'),
      prIns: p(`INSERT OR IGNORE INTO radar_predictions (id, at, situation, family, stage, level, market, venue, title, category, side, price, ask, closes, first_signal_at, first_group, groups, kinds, restricted, method)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      prOpen: p('SELECT * FROM radar_predictions WHERE y IS NULL AND (closes IS NULL OR closes < ?) ORDER BY closes LIMIT ?'),
      prNeedPx: p('SELECT * FROM radar_predictions WHERE (p1 IS NULL AND at < ?) OR (p6 IS NULL AND at < ?) OR (p24 IS NULL AND at < ?) ORDER BY at LIMIT ?'),
      prGrade: p('UPDATE radar_predictions SET y = ?, resolved_at = ?, graded_at = ? WHERE id = ? AND y IS NULL'),
      prPx: p('UPDATE radar_predictions SET p1 = COALESCE(p1, ?), p6 = COALESCE(p6, ?), p24 = COALESCE(p24, ?), reaction_at = COALESCE(reaction_at, ?) WHERE id = ?'),
      prAll: p('SELECT * FROM radar_predictions ORDER BY at'),
      prFor: p('SELECT * FROM radar_predictions WHERE situation = ? ORDER BY at'),
      prGet: p('SELECT * FROM radar_predictions WHERE id = ?'),
      rvIns: p('INSERT OR IGNORE INTO radar_reviews (id, at, prediction, situation, data) VALUES (?, ?, ?, ?, ?)'),
      rvAll: p('SELECT * FROM radar_reviews ORDER BY at DESC LIMIT ?'),
      rvFor: p('SELECT * FROM radar_reviews WHERE prediction = ?'),
      fbIns: p('INSERT INTO radar_feedback (id, at, situation, tags, text, hypothesis, data) VALUES (?, ?, ?, ?, ?, ?, ?)'),
      fbAll: p('SELECT * FROM radar_feedback ORDER BY at DESC LIMIT ?'),
      fbFor: p('SELECT * FROM radar_feedback WHERE situation = ? ORDER BY at DESC'),
      hyIns: p('INSERT INTO radar_hypotheses (id, created_at, updated_at, source, feedback, text, test, action, status, result, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      hyUpd: p('UPDATE radar_hypotheses SET status = ?, result = ?, updated_at = ? WHERE id = ?'),
      hyApply: p('UPDATE radar_hypotheses SET applied_at = ?, updated_at = ? WHERE id = ? AND applied_at IS NULL'),
      hyAll: p('SELECT * FROM radar_hypotheses ORDER BY created_at DESC LIMIT ?'),
      hyGet: p('SELECT * FROM radar_hypotheses WHERE id = ?'),
      caseIns: p('INSERT INTO radar_cases (id, at, case_id, version, kind, data) VALUES (?, ?, ?, ?, ?, ?)'),
      caseLatest: p('SELECT c.* FROM radar_cases c JOIN (SELECT case_id, MAX(at) AS at FROM radar_cases GROUP BY case_id) m ON c.case_id = m.case_id AND c.at = m.at ORDER BY c.at DESC'),
      caseCount: p('SELECT COUNT(*) AS n FROM radar_cases'),
      wGet: p('SELECT * FROM radar_wallets WHERE address = ?'),
      wPut: p('INSERT OR REPLACE INTO radar_wallets (address, first_seen, markets, pnl, checked_at) VALUES (?, ?, ?, ?, ?)'),
      wCount: p('SELECT COUNT(*) AS n FROM radar_wallets'),
    };
  }
  const tx = (fn) => (db ? db.tx(fn) : fn());
  const journal = (kind, subject, data, at) => { if (db) db.append(kind, subject, data, at); };
  const rowPred = (r) => r && { ...r, groups: P(r.groups, []), kinds: P(r.kinds, []), restricted: !!r.restricted };

  return {
    attach, persistent: () => !!db,
    // Items (developments) the first time they are seen.
    item(it, at) {
      const id = `ri${sha(`${it.source}|${it.url || it.title}`).slice(0, 16)}`;
      if (!db) { if (!mem.items.some((x) => x.id === id)) { mem.items.push({ id, at, ...it }); if (mem.items.length > 2000) mem.items.shift(); } return id; }
      tx(() => { const r = q.itemIns.run(id, at, it.source, it.kind || 'article', String(it.title).slice(0, 400), it.url || null, it.publishedAt || null, J(it.countries || []), J(it.themes || []), J(it.meta || null)); if (r.changes) journal('radar.item', id, { source: it.source, kind: it.kind, title: String(it.title).slice(0, 200), url: it.url || null, publishedAt: it.publishedAt || null }, at); });
      return id;
    },
    itemCount: () => (db ? q.itemCount.get().n : mem.items.length),
    // A signal the first time it counts for a situation (the same evidence again is not a new signal).
    signal(sit, s, at) {
      const id = `rs${sha(`${sit}|${s.group}|${s.kind}|${s.ref ? J(s.ref) : s.text}`).slice(0, 16)}`;
      const row = [id, at, sit, s.group, s.kind, s.ref && s.ref.market ? s.ref.market : null, s.strength, s.direction || 0, s.at || null, String(s.text).slice(0, 600), J(s.ref || null)];
      if (!db) { if (!mem.signals.some((x) => x.id === id)) mem.signals.push({ id, at, situation: sit, grp: s.group, kind: s.kind, market: row[5], strength: s.strength, direction: row[7], source_at: row[8], text: row[9] }); return false; }
      let added = false;
      tx(() => { const r = q.sigIns.run(...row); if (r.changes) { added = true; journal('radar.signal', id, { situation: sit, group: s.group, kind: s.kind, strength: s.strength, sourceAt: s.at || null }, at); } });
      return added;
    },
    signalsFor: (sit) => (db ? q.sigFor.all(sit) : mem.signals.filter((x) => x.situation === sit)),
    signalCount: () => (db ? q.sigCount.get().n : mem.signals.length),
    signalGroups: () => (db ? q.sigGroups.all() : []),
    // A stage change.
    assess(a, at) {
      const id = `ra${at.toString(36)}${sha(`${a.situation}|${a.stage}|${at}`).slice(0, 6)}`;
      const row = [id, at, a.situation, a.stage, a.prevStage || null, a.level, J(a.groups), a.verdict || null, a.lean || 0, a.title || null, a.family || null, J(a.data || null)];
      if (!db) { mem.assessments.push({ id, at, situation: a.situation, stage: a.stage, prev_stage: a.prevStage || null, level: a.level, groups: row[6], verdict: a.verdict, lean: a.lean, title: a.title, family: a.family }); return id; }
      tx(() => { q.asIns.run(...row); journal('radar.assessment', a.situation, { stage: a.stage, prevStage: a.prevStage || null, level: a.level, groups: a.groups, verdict: a.verdict, lean: a.lean }, at); });
      return id;
    },
    assessmentsFor: (sit) => (db ? q.asFor.all(sit) : mem.assessments.filter((x) => x.situation === sit)).map((r) => ({ ...r, groups: P(r.groups, {}) })),
    lastAssessment: (sit) => { const r = db ? q.asLast.get(sit) : [...mem.assessments].reverse().find((x) => x.situation === sit); return r ? { ...r, groups: P(r.groups, {}) } : null; },
    recentAssessments: (n = 40) => (db ? q.asRecent.all(n) : [...mem.assessments].reverse().slice(0, n)).map((r) => ({ ...r, groups: P(r.groups, {}) })),
    assessmentCount: () => (db ? q.asCount.get().n : mem.assessments.length),
    // Forward-test predictions: one per situation, market and stage.
    predict(p, at) {
      const id = `rp${sha(`${p.situation}|${p.market}|${p.stage}`).slice(0, 16)}`;
      const row = [id, at, p.situation, p.family || null, p.stage, p.level, p.market, p.venue || null, String(p.title || '').slice(0, 300), p.category || null, p.side, p.price ?? null, p.ask ?? null, p.closes ?? null, p.firstSignalAt ?? null, p.firstGroup || null, J(p.groups || []), J(p.kinds || []), p.restricted ? 1 : 0, p.method];
      if (!db) { if (!mem.predictions.has(id)) mem.predictions.set(id, { id, at, situation: p.situation, family: p.family, stage: p.stage, level: p.level, market: p.market, venue: p.venue, title: p.title, category: p.category, side: p.side, price: p.price, ask: p.ask, closes: p.closes, first_signal_at: p.firstSignalAt, first_group: p.firstGroup, groups: p.groups || [], kinds: p.kinds || [], restricted: !!p.restricted, method: p.method, y: null }); return id; }
      tx(() => { const r = q.prIns.run(...row); if (r.changes) journal('radar.prediction', id, { situation: p.situation, stage: p.stage, market: p.market, side: p.side, price: p.price ?? null, ask: p.ask ?? null, method: p.method }, at); });
      return id;
    },
    toGrade: (now, n = 40) => (db ? q.prOpen.all(now, n).map(rowPred) : [...mem.predictions.values()].filter((x) => x.y == null && (x.closes == null || x.closes < now)).slice(0, n)),
    needPrices: (now, n = 40) => (db ? q.prNeedPx.all(now - 3600e3, now - 6 * 3600e3, now - 24 * 3600e3, n).map(rowPred) : [...mem.predictions.values()].filter((x) => (x.p1 == null && x.at < now - 3600e3) || (x.p6 == null && x.at < now - 6 * 3600e3) || (x.p24 == null && x.at < now - 24 * 3600e3)).slice(0, n)),
    grade(id, y, resolvedAt, at) {
      if (!db) { const p = mem.predictions.get(id); if (p && p.y == null) { p.y = y; p.resolved_at = resolvedAt; p.graded_at = at; } return; }
      tx(() => { const r = q.prGrade.run(y, resolvedAt, at, id); if (r.changes) journal('radar.graded', id, { y, resolvedAt }, at); });
    },
    prices(id, { p1 = null, p6 = null, p24 = null, reactionAt = null }, at) {
      if (!db) { const p = mem.predictions.get(id); if (p) { p.p1 = p.p1 ?? p1; p.p6 = p.p6 ?? p6; p.p24 = p.p24 ?? p24; p.reaction_at = p.reaction_at ?? reactionAt; } return; }
      tx(() => { q.prPx.run(p1, p6, p24, reactionAt, id); journal('radar.prices', id, { p1, p6, p24, reactionAt }, at); });
    },
    predictions: () => (db ? q.prAll.all().map(rowPred) : [...mem.predictions.values()]),
    predictionsFor: (sit) => (db ? q.prFor.all(sit).map(rowPred) : [...mem.predictions.values()].filter((x) => x.situation === sit)),
    prediction: (id) => (db ? rowPred(q.prGet.get(id)) : mem.predictions.get(id) || null),
    review(pred, data, at) {
      const id = `rr${sha(pred.id).slice(0, 16)}`;
      if (!db) { if (!mem.reviews.some((x) => x.id === id)) mem.reviews.push({ id, at, prediction: pred.id, situation: pred.situation, data }); return id; }
      tx(() => { const r = q.rvIns.run(id, at, pred.id, pred.situation, J(data)); if (r.changes) journal('radar.review', id, { prediction: pred.id, quadrant: data.quadrant }, at); });
      return id;
    },
    reviews: (n = 60) => (db ? q.rvAll.all(n).map((r) => ({ ...r, data: P(r.data, {}) })) : [...mem.reviews].reverse().slice(0, n)),
    reviewFor: (predId) => { const r = db ? q.rvFor.get(predId) : mem.reviews.find((x) => x.prediction === predId); return r ? { ...r, data: typeof r.data === 'string' ? P(r.data, {}) : r.data } : null; },
    feedback(f, at) {
      const id = `rf${at.toString(36)}${sha(`${f.situation}|${at}|${Math.random()}`).slice(0, 6)}`;
      if (!db) { mem.feedback.push({ id, at, situation: f.situation, tags: f.tags, text: f.text, hypothesis: f.hypothesis || null, data: f.data || null }); return id; }
      tx(() => { q.fbIns.run(id, at, f.situation || null, J(f.tags || []), f.text || null, f.hypothesis || null, J(f.data || null)); journal('radar.feedback', id, { situation: f.situation || null, tags: f.tags, hypothesis: f.hypothesis || null }, at); });
      return id;
    },
    feedbackList: (n = 60) => (db ? q.fbAll.all(n).map((r) => ({ ...r, tags: P(r.tags, []), data: P(r.data, null) })) : [...mem.feedback].reverse().slice(0, n)),
    feedbackFor: (sit) => (db ? q.fbFor.all(sit).map((r) => ({ ...r, tags: P(r.tags, []), data: P(r.data, null) })) : mem.feedback.filter((x) => x.situation === sit).reverse()),
    hypothesis(h, at) {
      const id = `rh${at.toString(36)}${sha(`${h.text}|${at}`).slice(0, 6)}`;
      if (!db) { mem.hypotheses.set(id, { id, created_at: at, updated_at: at, source: h.source, feedback: h.feedback || null, text: h.text, test: h.test, action: h.action || null, status: h.status || 'collecting', result: null, applied_at: null }); return id; }
      tx(() => { q.hyIns.run(id, at, at, h.source, h.feedback || null, h.text, J(h.test), J(h.action || null), h.status || 'collecting', null, null); journal('radar.hypothesis', id, { source: h.source, text: h.text, test: h.test, action: h.action || null }, at); });
      return id;
    },
    updateHypothesis(id, status, result, at) {
      if (!db) { const h = mem.hypotheses.get(id); if (h) { h.status = status; h.result = result; h.updated_at = at; } return; }
      tx(() => { q.hyUpd.run(status, J(result), at, id); journal('radar.hypothesis.tested', id, { status, result }, at); });
    },
    applyHypothesis(id, at) {
      if (!db) { const h = mem.hypotheses.get(id); if (h && !h.applied_at) { h.applied_at = at; return true; } return false; }
      let ok = false;
      tx(() => { ok = q.hyApply.run(at, at, id).changes > 0; if (ok) journal('radar.hypothesis.applied', id, {}, at); });
      return ok;
    },
    hypotheses: (n = 60) => (db ? q.hyAll.all(n) : [...mem.hypotheses.values()].reverse().slice(0, n)).map((h) => ({ ...h, test: typeof h.test === 'string' ? P(h.test, {}) : h.test, action: typeof h.action === 'string' ? P(h.action, null) : h.action, result: typeof h.result === 'string' ? P(h.result, null) : h.result })),
    hypothesisGet: (id) => { const h = db ? q.hyGet.get(id) : mem.hypotheses.get(id); return h ? { ...h, test: typeof h.test === 'string' ? P(h.test, {}) : h.test, action: typeof h.action === 'string' ? P(h.action, null) : h.action, result: typeof h.result === 'string' ? P(h.result, null) : h.result } : null; },
    caseResult(caseId, version, kind, data, at) {
      const id = `rc${at.toString(36)}${sha(`${caseId}|${at}`).slice(0, 6)}`;
      if (!db) { mem.cases.push({ id, at, case_id: caseId, version, kind, data }); return id; }
      tx(() => { q.caseIns.run(id, at, caseId, version, kind, J(data)); journal('radar.case', caseId, { version, kind, summary: data && data.summary ? data.summary : null }, at); });
      return id;
    },
    latestCases: () => (db ? q.caseLatest.all().map((r) => ({ ...r, data: P(r.data, {}) })) : Object.values(mem.cases.reduce((m, c) => { if (!m[c.case_id] || m[c.case_id].at < c.at) m[c.case_id] = c; return m; }, {}))),
    caseCount: () => (db ? q.caseCount.get().n : mem.cases.length),
    wallet(address) { const r = db ? q.wGet.get(address) : mem.wallets.get(address); return r ? { firstSeen: r.first_seen, marketsTraded: r.markets, allTimePnl: r.pnl, checkedAt: r.checked_at } : null; },
    putWallet(address, w, at) {
      const row = [address, w.firstSeen ?? null, w.marketsTraded ?? null, w.allTimePnl ?? null, at];
      if (!db) { mem.wallets.set(address, { first_seen: row[1], markets: row[2], pnl: row[3], checked_at: at }); if (mem.wallets.size > 20000) mem.wallets.delete(mem.wallets.keys().next().value); return; }
      q.wPut.run(...row);
    },
    walletCount: () => (db ? q.wCount.get().n : mem.wallets.size),
  };
}
