// Where the sports engine keeps what must outlive a restart: shadow predictions (frozen once made, graded
// once) and cases (regression tests, blocked estimates, investigations, owner reports; append-only). In
// the DIINE Lab database when it is available, otherwise in memory with a note that nothing persists.
import crypto from 'node:crypto';

const jsonOr = (s, d = null) => { if (s == null) return d; try { return JSON.parse(s); } catch { return d; } };
const caseRow = (r) => r && ({ id: r.id, at: r.at, kind: r.kind, source: r.source, category: r.category, league: r.league, marketKind: r.market_kind, game: r.game, market: r.market, title: r.title, data: jsonOr(r.data, {}), feedback: r.feedback });

export function createSportsStore() {
  let db = null; let q = null;
  const mem = { preds: new Map(), cases: new Map() };
  function attach(labDb) {
    if (!labDb || db) return;
    db = labDb;
    q = {
      predIns: db.prepare('INSERT OR IGNORE INTO sports_predictions (id, model, league, kind, market, game, series, at, game_date, q, pm, bid, ask, y, graded_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      predGrade: db.prepare('UPDATE sports_predictions SET y = ?, graded_at = ? WHERE market = ? AND y IS NULL'),
      predPending: db.prepare('SELECT series, MIN(game_date) AS since, COUNT(*) AS n FROM sports_predictions WHERE y IS NULL AND game_date < ? GROUP BY series'),
      predGraded: db.prepare('SELECT model, league, kind, game, market, q, pm, bid, ask, y, at, source FROM sports_predictions WHERE y IS NOT NULL AND at >= ?'),
      predCounts: db.prepare("SELECT model, league, kind, COUNT(*) AS n, SUM(y IS NOT NULL) AS graded, COUNT(DISTINCT game) AS games, SUM(source = 'replay') AS replay FROM sports_predictions GROUP BY model, league, kind"),
      replayedGames: db.prepare("SELECT DISTINCT game FROM sports_predictions WHERE source = 'replay'"),
      predForMarket: db.prepare('SELECT model, at, q, pm, y, source FROM sports_predictions WHERE market = ? ORDER BY at'),
      caseIns: db.prepare('INSERT OR IGNORE INTO sports_cases (id, at, kind, source, category, league, market_kind, game, market, title, data, feedback) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      caseGet: db.prepare('SELECT * FROM sports_cases WHERE id = ?'),
      casesOf: db.prepare('SELECT * FROM sports_cases WHERE kind = ? ORDER BY at DESC LIMIT ?'),
      casesAll: db.prepare('SELECT * FROM sports_cases ORDER BY at DESC LIMIT ?'),
      caseCounts: db.prepare('SELECT kind, COUNT(*) AS n FROM sports_cases GROUP BY kind'),
    };
    // Anything recorded before the database opened moves into it.
    for (const p of mem.preds.values()) insPred(p);
    for (const c of mem.cases.values()) insertCase(c);
    mem.preds.clear(); mem.cases.clear();
  }
  function insPred(p) { q.predIns.run(p.id, p.model, p.league, p.kind, p.market, p.game, p.series, p.at, p.gameDate, p.q, p.pm, p.bid ?? null, p.ask ?? null, p.y ?? null, p.y == null ? null : (p.gradedAt || Date.now()), p.source || 'forward'); }
  function insertCase(c) {
    const id = c.id || `sx${Date.now().toString(36)}${crypto.createHash('sha1').update(`${c.kind}|${c.title}|${Math.random()}`).digest('hex').slice(0, 6)}`;
    const row = { ...c, id, at: c.at || Date.now() };
    if (!db) { if (!mem.cases.has(id)) mem.cases.set(id, row); return mem.cases.get(id); }
    const r = q.caseIns.run(id, row.at, row.kind, row.source, row.category || null, row.league || null, row.marketKind || null, row.game || null, row.market || null, String(row.title).slice(0, 300), JSON.stringify(row.data || {}), row.feedback || null);
    if (r.changes) db.append(`sports.${row.kind}`, id, { source: row.source, category: row.category || null, league: row.league || null, game: row.game || null, market: row.market || null, title: row.title }, row.at);
    return caseRow(q.caseGet.get(id));
  }
  return {
    attach, persistent: () => !!db,
    // One prediction per (model, market, ET day): the id makes repeats a no-op. Historical replays carry
    // their outcome from the start (source 'replay'); forward predictions are graded at settlement.
    predict(p) {
      const id = `${p.model}|${p.market}|${p.day}`;
      if (!db) { if (!mem.preds.has(id)) mem.preds.set(id, { source: 'forward', ...p, id }); if (mem.preds.size > 5000) mem.preds.delete(mem.preds.keys().next().value); return; }
      insPred({ ...p, id });
    },
    replayedGames() { if (!db) return new Set([...mem.preds.values()].filter((p) => p.source === 'replay').map((p) => p.game)); return new Set(q.replayedGames.all().map((r) => r.game)); },
    grade(market, y, at = Date.now()) {
      if (!db) { let n = 0; for (const p of mem.preds.values()) if (p.market === market && p.y == null) { p.y = y; p.gradedAt = at; n++; } return n; }
      return db.tx(() => q.predGrade.run(y, at, market).changes);
    },
    pending(today) { if (!db) { const g = new Map(); for (const p of mem.preds.values()) if (p.y == null && p.gameDate < today) { const e = g.get(p.series) || { series: p.series, since: p.gameDate, n: 0 }; e.n++; if (p.gameDate < e.since) e.since = p.gameDate; g.set(p.series, e); } return [...g.values()]; } return q.predPending.all(today); },
    graded(sinceMs = 0) { if (!db) return [...mem.preds.values()].filter((p) => p.y != null && p.at >= sinceMs); return q.predGraded.all(sinceMs); },
    counts() { if (!db) { const g = new Map(); for (const p of mem.preds.values()) { const k = `${p.model}|${p.league}|${p.kind}`; const e = g.get(k) || { model: p.model, league: p.league, kind: p.kind, n: 0, graded: 0, replay: 0, gamesSet: new Set() }; e.n++; if (p.y != null) e.graded++; if (p.source === 'replay') e.replay++; e.gamesSet.add(p.game); g.set(k, e); } return [...g.values()].map(({ gamesSet, ...e }) => ({ ...e, games: gamesSet.size })); } return q.predCounts.all(); },
    forMarket(market) { if (!db) return [...mem.preds.values()].filter((p) => p.market === market).map((p) => ({ model: p.model, at: p.at, q: p.q, pm: p.pm, y: p.y ?? null, source: p.source })); return q.predForMarket.all(market); },
    addCase: insertCase,
    getCase(id) { if (!db) return mem.cases.get(id) || null; return caseRow(q.caseGet.get(id)); },
    cases(kind = null, limit = 200) { if (!db) return [...mem.cases.values()].filter((c) => !kind || c.kind === kind).sort((a, b) => b.at - a.at).slice(0, limit); return (kind ? q.casesOf.all(kind, limit) : q.casesAll.all(limit)).map(caseRow); },
    caseCounts() { if (!db) { const o = {}; for (const c of mem.cases.values()) o[c.kind] = (o[c.kind] || 0) + 1; return o; } return Object.fromEntries(q.caseCounts.all().map((r) => [r.kind, r.n])); },
  };
}
