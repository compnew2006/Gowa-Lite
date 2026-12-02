import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

/**
 * Task 3.2 (D5) — foreign keys on `connection_id`.
 *
 * - A fresh DB carries `REFERENCES gowa_connections(id)` on every
 *   device table's `connection_id`: a write with no connection (or an
 *   unknown one) fails at once instead of landing as a silent '' row,
 *   and deleting a connection that still owns rows is refused.
 * - The purge path (`deleteGowaConnection`, rows first, then the
 *   connection row, one transaction) keeps working.
 * - Existing (legacy) databases gain the constraints from the
 *   `applyConnectionForeignKeys` migration, which rebuilds each table
 *   (SQLite cannot add a FK to a column in place). A table that still
 *   holds '' rows — or rows pointing at a missing connection — is
 *   SKIPPED loudly, never rebuilt, and never blocks boot; the next
 *   boot retries it after the backfill stamps the '' rows.
 * - `canned_responses.created_by` references users(id) ON DELETE SET
 *   NULL. `note_edit_history.edited_by_id` and
 *   `schedule_ownership.created_by_user_id` deliberately stay without
 *   a FK: they are historical attribution, and a FK would make deleting
 *   a user either fail or cascade-delete audit rows — documented in
 *   server/db/schema.ts next to the columns.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-foreign-keys-'));
const dbPath = path.join(tmpDir, 'fk.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CONN_A = 'conn-a-00000000-0000-4000-8000-000000000001';
const execFileAsync = promisify(execFile);

function fkList(db: DatabaseSync, table: string): Array<{table: string; from: string; on_delete: string}> {
  return db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{
    table: string;
    from: string;
    on_delete: string;
  }>;
}

function hasConnectionFk(db: DatabaseSync, table: string): boolean {
  return fkList(db, table).some((fk) => fk.table === 'gowa_connections' && fk.from === 'connection_id');
}

describe('foreign keys (D5)', () => {
  let dbMod: typeof import('../server/db.ts');
  let fkMigration: typeof import('../server/db/foreign-keys-migration.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    fkMigration = await import('../server/db/foreign-keys-migration.ts');
    dbMod.db.prepare(
      `INSERT INTO gowa_connections
         (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
       VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    ).run(CONN_A);
    dbMod.createUser({username: 'admin', display_name: 'Admin', role: 'admin', password: 'test-password-123'});
  });

  after(() => {
    dbMod.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  /**
   * Build a legacy (pre-FK) database at `legacyPath` from the live
   * schema: every CREATE TABLE and index is copied from the fresh main
   * DB's stored DDL, with only the D5 constraints removed — the
   * `REFERENCES gowa_connections(id)` on every device table's
   * `connection_id`, and the `REFERENCES users(id) ON DELETE SET NULL`
   * on `canned_responses.created_by`. Every other FK (user references
   * such as `chat_assignments.assigned_user_id` and
   * `deleted_chats.deleted_by_user_id`) stays exactly as the stored
   * DDL has it, and no rows are copied — the reference fixture was an
   * empty DB too (only the RBAC seed rows, which `bootstrapSchema()`
   * recreates where needed). Generating the fixture keeps the repo free
   * of binary DB files (`.gitignore` bans `*.db`) and can never drift
   * from `server/db/schema.ts`: the migration planner needs the exact
   * column text in each table's stored DDL, and that is asserted here,
   * loudly, instead of failing inside the migration.
   */
  function createLegacyDb(legacyPath: string): void {
    const tables = dbMod.db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{name: string; sql: string}>;
    const indexes = dbMod.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")
      .all() as Array<{sql: string}>;
    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.exec('PRAGMA journal_mode=WAL');
      for (const {name, sql} of tables) {
        let ddl = sql.replaceAll(' REFERENCES gowa_connections(id)', '');
        if (name === 'canned_responses') {
          ddl = ddl.replace(
            'created_by INTEGER REFERENCES users(id) ON DELETE SET NULL',
            'created_by INTEGER',
          );
        }
        assert.ok(
          !ddl.includes('REFERENCES gowa_connections(id)'),
          `${name}: connection FK survived in the generated legacy DDL`,
        );
        legacy.exec(ddl);
      }
      for (const {sql} of indexes) legacy.exec(sql);
      for (const {table} of dbMod.DEVICE_TABLES) {
        const row = legacy
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table) as {sql: string} | undefined;
        assert.ok(row, `${table} missing from the generated legacy DB`);
        assert.equal(
          row.sql.split("connection_id TEXT NOT NULL DEFAULT ''").length - 1,
          1,
          `${table}: expected exactly 1 occurrence of the connection column text in the stored DDL`,
        );
      }
    } finally {
      legacy.close();
    }
  }

  it('fresh db: every device table has a connection FK', () => {
    const tables = [...dbMod.DEVICE_TABLES.map((t) => t.table), 'sent_message_idempotency'];
    assert.ok(tables.length >= 22, `expected 22 device tables, got ${tables.length}`);
    for (const table of tables) {
      assert.ok(hasConnectionFk(dbMod.db, table), `${table} has no FK on connection_id`);
    }
  });

  it('fresh db: foreign_keys pragma is ON', () => {
    const row = dbMod.db.prepare('PRAGMA foreign_keys').get() as {foreign_keys: number};
    assert.equal(row.foreign_keys, 1);
  });

  it('fresh db: a write with no connection fails at once', () => {
    assert.throws(
      () =>
        dbMod.db
          .prepare(
            `INSERT INTO cached_messages
               (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
             VALUES ('', 'd1', 'chat@s.whatsapp.net', 'm1', 1, 0, 0)`,
          )
          .run(),
      /FOREIGN KEY constraint failed/,
    );
    assert.throws(
      () =>
        dbMod.db
          .prepare(
            `INSERT INTO cached_messages
               (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
             VALUES ('ghost-conn', 'd1', 'chat@s.whatsapp.net', 'm2', 2, 0, 0)`,
          )
          .run(),
      /FOREIGN KEY constraint failed/,
    );
    const ok = dbMod.db
      .prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', 'm3', 3, 0, 0)`,
      )
      .run(CONN_A);
    assert.equal(ok.changes, 1);
  });

  it('fresh db: deleting a referenced connection is refused, purge path succeeds', () => {
    assert.throws(
      () => dbMod.db.prepare('DELETE FROM gowa_connections WHERE id = ?').run(CONN_A),
      /FOREIGN KEY constraint failed/,
    );
    assert.equal(dbMod.deleteGowaConnection(CONN_A), true);
    const gone = dbMod.db
      .prepare('SELECT COUNT(*) AS n FROM cached_messages WHERE connection_id = ?')
      .get(CONN_A) as {n: number};
    assert.equal(gone.n, 0);
    // Restore the connection for the remaining tests.
    dbMod.db
      .prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      )
      .run(CONN_A);
  });

  it('fresh db: canned_responses.created_by references users with SET NULL', () => {
    const fks = fkList(dbMod.db, 'canned_responses');
    const createdBy = fks.find((fk) => fk.from === 'created_by');
    assert.ok(createdBy, 'canned_responses.created_by has no FK');
    assert.equal(createdBy?.table, 'users');
    assert.equal(createdBy?.on_delete, 'SET NULL');
    const user = dbMod.createUser({username: 'writer', display_name: 'Writer', role: 'agent', password: 'test-password-123'});
    const row = dbMod.createCannedResponse({title: 'hi', body: 'hello', createdById: user.id, createdByName: 'Writer'});
    dbMod.deleteUser(user.id);
    const afterDelete = dbMod.getCannedResponseById(row.id);
    assert.ok(afterDelete, 'response must survive its author being deleted');
    assert.equal(afterDelete?.created_by, null);
  });

  it('migration: clean legacy tables gain FKs, row counts preserved', () => {
    const legacyPath = path.join(tmpDir, 'legacy-clean.db');
    createLegacyDb(legacyPath);
    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      ).run(CONN_A);
      legacy.prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', 'm1', 1, 100, 100)`,
      ).run(CONN_A);
      legacy.prepare(
        `INSERT INTO chat_sync_state
           (connection_id, device_id, chat_jid, last_message_time, last_message_ms, needs_catchup, catchup_prev_ms, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', '', 100, 0, 0, 100)`,
      ).run(CONN_A);
      legacy.prepare(
        `INSERT INTO contact_avatars
           (connection_id, device_id, jid, avatar_url, status, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', '', 'none', 100)`,
      ).run(CONN_A);
      const before = {
        cached: Number((legacy.prepare('SELECT COUNT(*) AS n FROM cached_messages').get() as {n: number}).n),
        sync: Number((legacy.prepare('SELECT COUNT(*) AS n FROM chat_sync_state').get() as {n: number}).n),
        avatars: Number((legacy.prepare('SELECT COUNT(*) AS n FROM contact_avatars').get() as {n: number}).n),
      };
      const result = fkMigration.applyConnectionForeignKeys(legacy);
      assert.ok(result.applied.includes('cached_messages'), `applied: ${result.applied.join(',')}`);
      assert.ok(result.applied.includes('chat_sync_state'));
      assert.ok(result.applied.includes('contact_avatars'));
      // Task 3.3 (D6): the tombstone table is a device table too — its
      // FK is applied by the same migration (the fixture carries it
      // without the constraint).
      assert.ok(result.applied.includes('deleted_chats'), `applied: ${result.applied.join(',')}`);
      assert.equal(
        Number((legacy.prepare('SELECT COUNT(*) AS n FROM cached_messages').get() as {n: number}).n),
        before.cached,
      );
      assert.equal(
        Number((legacy.prepare('SELECT COUNT(*) AS n FROM chat_sync_state').get() as {n: number}).n),
        before.sync,
      );
      assert.equal(
        Number((legacy.prepare('SELECT COUNT(*) AS n FROM contact_avatars').get() as {n: number}).n),
        before.avatars,
      );
      const violations = legacy.prepare('PRAGMA foreign_key_check').all();
      assert.equal(violations.length, 0);
      assert.ok(hasConnectionFk(legacy, 'cached_messages'));
      // Second run: idempotent — nothing left to apply.
      const again = fkMigration.applyConnectionForeignKeys(legacy);
      assert.equal(again.applied.length, 0);
      assert.ok(again.alreadyPresent.includes('cached_messages'));
    } finally {
      legacy.close();
    }
  });

  it('migration: tables with empty rows are skipped, boot is not blocked', () => {
    const legacyPath = path.join(tmpDir, 'legacy-empty.db');
    createLegacyDb(legacyPath);
    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      ).run(CONN_A);
      // Legacy '' avatar rows (the phase-0 backfill's job, not this
      // migration's): the table must be skipped, not rebuilt, and the
      // migration must return normally — a DB with '' rows must never
      // block boot.
      legacy.prepare(
        `INSERT INTO contact_avatars
           (connection_id, device_id, jid, avatar_url, status, updated_at)
         VALUES ('', 'd1', 'chat@s.whatsapp.net', '', 'none', 100)`,
      ).run();
      legacy.prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', 'm1', 1, 100, 100)`,
      ).run(CONN_A);
      const result = fkMigration.applyConnectionForeignKeys(legacy);
      assert.ok(result.skippedEmpty.includes('contact_avatars'), `skippedEmpty: ${result.skippedEmpty.join(',')}`);
      assert.ok(result.applied.includes('cached_messages'));
      assert.ok(!hasConnectionFk(legacy, 'contact_avatars'));
      assert.ok(hasConnectionFk(legacy, 'cached_messages'));
      const remaining = Number(
        (legacy.prepare("SELECT COUNT(*) AS n FROM contact_avatars WHERE connection_id = ''").get() as {n: number}).n,
      );
      assert.equal(remaining, 1);
    } finally {
      legacy.close();
    }
  });

  it('migration: rows pointing at a missing connection are skipped, not deleted', () => {
    const legacyPath = path.join(tmpDir, 'legacy-orphan.db');
    createLegacyDb(legacyPath);
    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      ).run(CONN_A);
      legacy.prepare(
        `INSERT INTO chat_sync_state
           (connection_id, device_id, chat_jid, last_message_time, last_message_ms, needs_catchup, catchup_prev_ms, updated_at)
         VALUES ('ghost-conn', 'd1', 'chat@s.whatsapp.net', '', 100, 0, 0, 100)`,
      ).run();
      const result = fkMigration.applyConnectionForeignKeys(legacy);
      assert.ok(result.skippedOrphan.includes('chat_sync_state'), `skippedOrphan: ${result.skippedOrphan.join(',')}`);
      assert.ok(!hasConnectionFk(legacy, 'chat_sync_state'));
      const kept = Number(
        (legacy.prepare('SELECT COUNT(*) AS n FROM chat_sync_state').get() as {n: number}).n,
      );
      assert.equal(kept, 1);
    } finally {
      legacy.close();
    }
  });

  it('migration after backfill: stamped rows are then constrained (child process)', async () => {
    // End-to-end ordering on a real legacy file: backfill stamps the ''
    // rows to the first connection, then the FK migration applies.
    // Runs in a child process so the legacy file gets its own DB
    // connection (the in-process singleton already owns the fresh DB).
    const legacyPath = path.join(tmpDir, 'legacy-backfill.db');
    createLegacyDb(legacyPath);
    const seed = new DatabaseSync(legacyPath);
    try {
      seed.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      ).run(CONN_A);
      seed.prepare(
        `INSERT INTO contact_avatars
           (connection_id, device_id, jid, avatar_url, status, updated_at)
         VALUES ('', 'd1', 'chat@s.whatsapp.net', '', 'none', 100)`,
      ).run();
      seed.prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
         VALUES ('', 'd1', 'chat@s.whatsapp.net', 'm1', 1, 100, 100)`,
      ).run();
    } finally {
      seed.close();
    }
    const helper = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      'helpers',
      'run-backfill-then-fk.ts',
    );
    const {stdout} = await execFileAsync(process.execPath, [helper, legacyPath], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
      env: {...process.env, GOWA_LITE_DB_PATH: legacyPath},
      timeout: 60_000,
    }).catch((err: {stdout?: string; stderr?: string; message: string}) => {
      throw new Error(`backfill-then-fk helper failed: ${err.message}\nstdout: ${err.stdout ?? ''}\nstderr: ${err.stderr ?? ''}`);
    });
    const marker = 'BACKFILL_THEN_FK ';
    const line = stdout.split('\n').find((l) => l.startsWith(marker));
    assert.ok(line, `helper printed no result line; stdout: ${stdout}`);
    const result = JSON.parse(line.slice(marker.length)) as {
      emptyAfterBackfill: number;
      fkApplied: string[];
      fkSkippedEmpty: string[];
      integrity: string;
      violations: number;
    };
    assert.equal(result.emptyAfterBackfill, 0);
    assert.ok(result.fkApplied.includes('contact_avatars'));
    assert.ok(result.fkApplied.includes('cached_messages'));
    assert.equal(result.fkSkippedEmpty.length, 0);
    assert.equal(result.integrity, 'ok');
    assert.equal(result.violations, 0);
  });

  it('migration: one unplannable table does not abort the rest (review fix, item 8)', () => {
    const legacyPath = path.join(tmpDir, 'legacy-plan-error.db');
    createLegacyDb(legacyPath);
    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      ).run(CONN_A);
      legacy.prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', 'm1', 1, 100, 100)`,
      ).run(CONN_A);
      // A leftover __fk_new table from a crashed run: planning
      // contact_avatars throws today and aborts the WHOLE migration.
      legacy.exec(
        'CREATE TABLE contact_avatars__fk_new (connection_id TEXT, device_id TEXT, jid TEXT)',
      );
      const result = fkMigration.applyConnectionForeignKeys(legacy);
      assert.ok(
        result.skippedPlanError.includes('contact_avatars'),
        `skippedPlanError: ${result.skippedPlanError.join(',')}`,
      );
      assert.ok(result.applied.includes('cached_messages'), `applied: ${result.applied.join(',')}`);
      assert.ok(hasConnectionFk(legacy, 'cached_messages'));
      assert.ok(!hasConnectionFk(legacy, 'contact_avatars'));
      // The leftover is left in place, never dropped: it may hold rows
      // the live table does not, and dropping it would destroy them.
      const leftover = Number(
        (
          legacy
            .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'contact_avatars__fk_new'")
            .get() as {n: number}
        ).n,
      );
      assert.equal(leftover, 1);
    } finally {
      legacy.close();
    }
  });

  it('migration: a table whose DDL does not match is skipped per-table, not fatal (review fix, item 8)', () => {
    const legacyPath = path.join(tmpDir, 'legacy-ddl-mismatch.db');
    createLegacyDb(legacyPath);
    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      ).run(CONN_A);
      legacy.prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
         VALUES (?, 'd1', 'chat@s.whatsapp.net', 'm1', 1, 100, 100)`,
      ).run(CONN_A);
      // Rebuild chat_sync_state with a different DEFAULT so its stored
      // DDL no longer contains the exact column text the planner
      // expects (0 occurrences instead of 1).
      const ddl = (
        legacy
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_sync_state'")
          .get() as {sql: string}
      ).sql;
      assert.ok(ddl.includes("connection_id TEXT NOT NULL DEFAULT ''"), 'setup: fixture DDL must match');
      legacy.exec('DROP TABLE chat_sync_state');
      legacy.exec(ddl.replace("connection_id TEXT NOT NULL DEFAULT ''", "connection_id TEXT NOT NULL DEFAULT 'x'"));
      const result = fkMigration.applyConnectionForeignKeys(legacy);
      assert.ok(
        result.skippedPlanError.includes('chat_sync_state'),
        `skippedPlanError: ${result.skippedPlanError.join(',')}`,
      );
      assert.ok(result.applied.includes('cached_messages'), `applied: ${result.applied.join(',')}`);
      assert.ok(hasConnectionFk(legacy, 'cached_messages'));
      assert.ok(!hasConnectionFk(legacy, 'chat_sync_state'));
    } finally {
      legacy.close();
    }
  });
});
