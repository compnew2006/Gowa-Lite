import type {DatabaseSync} from 'node:sqlite';
import {db} from './connection.ts';
import {DEVICE_TABLES} from './gateway-registry-repo.ts';

// =========================================================================
// Foreign keys on `connection_id` — task 3.2 (D5)
// =========================================================================
// SQLite cannot add a foreign key to an existing column, so each table is
// rebuilt with the standard 12-step procedure (create the new table with
// the FK, copy the rows, drop the old table, rename, recreate the
// indexes). The rebuild runs in ONE immediate transaction for all tables,
// with `PRAGMA foreign_keys=OFF` around it, and verifies `foreign_key_check`
// plus the row count of every rebuilt table before committing.
//
// A table is SKIPPED (loudly, and retried on the next boot) when it still
// holds '' rows — stamping those is the phase-0 backfill's job, which runs
// before this migration in `server.ts` — or rows pointing at a connection
// that does not exist. Skips never throw and never block boot: a database
// with '' rows keeps working exactly as before, it just stays without the
// constraint until the backfill stamps the rows.
//
// Review fix (phase 3, item 8): a table the planner cannot plan (its
// stored DDL does not contain the expected column text exactly once,
// or a leftover `<table>__fk_new` from a crashed run exists) is skipped
// the same way — per table, not fatally for the whole migration. The
// leftover table is never dropped automatically: it may hold rows the
// live table does not.
//
// Fresh databases get the same constraints from the CREATE TABLE DDL in
// `server/db/schema.ts`; this migration only exists for databases created
// before the FKs were added.
//
// `canned_responses.created_by` is included too: it references users(id)
// ON DELETE SET NULL, so a response survives its author being deleted.
// `note_edit_history.edited_by_id` and `schedule_ownership.created_by_user_id`
// deliberately stay WITHOUT a foreign key (see the comment in schema.ts):
// they are historical attribution, and a FK would either block deleting a
// user or cascade-delete audit rows, while SET NULL is impossible on a
// NOT NULL column.

export interface ForeignKeyMigrationResult {
  /** Tables rebuilt with the new constraint. */
  applied: string[];
  /** Tables that already carried the constraint. */
  alreadyPresent: string[];
  /** Tables still holding '' rows (backfill first, retry next boot). */
  skippedEmpty: string[];
  /** Tables holding rows that point at a missing connection/user. */
  skippedOrphan: string[];
  /** Tables that do not exist in this database yet. */
  skippedMissingTable: string[];
  /**
   * Review fix (phase 3, item 8): tables the planner could not plan
   * (DDL mismatch, or a leftover `<table>__fk_new` from a crashed
   * run). Skipped per-table, loudly, and retried next boot — one bad
   * table no longer aborts the whole migration. The leftover table is
   * never dropped automatically: it may hold rows the live table does
   * not, and dropping it would destroy them.
   */
  skippedPlanError: string[];
}

interface TablePlan {
  table: string;
  newTable: string;
  createSql: string;
  columns: string[];
  indexes: Array<{name: string; sql: string}>;
  beforeCount: number;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function countRows(target: DatabaseSync, table: string): number {
  const row = target
    .prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`)
    .get() as {n: number};
  return Number(row?.n ?? 0);
}

function tableHasConnectionFk(target: DatabaseSync, table: string): boolean {
  const fks = target.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{
    table: string;
    from: string;
  }>;
  return fks.some((fk) => fk.table === 'gowa_connections' && fk.from === 'connection_id');
}

function tableHasCreatedByFk(target: DatabaseSync): boolean {
  const fks = target.prepare('PRAGMA foreign_key_list(canned_responses)').all() as Array<{
    table: string;
    from: string;
  }>;
  return fks.some((fk) => fk.table === 'users' && fk.from === 'created_by');
}

function planRebuild(
  target: DatabaseSync,
  table: string,
  columnText: string,
  columnReplacement: string,
): TablePlan | null {
  const row = target
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as {sql: string} | undefined;
  if (!row) return null;
  const occurrences = row.sql.split(columnText).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `[fk-migration] ${table}: expected exactly 1 occurrence of ${JSON.stringify(columnText)} in the stored DDL, found ${occurrences}`,
    );
  }
  const newTable = `${table}__fk_new`;
  const leftover = target
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(newTable) as {n: number};
  if (Number(leftover.n) > 0) {
    throw new Error(`[fk-migration] ${table}: leftover table ${newTable} exists from a failed run — remove it before retrying`);
  }
  const createSql = row.sql
    .replace(/^CREATE TABLE\s+(?:"[^"]+"|\S+)\s*\(/, `CREATE TABLE ${quoteIdent(newTable)} (`)
    .replace(columnText, columnReplacement);
  if (!createSql.includes(columnReplacement)) {
    throw new Error(`[fk-migration] ${table}: patching the stored DDL failed`);
  }
  const indexes = target
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
    )
    .all(table) as Array<{name: string; sql: string}>;
  const columns = (
    target.prepare(`PRAGMA table_info(${table})`).all() as Array<{name: string}>
  ).map((c) => c.name);
  return {table, newTable, createSql, columns, indexes, beforeCount: countRows(target, table)};
}

export function applyConnectionForeignKeys(
  targetDb: DatabaseSync = db,
): ForeignKeyMigrationResult {
  const result: ForeignKeyMigrationResult = {
    applied: [],
    alreadyPresent: [],
    skippedEmpty: [],
    skippedOrphan: [],
    skippedMissingTable: [],
    skippedPlanError: [],
  };
  const plans: TablePlan[] = [];

  // --- Plan (no writes): decide per table, loudly skipping data problems.
  for (const {table} of DEVICE_TABLES) {
    const exists = targetDb
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table) as {n: number};
    if (Number(exists.n) === 0) {
      result.skippedMissingTable.push(table);
      continue;
    }
    if (tableHasConnectionFk(targetDb, table)) {
      result.alreadyPresent.push(table);
      continue;
    }
    const empty = Number(
      (
        targetDb
          .prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)} WHERE connection_id = ''`)
          .get() as {n: number}
      ).n,
    );
    if (empty > 0) {
      console.warn(
        `[fk-migration] ${table}: skipped — ${empty} row(s) still have an empty connection_id; the backfill stamps them, retry next boot`,
      );
      result.skippedEmpty.push(table);
      continue;
    }
    const orphan = Number(
      (
        targetDb
          .prepare(
            `SELECT COUNT(*) AS n FROM ${quoteIdent(table)} WHERE connection_id <> '' AND connection_id NOT IN (SELECT id FROM gowa_connections)`,
          )
          .get() as {n: number}
      ).n,
    );
    if (orphan > 0) {
      console.warn(
        `[fk-migration] ${table}: skipped — ${orphan} row(s) point at a connection that does not exist; fix the rows before retrying`,
      );
      result.skippedOrphan.push(table);
      continue;
    }
    // Review fix (phase 3, item 8): plan per table — a table the
    // planner cannot plan (DDL mismatch, leftover __fk_new) is skipped
    // loudly, and the rest still migrate. planRebuild only reads, so
    // catching here cannot leave a half-planned table behind.
    let plan: TablePlan | null;
    try {
      plan = planRebuild(
        targetDb,
        table,
        "connection_id TEXT NOT NULL DEFAULT ''",
        "connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id)",
      );
    } catch (err) {
      console.warn(`[fk-migration] ${table}: skipped — cannot plan the rebuild (${(err as Error).message}); fix it and retry next boot`);
      result.skippedPlanError.push(table);
      continue;
    }
    if (plan) plans.push(plan);
  }

  // canned_responses.created_by -> users(id) ON DELETE SET NULL.
  const cannedExists = targetDb
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'canned_responses'")
    .get() as {n: number};
  if (Number(cannedExists.n) === 0) {
    result.skippedMissingTable.push('canned_responses');
  } else if (tableHasCreatedByFk(targetDb)) {
    result.alreadyPresent.push('canned_responses');
  } else {
    const orphan = Number(
      (
        targetDb
          .prepare(
            'SELECT COUNT(*) AS n FROM canned_responses WHERE created_by IS NOT NULL AND created_by NOT IN (SELECT id FROM users)',
          )
          .get() as {n: number}
      ).n,
    );
    if (orphan > 0) {
      console.warn(
        `[fk-migration] canned_responses: skipped — ${orphan} row(s) point at a user that does not exist; fix the rows before retrying`,
      );
      result.skippedOrphan.push('canned_responses');
    } else {
      let plan: TablePlan | null;
      try {
        plan = planRebuild(
          targetDb,
          'canned_responses',
          'created_by INTEGER',
          'created_by INTEGER REFERENCES users(id) ON DELETE SET NULL',
        );
      } catch (err) {
        console.warn(`[fk-migration] canned_responses: skipped — cannot plan the rebuild (${(err as Error).message}); fix it and retry next boot`);
        result.skippedPlanError.push('canned_responses');
        plan = null;
      }
      if (plan) plans.push(plan);
    }
  }

  if (plans.length === 0) return result;

  // --- Apply: one immediate transaction for all rebuilds.
  const fkBefore = Number(
    (targetDb.prepare('PRAGMA foreign_keys').get() as {foreign_keys: number}).foreign_keys,
  );
  targetDb.exec('PRAGMA foreign_keys=OFF');
  try {
    targetDb.exec('BEGIN IMMEDIATE');
    try {
      for (const plan of plans) {
        targetDb.exec(plan.createSql);
        const colsSql = plan.columns.map(quoteIdent).join(', ');
        targetDb
          .prepare(
            `INSERT INTO ${quoteIdent(plan.newTable)} (${colsSql}) SELECT ${colsSql} FROM ${quoteIdent(plan.table)}`,
          )
          .run();
        targetDb.exec(`DROP TABLE ${quoteIdent(plan.table)}`);
        targetDb.exec(`ALTER TABLE ${quoteIdent(plan.newTable)} RENAME TO ${quoteIdent(plan.table)}`);
        for (const index of plan.indexes) targetDb.exec(index.sql);
      }
      const violations = targetDb.prepare('PRAGMA foreign_key_check').all();
      if (violations.length > 0) {
        throw new Error(`[fk-migration] foreign_key_check failed: ${JSON.stringify(violations)}`);
      }
      for (const plan of plans) {
        const after = countRows(targetDb, plan.table);
        if (after !== plan.beforeCount) {
          throw new Error(
            `[fk-migration] ${plan.table}: row count changed ${plan.beforeCount} -> ${after} during the rebuild`,
          );
        }
      }
      targetDb.exec('COMMIT');
    } catch (err) {
      try {
        targetDb.exec('ROLLBACK');
      } catch {
        // The rollback itself failed; the error below is the one to report.
      }
      throw err;
    }
  } finally {
    targetDb.exec(`PRAGMA foreign_keys=${fkBefore === 0 ? 'OFF' : 'ON'}`);
  }
  for (const plan of plans) result.applied.push(plan.table);
  return result;
}
