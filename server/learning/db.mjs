// DIINE's permanent memory: one SQLite file on the Railway volume (node:sqlite, built into Node 22).
//
// Two kinds of tables:
//   - The journal: every event DIINE records (a decision opened or revised, an order, a fill, a settlement,
//     feedback, a postmortem, a model promotion, an autonomy change, a report) as compressed JSON, in order,
//     each row carrying the SHA-256 of the previous row. Triggers make the journal append-only: SQLite
//     refuses UPDATE and DELETE on it. Rewriting history would need editing the file itself, and then the
//     hash chain no longer verifies (integrity()). The head hash is also written to the server log every
//     day, so the log is an outside witness.
//   - Current-state tables (decisions, positions, investigations, models, ...) that the application reads.
//     They change as things happen, always in the same transaction as the journal event that records the
//     change. Records that must never change once written (orders, postmortems, feedback, equity points,
//     reports) get the same append-only triggers as the journal.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const SCHEMA_VERSION = 1;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const APPEND_ONLY = ['journal', 'orders', 'postmortems', 'feedback', 'equity', 'reports', 'model_verdicts', 'sports_cases', 'radar_items', 'radar_signals', 'radar_assessments', 'radar_reviews', 'radar_feedback', 'radar_cases'];

const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA cache_size = -4000;
PRAGMA temp_store = MEMORY;
PRAGMA recursive_triggers = ON;
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, subject TEXT,
  data BLOB NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS journal_kind ON journal (kind, at);
CREATE INDEX IF NOT EXISTS journal_subject ON journal (subject, seq);
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY, market TEXT NOT NULL, venue TEXT, ticker TEXT, event TEXT, category TEXT, side TEXT NOT NULL,
  title TEXT, origin TEXT, opened_at INTEGER NOT NULL, last_at INTEGER NOT NULL, closes INTEGER,
  first_tier TEXT, best_tier TEXT, tier TEXT, evaluations INTEGER NOT NULL DEFAULT 1,
  p0 REAL, pm0 REAL, q0 REAL, cost0 REAL, ev0 REAL, evlo0 REAL, edge0 REAL,
  p_last REAL, pm_last REAL, cost_last REAL, cost_min REAL, mid_last REAL, mid_last_at INTEGER,
  reasons TEXT, features TEXT, rec_id TEXT, imported INTEGER NOT NULL DEFAULT 0,
  mo1 REAL, mo6 REAL, mo24 REAL, checked_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open', outcome TEXT, resolved_at INTEGER, close_mid REAL, sim_return REAL);
CREATE INDEX IF NOT EXISTS decisions_market ON decisions (market, side, status);
CREATE INDEX IF NOT EXISTS decisions_status ON decisions (status, closes);
CREATE INDEX IF NOT EXISTS decisions_opened ON decisions (opened_at);
CREATE INDEX IF NOT EXISTS decisions_resolved ON decisions (resolved_at);
CREATE INDEX IF NOT EXISTS decisions_last ON decisions (last_at);
CREATE INDEX IF NOT EXISTS decisions_rec ON decisions (rec_id);
CREATE TABLE IF NOT EXISTS model_verdicts (
  model TEXT NOT NULL, decision TEXT NOT NULL, tier TEXT NOT NULL, at INTEGER NOT NULL,
  p REAL, p_side REAL, p_side_lo REAL, cost REAL, ev REAL, PRIMARY KEY (model, decision, tier)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY, version TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, parent TEXT,
  created_at INTEGER NOT NULL, config TEXT NOT NULL, origin TEXT, notes TEXT, retired_at INTEGER);
CREATE TABLE IF NOT EXISTS portfolios (
  id TEXT PRIMARY KEY, model TEXT NOT NULL, epoch INTEGER NOT NULL, created_at INTEGER NOT NULL, start_cash REAL NOT NULL,
  cash REAL NOT NULL, peak REAL NOT NULL, day_key TEXT, day_start REAL, breaker TEXT, closed_at INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, portfolio TEXT NOT NULL, decision TEXT, market TEXT NOT NULL, side TEXT NOT NULL, action TEXT NOT NULL,
  decided_at INTEGER NOT NULL, executed_at INTEGER, status TEXT NOT NULL, limit_cents REAL, budget_usd REAL,
  contracts REAL NOT NULL DEFAULT 0, avg_cents REAL, fees_usd REAL NOT NULL DEFAULT 0, cash_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER, reason TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS orders_portfolio ON orders (portfolio, decided_at);
CREATE TABLE IF NOT EXISTS positions (
  id TEXT PRIMARY KEY, portfolio TEXT NOT NULL, market TEXT NOT NULL, side TEXT NOT NULL, decision TEXT,
  venue TEXT, ticker TEXT, event TEXT, title TEXT, category TEXT, origin TEXT, closes INTEGER, groups TEXT,
  opened_at INTEGER NOT NULL, contracts REAL NOT NULL, cost_usd REAL NOT NULL, fees_usd REAL NOT NULL,
  proceeds_usd REAL NOT NULL DEFAULT 0, status TEXT NOT NULL, closed_at INTEGER, outcome TEXT, exit_reason TEXT,
  mark_cents REAL, mark_at INTEGER, p_side REAL, p_side_lo REAL);
CREATE INDEX IF NOT EXISTS positions_portfolio ON positions (portfolio, status);
CREATE INDEX IF NOT EXISTS positions_market ON positions (market, status);
CREATE TABLE IF NOT EXISTS equity (
  portfolio TEXT NOT NULL, at INTEGER NOT NULL, equity REAL NOT NULL, cash REAL NOT NULL, cost_open REAL NOT NULL,
  mark_open REAL NOT NULL, open_positions INTEGER NOT NULL, PRIMARY KEY (portfolio, at)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, target_type TEXT NOT NULL, target_id TEXT, decision TEXT,
  tags TEXT NOT NULL, text TEXT, stance INTEGER, concerns TEXT, investigation TEXT, interpretation TEXT);
CREATE TABLE IF NOT EXISTS investigations (
  id TEXT PRIMARY KEY, opened_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT NOT NULL, source_id TEXT,
  title TEXT NOT NULL, hypothesis TEXT NOT NULL, rule TEXT, status TEXT NOT NULL, cutoff INTEGER NOT NULL,
  discovery TEXT, confirmation TEXT, verdict TEXT, model TEXT, closes_at INTEGER);
CREATE TABLE IF NOT EXISTS postmortems (
  id TEXT PRIMARY KEY, decision TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
  quality TEXT, outcome TEXT, quadrant TEXT, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS postmortems_decision ON postmortems (decision);
CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, investigation TEXT, statement TEXT NOT NULL, evidence TEXT NOT NULL,
  status TEXT NOT NULL, retired_at INTEGER);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, period_start INTEGER, period_end INTEGER, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS reports_kind ON reports (kind, at);
CREATE TABLE IF NOT EXISTS cycles (at INTEGER PRIMARY KEY, ms INTEGER, ok INTEGER NOT NULL, info TEXT);
CREATE TABLE IF NOT EXISTS sports_predictions (
  id TEXT PRIMARY KEY, model TEXT NOT NULL, league TEXT NOT NULL, kind TEXT NOT NULL, market TEXT NOT NULL, game TEXT NOT NULL,
  series TEXT, at INTEGER NOT NULL, game_date TEXT, q REAL NOT NULL, pm REAL, bid REAL, ask REAL, y INTEGER, graded_at INTEGER, source TEXT NOT NULL DEFAULT 'forward');
CREATE INDEX IF NOT EXISTS sports_predictions_open ON sports_predictions (y, game_date);
CREATE INDEX IF NOT EXISTS sports_predictions_model ON sports_predictions (model, league, kind);
CREATE TRIGGER IF NOT EXISTS sports_predictions_frozen BEFORE UPDATE ON sports_predictions
  WHEN OLD.y IS NOT NULL OR NEW.q IS NOT OLD.q OR NEW.pm IS NOT OLD.pm OR NEW.at IS NOT OLD.at OR NEW.market IS NOT OLD.market OR NEW.model IS NOT OLD.model
  BEGIN SELECT RAISE(ABORT, 'a sports prediction cannot be changed once made, and its outcome only once'); END;
CREATE TRIGGER IF NOT EXISTS sports_predictions_kept BEFORE DELETE ON sports_predictions BEGIN SELECT RAISE(ABORT, 'sports predictions are kept'); END;
CREATE TABLE IF NOT EXISTS sports_cases (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, category TEXT, league TEXT, market_kind TEXT,
  game TEXT, market TEXT, title TEXT NOT NULL, data TEXT NOT NULL, feedback TEXT);
CREATE INDEX IF NOT EXISTS sports_cases_kind ON sports_cases (kind, at);
-- Intelligence Radar (server/radar/store.mjs). Everything the Radar saw, concluded and predicted is kept:
-- items, signals, assessments, reviews, feedback and validation replays are append-only; a prediction's
-- terms are frozen when made and its outcome and later prices can each be written once.
CREATE TABLE IF NOT EXISTS radar_items (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT,
  published_at INTEGER, countries TEXT, themes TEXT, data TEXT);
CREATE INDEX IF NOT EXISTS radar_items_at ON radar_items (at);
CREATE TABLE IF NOT EXISTS radar_signals (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, situation TEXT NOT NULL, grp TEXT NOT NULL, kind TEXT NOT NULL, market TEXT,
  strength REAL NOT NULL, direction INTEGER, source_at INTEGER, text TEXT NOT NULL, data TEXT);
CREATE INDEX IF NOT EXISTS radar_signals_sit ON radar_signals (situation, at);
CREATE TABLE IF NOT EXISTS radar_assessments (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, situation TEXT NOT NULL, stage TEXT NOT NULL, prev_stage TEXT, level INTEGER NOT NULL,
  groups TEXT NOT NULL, verdict TEXT, lean INTEGER, title TEXT, family TEXT, data TEXT);
CREATE INDEX IF NOT EXISTS radar_assessments_sit ON radar_assessments (situation, at);
CREATE TABLE IF NOT EXISTS radar_predictions (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, situation TEXT NOT NULL, family TEXT, stage TEXT NOT NULL, level INTEGER NOT NULL,
  market TEXT NOT NULL, venue TEXT, title TEXT, category TEXT, side TEXT NOT NULL, price REAL, ask REAL, closes INTEGER,
  first_signal_at INTEGER, first_group TEXT, groups TEXT, kinds TEXT, restricted INTEGER NOT NULL DEFAULT 0, method TEXT NOT NULL,
  y INTEGER, resolved_at INTEGER, p1 REAL, p6 REAL, p24 REAL, reaction_at INTEGER, graded_at INTEGER);
CREATE INDEX IF NOT EXISTS radar_predictions_open ON radar_predictions (y, closes);
CREATE INDEX IF NOT EXISTS radar_predictions_sit ON radar_predictions (situation, at);
CREATE TRIGGER IF NOT EXISTS radar_predictions_frozen BEFORE UPDATE ON radar_predictions
  WHEN NEW.at IS NOT OLD.at OR NEW.situation IS NOT OLD.situation OR NEW.stage IS NOT OLD.stage OR NEW.level IS NOT OLD.level
    OR NEW.market IS NOT OLD.market OR NEW.side IS NOT OLD.side OR NEW.price IS NOT OLD.price OR NEW.ask IS NOT OLD.ask
    OR NEW.first_signal_at IS NOT OLD.first_signal_at OR NEW.groups IS NOT OLD.groups OR NEW.method IS NOT OLD.method
    OR (OLD.y IS NOT NULL AND (NEW.y IS NOT OLD.y OR NEW.resolved_at IS NOT OLD.resolved_at OR NEW.graded_at IS NOT OLD.graded_at)) OR (OLD.p1 IS NOT NULL AND NEW.p1 IS NOT OLD.p1)
    OR (OLD.p6 IS NOT NULL AND NEW.p6 IS NOT OLD.p6) OR (OLD.p24 IS NOT NULL AND NEW.p24 IS NOT OLD.p24)
    OR (OLD.reaction_at IS NOT NULL AND NEW.reaction_at IS NOT OLD.reaction_at)
  BEGIN SELECT RAISE(ABORT, 'a radar prediction cannot be changed once made; its outcome and later prices are written once'); END;
CREATE TRIGGER IF NOT EXISTS radar_predictions_kept BEFORE DELETE ON radar_predictions BEGIN SELECT RAISE(ABORT, 'radar predictions are kept'); END;
CREATE TABLE IF NOT EXISTS radar_reviews (id TEXT PRIMARY KEY, at INTEGER NOT NULL, prediction TEXT NOT NULL, situation TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS radar_feedback (id TEXT PRIMARY KEY, at INTEGER NOT NULL, situation TEXT, tags TEXT NOT NULL, text TEXT, hypothesis TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS radar_hypotheses (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT NOT NULL, feedback TEXT, text TEXT NOT NULL,
  test TEXT NOT NULL, action TEXT, status TEXT NOT NULL, result TEXT, applied_at INTEGER);
CREATE TABLE IF NOT EXISTS radar_cases (id TEXT PRIMARY KEY, at INTEGER NOT NULL, case_id TEXT NOT NULL, version TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS radar_cases_case ON radar_cases (case_id, at);
CREATE TABLE IF NOT EXISTS radar_wallets (address TEXT PRIMARY KEY, first_seen INTEGER, markets INTEGER, pnl REAL, checked_at INTEGER NOT NULL) WITHOUT ROWID;
`;

export async function openLearningDb(file, { log = console.log } = {}) {
  let sqlite;
  const listeners = process.listeners('warning');
  process.removeAllListeners('warning');
  const keep = (w) => { if (!(w && w.name === 'ExperimentalWarning' && /SQLite/i.test(String(w.message)))) for (const l of listeners) l(w); };
  process.on('warning', keep);
  try { sqlite = await import('node:sqlite'); } catch (err) {
    return { ok: false, reason: `node:sqlite is unavailable on Node ${process.version}: ${err.message}` };
  } finally {
    setTimeout(() => { process.removeListener('warning', keep); for (const l of listeners) process.on('warning', l); }, 0);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec(DDL);
  for (const t of APPEND_ONLY) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
             CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`);
  }
  const st = {};
  const prep = (k, sql) => { st[k] = db.prepare(sql); return st[k]; };
  prep('metaGet', 'SELECT v FROM meta WHERE k = ?');
  prep('metaSet', 'INSERT OR REPLACE INTO meta (k, v, at) VALUES (?, ?, ?)');
  prep('jIns', 'INSERT INTO journal (at, kind, subject, data, prev, hash) VALUES (?, ?, ?, ?, ?, ?)');
  prep('jHead', 'SELECT seq, hash FROM journal ORDER BY seq DESC LIMIT 1');
  prep('jCount', 'SELECT COUNT(*) AS n FROM journal');
  prep('jPage', 'SELECT seq, at, kind, subject, data, prev, hash FROM journal WHERE seq > ? ORDER BY seq LIMIT ?');
  prep('jSubject', 'SELECT seq, at, kind, subject, data FROM journal WHERE subject = ? ORDER BY seq');
  prep('jKinds', 'SELECT seq, at, kind, subject, data FROM journal WHERE kind IN (SELECT value FROM json_each(?)) AND at >= ? ORDER BY seq DESC LIMIT ?');

  const headRow = st.jHead.get();
  let head = headRow ? headRow.hash : 'genesis';
  let depth = 0;
  // Transactions nest by counting: only the outermost BEGIN/COMMIT reach SQLite.
  function tx(fn) {
    if (depth++ === 0) db.exec('BEGIN IMMEDIATE');
    const before = head;
    try {
      const r = fn();
      if (--depth === 0) db.exec('COMMIT');
      return r;
    } catch (err) {
      if (--depth === 0) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } head = before; }
      throw err;
    }
  }
  const pack = (obj) => { const json = JSON.stringify(obj === undefined ? null : obj); return { json, blob: zlib.deflateRawSync(Buffer.from(json)) }; };
  const unpack = (blob) => JSON.parse(zlib.inflateRawSync(Buffer.from(blob)).toString('utf8'));
  const linkHash = (prev, at, kind, subject, json) => sha(`${prev}|${at}|${kind}|${subject || ''}|${sha(json)}`);
  function append(kind, subject, obj, at = Date.now()) {
    const { json, blob } = pack(obj);
    const hash = linkHash(head, at, kind, subject, json);
    st.jIns.run(at, kind, subject || null, blob, head, hash);
    head = hash;
    return hash;
  }
  // Recompute the whole chain. Returns the first row that doesn't verify, if any.
  function integrity() {
    let prev = 'genesis'; let after = 0; let n = 0; let bad = null; const t0 = Date.now();
    for (;;) {
      const rows = st.jPage.all(after, 2000);
      if (!rows.length) break;
      for (const r of rows) {
        n++;
        let json;
        try { json = zlib.inflateRawSync(Buffer.from(r.data)).toString('utf8'); } catch { bad = bad || { seq: r.seq, reason: 'unreadable data' }; prev = r.hash; continue; }
        if (r.prev !== prev) bad = bad || { seq: r.seq, reason: 'chain broken (previous hash does not match)' };
        else if (linkHash(prev, r.at, r.kind, r.subject, json) !== r.hash) bad = bad || { seq: r.seq, reason: 'contents changed (hash does not match)' };
        prev = r.hash;
      }
      after = rows[rows.length - 1].seq;
    }
    const triggers = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%_no_%'").get().n;
    return { ok: !bad, events: n, head: prev, firstProblem: bad, appendOnlyTriggers: triggers, expectedTriggers: APPEND_ONLY.length * 2, checkedAt: Date.now(), ms: Date.now() - t0 };
  }
  // The same check without blocking the server: a page of rows per turn of the event loop.
  async function integrityAsync() {
    let prev = 'genesis'; let after = 0; let n = 0; let bad = null; const t0 = Date.now();
    for (;;) {
      const rows = st.jPage.all(after, 2000);
      if (!rows.length) break;
      for (const r of rows) {
        n++;
        let json;
        try { json = zlib.inflateRawSync(Buffer.from(r.data)).toString('utf8'); } catch { bad = bad || { seq: r.seq, reason: 'unreadable data' }; prev = r.hash; continue; }
        if (r.prev !== prev) bad = bad || { seq: r.seq, reason: 'chain broken (previous hash does not match)' };
        else if (linkHash(prev, r.at, r.kind, r.subject, json) !== r.hash) bad = bad || { seq: r.seq, reason: 'contents changed (hash does not match)' };
        prev = r.hash;
      }
      after = rows[rows.length - 1].seq;
      await new Promise((r) => setImmediate(r));
    }
    const triggers = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%_no_%'").get().n;
    return { ok: !bad, events: n, head: prev, firstProblem: bad, appendOnlyTriggers: triggers, expectedTriggers: APPEND_ONLY.length * 2, checkedAt: Date.now(), ms: Date.now() - t0 };
  }
  const meta = {
    get: (k, d = null) => { const r = st.metaGet.get(k); if (!r) return d; try { return JSON.parse(r.v); } catch { return d; } },
    set: (k, v) => st.metaSet.run(k, JSON.stringify(v), Date.now()),
  };
  if (!meta.get('schema')) meta.set('schema', SCHEMA_VERSION);
  const sizeBytes = () => { try { return fs.statSync(file).size + (fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : 0); } catch { return null; } };
  log(`[lab] database ${file}: ${st.jCount.get().n} journal events, head ${head.slice(0, 12)}`);
  return {
    ok: true, file, raw: db, prepare: (sql) => db.prepare(sql), exec: (sql) => db.exec(sql), tx, append, integrity, integrityAsync, meta, pack, unpack, sizeBytes,
    head: () => head,
    count: () => st.jCount.get().n,
    events: (subject) => st.jSubject.all(subject).map((r) => ({ seq: r.seq, at: r.at, kind: r.kind, subject: r.subject, data: unpack(r.data) })),
    recent: (kinds, sinceMs = 0, limit = 200) => st.jKinds.all(JSON.stringify(kinds), sinceMs, limit).map((r) => ({ seq: r.seq, at: r.at, kind: r.kind, subject: r.subject, data: unpack(r.data) })),
    close: () => { try { db.close(); } catch { /* closed */ } },
  };
}
export const jsonOr = (s, d = null) => { if (s == null) return d; try { return JSON.parse(s); } catch { return d; } };
export const newId = (prefix, key = '') => `${prefix}${Date.now().toString(36)}${crypto.createHash('sha1').update(`${key}|${Math.random()}`).digest('hex').slice(0, 6)}`;
