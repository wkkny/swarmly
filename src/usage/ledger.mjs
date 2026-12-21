// Local usage history: every call Swarmly has seen, kept in ~/.swarmly/usage.sqlite.
// Harnesses delete their own logs (Claude Code prunes transcripts after cleanupPeriodDays), and the
// scan cache is disposable, so totals would drop when logs disappear. The ledger remembers calls
// whose logs are gone. Like the cache, it stores counts, model, day and project name only.
//
// Rows are keyed by (provider, id, legacy) so scope filtering still happens before deduplication.

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const COLUMNS = "provider, id, legacy, day, model, input, cache_write, cache_read, output, project, at, project_id, suggested, alias, unavailable";

function open(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    return setup(file);
  } catch (e) {
    // SQLITE_CORRUPT (11) or SQLITE_NOTADB (26): set the damaged file aside and start over, so
    // new usage is remembered again. Other errors (a busy lock) are left for the next scan.
    if (e?.errcode !== 11 && e?.errcode !== 26) throw e;
    const aside = `${file}.damaged-${Date.now()}`;
    fs.renameSync(file, aside);
    for (const suffix of ["-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
    return setup(file);
  }
}

function setup(file) {
  const db = new DatabaseSync(file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  try {
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS calls (
      provider TEXT NOT NULL, id TEXT NOT NULL, legacy INTEGER NOT NULL,
      day TEXT NOT NULL, model TEXT NOT NULL,
      input INTEGER NOT NULL, cache_write INTEGER NOT NULL, cache_read INTEGER NOT NULL, output INTEGER NOT NULL,
      project TEXT, at INTEGER NOT NULL DEFAULT 0, project_id TEXT, suggested INTEGER NOT NULL DEFAULT 0,
      alias TEXT, unavailable INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (provider, id, legacy)
    ) WITHOUT ROWID;
  `);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

const keyOf = (c) => `${c.id}\0${c.legacy ? 1 : 0}`;
const total = (c) => c.input + c.cacheWrite + c.cacheRead + c.output;
// Same preference as aggregate(): more output, then more tokens.
const better = (a, b) => a.output > b.output || (a.output === b.output && total(a) > total(b));
const same = (a, b) => ["day", "model", "input", "cacheWrite", "cacheRead", "output", "project", "at", "projectId", "suggested", "alias", "unavailable"]
  .every((k) => a[k] === b[k]);

const fromRow = (r) => ({
  id: r.id, day: r.day, provider: r.provider, model: r.model,
  input: Number(r.input), cacheWrite: Number(r.cache_write), cacheRead: Number(r.cache_read), output: Number(r.output),
  legacy: r.legacy === 1 || r.legacy === 1n, project: r.project, at: Number(r.at), projectId: r.project_id,
  suggested: Boolean(Number(r.suggested)), alias: r.alias, unavailable: Boolean(Number(r.unavailable)),
});

/**
 * Merge one source's freshly scanned calls with its history and save new or improved calls.
 * Returns the live calls in file order (a remembered copy replaces one only when it has more
 * output or tokens), followed by remembered calls whose logs are gone. `normalize` validates
 * stored rows, so a damaged row is skipped rather than trusted.
 */
export function remember(file, provider, live, normalize) {
  const db = open(file);
  try {
    const stored = new Map();
    for (const r of db.prepare(`SELECT ${COLUMNS} FROM calls WHERE provider = ?`).all(provider)) {
      const c = normalize(fromRow(r));
      if (c) stored.set(keyOf(c), c);
    }
    const merged = [];
    const bestLive = new Map(); // one per key: a log copied into two files holds the same call twice
    for (const c of live) {
      const key = keyOf(c);
      const old = stored.get(key);
      merged.push(old && better(old, c) ? old : c);
      const prev = bestLive.get(key);
      if (!prev || better(c, prev)) bestLive.set(key, c);
    }
    const changed = [];
    for (const [key, c] of bestLive) {
      const old = stored.get(key);
      if (!old || (!better(old, c) && !same(old, c))) changed.push(c);
    }
    for (const [key, c] of stored) if (!bestLive.has(key)) merged.push(c);

    if (changed.length) {
      const upsert = db.prepare(`INSERT OR REPLACE INTO calls (${COLUMNS}) VALUES (${COLUMNS.split(", ").map(() => "?").join(", ")})`);
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const c of changed) {
          upsert.run(c.provider, c.id, c.legacy ? 1 : 0, c.day, c.model, c.input, c.cacheWrite, c.cacheRead, c.output,
            c.project, c.at, c.projectId, c.suggested ? 1 : 0, c.alias, c.unavailable ? 1 : 0);
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
    return merged;
  } finally {
    db.close();
  }
}

