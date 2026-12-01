import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

// Task 0.1 (D1/D2) — SQLite backup tool.
//
// Why VACUUM INTO: node:sqlite in Node 24 exposes no `db.backup()`
// API, and a bare `fs.copyFileSync` of the main file alone is exactly
// the D2 defect (a copy taken with WAL pages unflushed is silently
// incomplete). `VACUUM INTO` is SQLite's own online backup: it reads
// through the pager, so the snapshot includes committed WAL content,
// and the output file is a standalone, complete database. A
// `wal_checkpoint(TRUNCATE)` still runs first so a busy/locked WAL
// aborts loudly instead of producing a backup nobody can trust —
// checkpoint failure must never be swallowed into a warning.
//
// The tool never touches the live service: it opens the given file
// path only. Callers pass a copy (or the file itself when the server
// is stopped).
//
// Restore note (review fix 10): a `VACUUM INTO` backup leaves with
// `journal_mode='delete'` (the SQLite default for a fresh file), NOT
// WAL — the server re-enforces WAL at boot (`PRAGMA journal_mode =
// WAL` in server/db/schema.ts), so restoring is: stop the server,
// replace `gowa-lite.db` (+ delete any stale `-wal`/`-shm`) with the
// backup file, start the server, and confirm `PRAGMA journal_mode`
// reports `wal` and `integrity_check` is `ok`. Never copy a `-wal`
// file alongside a backup: the backup already contains the committed
// WAL content.

export interface BackupResult {
  backupPath: string;
  sha256: string;
  rowCounts: Record<string, number>;
  integrity: 'ok';
}

export interface BackupOptions {
  /**
   * Pre-backup checkpoint. Defaults to `PRAGMA wal_checkpoint(TRUNCATE)`
   * and throws when the checkpoint reports busy (could not flush).
   * Tests inject a failing checkpoint to prove the abort path.
   */
  checkpoint?: (db: DatabaseSync) => void;
  /** Timestamp used in the backup file name. Defaults to now. */
  now?: () => Date;
  /**
   * Task 0.5 (D1): label in the file name (`<base>.<label>-<stamp>.bak.db`)
   * — 'periodic' for the 6-hourly backup, 'pre-backfill' /
   * 'pre-multi-gateway' for backups taken before a migration. The label
   * is what the retention rotation keys on.
   */
  label?: string;
}

/** Retention (Task 0.5, decision ك): periodic backups 7 days, pre-migration backups 30 days. */
export const PERIODIC_BACKUP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const PRE_MIGRATION_BACKUP_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** `<base>.<label>-<stamp>.bak.db` — the stamp is the ISO instant with `:`/`.` replaced. */
const BACKUP_FILE_RE = /^(.+)\.([^.]+(?:-[^.]+)*)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.bak\.db$/;

function defaultCheckpoint(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as
    | {busy: number; log: number; checkpointed: number}
    | undefined;
  if (row && row.busy !== 0) {
    throw new Error(
      `wal_checkpoint(TRUNCATE) could not complete: database busy ` +
        `(log=${row.log} checkpointed=${row.checkpointed}) — backup aborted`,
    );
  }
}

function listUserTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all() as Array<{name: string}>
  ).map((row) => row.name);
}

function countRows(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of listUserTables(db)) {
    counts[table] = Number(
      (db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get() as {n: number}).n,
    );
  }
  return counts;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function checkIntegrity(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA integrity_check').get() as {integrity_check: string} | undefined;
  if (!row || row.integrity_check !== 'ok') {
    throw new Error(
      `integrity_check failed: ${row ? String(row.integrity_check) : 'no result'}`,
    );
  }
}

export function backupDatabase(dbPath: string, destDir: string, options: BackupOptions = {}): BackupResult {
  if (dbPath === ':memory:') {
    throw new Error('backupDatabase: cannot back up an in-memory database');
  }
  if (!fs.existsSync(dbPath)) {
    throw new Error(`backupDatabase: database file not found: ${dbPath}`);
  }
  fs.mkdirSync(destDir, {recursive: true});
  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const label = options.label?.trim();
  const backupPath = path.join(
    destDir,
    label
      ? `${path.basename(dbPath)}.${label}-${stamp}.bak.db`
      : `${path.basename(dbPath)}.${stamp}.bak.db`,
  );
  if (fs.existsSync(backupPath)) {
    throw new Error(`backupDatabase: backup already exists: ${backupPath}`);
  }

  const checkpoint = options.checkpoint ?? defaultCheckpoint;
  // Read-write open: the checkpoint must actually flush the WAL, which
  // a read-only connection cannot do.
  const source = new DatabaseSync(dbPath);
  try {
    // Review fix 10 — busy_timeout (5000 ms, same as the server's main
    // connection in server/db/schema.ts) so a scheduled backup taken
    // during a concurrent write waits the writer out instead of
    // failing at once with SQLITE_BUSY.
    source.exec('PRAGMA busy_timeout = 5000;');
    checkpoint(source);
    // Task 0.5 (D1, decision ك): integrity_check on the SOURCE before
    // the backup — a corrupt source must abort here with a clear error,
    // never produce a backup nobody can trust. (VACUUM INTO would fail
    // on corruption too, but with a vaguer error.)
    checkIntegrity(source);
    source.prepare('VACUUM INTO ?').run(backupPath);
  } catch (err) {
    try {
      fs.rmSync(backupPath, {force: true});
    } catch {
      // Best effort — the original error is what matters.
    }
    throw err;
  } finally {
    source.close();
  }
  fs.chmodSync(backupPath, 0o600);

  const sha256 = sha256File(backupPath);
  const backup = new DatabaseSync(backupPath, {readOnly: true});
  try {
    checkIntegrity(backup);
    const rowCounts = countRows(backup);
    return {backupPath, sha256, rowCounts, integrity: 'ok'};
  } finally {
    backup.close();
  }
}

/**
 * Restore-verify a backup: copy it to a temp file, open the copy,
 * run `integrity_check`, and — when expected counts are given — compare
 * every table's row count. Returns false (never throws) on any failure,
 * so callers can treat an unverifiable backup as untrusted.
 */
export function verifyBackup(
  backupPath: string,
  expectedRowCounts?: Record<string, number>,
): boolean {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-verify-backup-'));
  const copyPath = path.join(tmpDir, 'restore.db');
  try {
    fs.copyFileSync(backupPath, copyPath);
    const restored = new DatabaseSync(copyPath, {readOnly: true});
    try {
      checkIntegrity(restored);
      if (expectedRowCounts) {
        const actual = countRows(restored);
        for (const [table, expected] of Object.entries(expectedRowCounts)) {
          if (actual[table] !== expected) return false;
        }
      }
      return true;
    } finally {
      restored.close();
    }
  } catch {
    return false;
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

/**
 * Task 0.5 (D1, decision ك) — rotate backups in a directory by age and
 * label: periodic backups live 7 days, pre-migration backups 30 days.
 * Age is the file's mtime. Files that do not match the backup naming
 * pattern are never touched, and an unknown label is kept, never
 * deleted. Returns what was deleted.
 */
export function pruneBackups(
  destDir: string,
  nowMs = Date.now(),
): {deleted: string[]; kept: number} {
  const deleted: string[] = [];
  let kept = 0;
  if (!fs.existsSync(destDir)) return {deleted, kept};
  for (const name of fs.readdirSync(destDir)) {
    const match = BACKUP_FILE_RE.exec(name);
    if (!match) {
      kept += 1;
      continue;
    }
    const label = match[2] ?? '';
    const retentionMs = label === 'periodic'
      ? PERIODIC_BACKUP_RETENTION_MS
      : label.startsWith('pre-')
        ? PRE_MIGRATION_BACKUP_RETENTION_MS
        : null;
    if (retentionMs === null) {
      kept += 1;
      continue;
    }
    const filePath = path.join(destDir, name);
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(filePath).mtimeMs;
    } catch {
      kept += 1;
      continue;
    }
    if (nowMs - mtimeMs > retentionMs) {
      try {
        fs.rmSync(filePath, {force: true});
        deleted.push(name);
      } catch {
        kept += 1;
      }
    } else {
      kept += 1;
    }
  }
  return {deleted, kept};
}

/**
 * Task 0.5 (D1, decision ك) — the periodic backup the 6-hourly timer
 * runs: a labelled 'periodic' backup plus rotation. Throws on any
 * failure — the caller (server.ts) logs the alert; a failed backup
 * must never be silent.
 */
export function runScheduledBackup(
  dbPath: string,
  destDir: string,
  options: BackupOptions = {},
): {result: BackupResult; pruned: {deleted: string[]; kept: number}} {
  const result = backupDatabase(dbPath, destDir, {...options, label: 'periodic'});
  const pruned = pruneBackups(destDir, options.now?.().getTime());
  return {result, pruned};
}

function isMainModule(): boolean {
  const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return invoked === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const dbArg = process.argv[2]?.trim();
  const destArg = process.argv[3]?.trim();
  const resolvedDb =
    dbArg ||
    process.env.GOWA_LITE_DB_PATH?.trim() ||
    path.resolve(process.cwd(), 'gowa-lite.db');
  const resolvedDest = destArg || path.join(path.dirname(path.resolve(resolvedDb)), 'backups');
  try {
    const result = backupDatabase(resolvedDb, resolvedDest);
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`[backup-db] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
