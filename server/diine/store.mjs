// DIINE's on-disk store: SQLite through Node's built-in node:sqlite (no package to install), in a file next
// to DIINE's other files on the Railway volume. It keeps the calibration samples (which grow every day and
// are queried by venue) and small JSON values. When node:sqlite isn't available (Node older than 22.13),
// `ok` is false and callers fall back to their JSON files.
import fs from 'node:fs';
import path from 'node:path';

const SAMPLE_COLS = ['venue', 'market', 'event', 'category', 'closes', 'h', 't', 'p', 'bid', 'ask', 'spread', 'y'];

export async function openStore(file, log = console.log) {
  let sqlite;
  // node:sqlite prints an "experimental" warning on Node 22; keep the logs clean of that one line only.
  const listeners = process.listeners('warning');
  process.removeAllListeners('warning');
  const keep = (w) => { if (!(w && w.name === 'ExperimentalWarning' && /SQLite/i.test(String(w.message)))) for (const l of listeners) l(w); };
  process.on('warning', keep);
  try { sqlite = await import('node:sqlite'); } catch (err) {
    log(`[diine] store: node:sqlite unavailable on Node ${process.version} (${err.message}); using JSON files`);
    return { ok: false, reason: err.message };
  } finally {
    setTimeout(() => { process.removeListener('warning', keep); for (const l of listeners) process.on('warning', l); }, 0);
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new sqlite.DatabaseSync(file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS calib_samples (
        venue TEXT NOT NULL, market TEXT NOT NULL, event TEXT, category TEXT, closes INTEGER NOT NULL, h INTEGER NOT NULL,
        t INTEGER, p REAL NOT NULL, bid REAL, ask REAL, spread REAL, y INTEGER NOT NULL,
        PRIMARY KEY (market, h)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS calib_by_venue ON calib_samples (venue, closes);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL);
    `);
    const ins = db.prepare(`INSERT OR REPLACE INTO calib_samples (${SAMPLE_COLS.join(', ')}) VALUES (${SAMPLE_COLS.map(() => '?').join(', ')})`);
    const all = db.prepare('SELECT * FROM calib_samples ORDER BY closes');
    const getM = db.prepare('SELECT v FROM meta WHERE k = ?');
    const setM = db.prepare('INSERT OR REPLACE INTO meta (k, v, at) VALUES (?, ?, ?)');
    const count = db.prepare('SELECT COUNT(*) AS n FROM calib_samples');
    log(`[diine] store: SQLite at ${file} (Node ${process.version}), ${count.get().n} calibration samples`);
    return {
      ok: true,
      file,
      addCalibSamples(rows) {
        db.exec('BEGIN');
        try { for (const r of rows) ins.run(...SAMPLE_COLS.map((c) => (r[c] === undefined ? null : r[c]))); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
      },
      calibSamples() { return all.all().map((r) => ({ ...r, hours: r.h })); },
      getMeta(k) { const r = getM.get(k); if (!r) return null; try { return JSON.parse(r.v); } catch { return null; } },
      setMeta(k, v) { setM.run(k, JSON.stringify(v), Date.now()); },
      stats() { return { samples: count.get().n, bytes: (() => { try { return fs.statSync(file).size; } catch { return null; } })() }; },
      close() { db.close(); },
    };
  } catch (err) {
    log(`[diine] store: could not open ${file}: ${err.message}; using JSON files`);
    return { ok: false, reason: err.message };
  }
}
