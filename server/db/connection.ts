import path from 'node:path';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import dotenv from 'dotenv';

dotenv.config({quiet: true});

export const dbPath =
  process.env.GOWA_LITE_DB_PATH?.trim() || path.resolve(process.cwd(), 'gowa-lite.db');

export const db = new DatabaseSync(dbPath);

// Task 3.6 (D10) — a query-execution counter for N+1 tests. Disabled
// by default: `db.prepare` is wrapped so statements prepared while
// counting is enabled count their get/all/run executions. Prepared
// statements are created once and executed per chat, so counting
// prepares would hide the N+1; executions are the honest measure.
// `db.exec` (DDL, BEGIN/COMMIT) is deliberately not counted.
let queryCountingEnabled = false;
let queryExecutionCount = 0;

export function enableQueryCounting(): void {
  queryCountingEnabled = true;
  queryExecutionCount = 0;
}

export function disableQueryCounting(): void {
  queryCountingEnabled = false;
}

export function resetQueryExecutionCount(): void {
  queryExecutionCount = 0;
}

export function getQueryExecutionCount(): number {
  return queryExecutionCount;
}

// The cast drops prepare's overloads to a plain rest-parameter
// function, so spreading the params array type-checks (TS2556
// rejects a spread into an overload set). Runtime behavior is
// unchanged: the bound original is called with the same arguments.
const rawPrepare = db.prepare.bind(db) as unknown as (
  sql: string,
  ...params: SQLInputValue[]
) => ReturnType<DatabaseSync['prepare']>;
db.prepare = ((sql: string, ...params: SQLInputValue[]) => {
  const stmt = rawPrepare(sql, ...params);
  if (!queryCountingEnabled) return stmt;
  const count = (): void => {
    queryExecutionCount += 1;
  };
  const origGet = stmt.get.bind(stmt);
  const origAll = stmt.all.bind(stmt);
  const origRun = stmt.run.bind(stmt);
  stmt.get = ((...args: unknown[]) => {
    count();
    return origGet(...(args as [SQLInputValue, ...SQLInputValue[]]));
  }) as typeof stmt.get;
  stmt.all = ((...args: unknown[]) => {
    count();
    return origAll(...(args as [SQLInputValue, ...SQLInputValue[]]));
  }) as typeof stmt.all;
  stmt.run = ((...args: unknown[]) => {
    count();
    return origRun(...(args as [SQLInputValue, ...SQLInputValue[]]));
  }) as typeof stmt.run;
  return stmt;
}) as typeof db.prepare;

export function queryAll<T extends object>(sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function queryOne<T extends object>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

let savepointSeq = 0;

export function withImmediateTransaction<T>(fn: () => T): T {
  // Task 3.5 (D13): re-entrant. A nested call inside an open
  // transaction uses a SAVEPOINT instead of failing on `BEGIN` — the
  // inner work can then roll back independently (per-item failure in
  // a bulk operation) while the outer transaction stays alive, and a
  // failure of the outer block still rolls back everything.
  if (db.isTransaction) {
    const sp = `gowa_nested_${++savepointSeq}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return out;
    } catch (err) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      } catch {
        // ignore rollback errors
      }
      try {
        db.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // ignore release errors after rollback
      }
      throw err;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const trimmed = iso.trim();
  if (!trimmed) return 0;
  const hasSpaceSep = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed);
  const hasTz = /(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  const normalized = hasSpaceSep
    ? `${trimmed.replace(' ', 'T')}${hasTz ? '' : 'Z'}`
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * Task 0.5 (D1, decision ك) — integrity_check at startup. Detects a
 * corrupt database before the server writes anything into it (or
 * migrates it): callers fail loudly instead of letting corruption
 * worsen. Only the first problem line is reported.
 */
export function verifyDatabaseIntegrity(): void {
  if (!db.isOpen) return;
  const rows = db.prepare('PRAGMA integrity_check').all() as Array<{integrity_check: string}>;
  const bad = rows.filter((row) => row.integrity_check !== 'ok');
  if (rows.length === 0 || bad.length > 0) {
    throw new Error(
      `database integrity_check failed: ${bad.length > 0 ? bad[0]?.integrity_check : 'no result'} — refusing to start on a corrupt database`,
    );
  }
}

export function closeDatabaseSafely(): void {
  try {
    if (!db.isOpen) return;
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignore checkpoint failure if already closing
    }
    db.close();
  } catch {
    // Already closed
  }
}
