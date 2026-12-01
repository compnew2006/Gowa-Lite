import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

/**
 * Task 3.4 (D9) — the schema bootstrap is explicit and atomic.
 *
 * Before this task `server/db/schema.ts` ran its whole DDL block, its
 * guarded ALTERs, the ratings backfill UPDATE and `seedAndMigrateRbac()`
 * at IMPORT time — so merely importing `server/db.ts` mutated the
 * database, a failing schema crashed the import instead of producing a
 * formatted boot error, and the ratings UPDATE ran on EVERY boot.
 *
 * Now the import is side-effect free: `bootstrapSchema()` runs
 * everything once, inside one immediate transaction, and the ratings
 * UPDATE is guarded by a once-only marker (it already had a WHERE, so
 * it was a no-op after the first boot — the marker makes it execute
 * once only instead of re-running a no-op every boot).
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 * NOTE: this file deliberately does NOT call bootstrapSchema() in
 * before() — the first test proves the import alone does nothing.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-bootstrap-'));
const dbPath = path.join(tmpDir, 'bootstrap.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const execFileAsync = promisify(execFile);

function tableCount(db: DatabaseSync): number {
  const row = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).get() as {n: number};
  return Number(row.n);
}

describe('bootstrap atomicity (D9)', () => {
  let dbMod: typeof import('../server/db.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    // NO bootstrapSchema() call here — this file proves the import
    // alone creates nothing. (The mechanical 3.4 sweep must not add
    // one here.)
  });

  after(() => {
    dbMod.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('importing server/db.ts alone creates no schema', () => {
    assert.equal(tableCount(dbMod.db), 0, 'the import must not create any table');
  });

  it('bootstrapSchema creates the full schema and is idempotent', () => {
    dbMod.bootstrapSchema();
    const first = tableCount(dbMod.db);
    assert.ok(first >= 30, `expected 30+ tables after bootstrap, got ${first}`);
    assert.ok(
      dbMod.db
        .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'deleted_chats'")
        .get() as {n: number},
      'deleted_chats must exist after bootstrap',
    );
    // A second boot changes nothing and throws nothing.
    dbMod.bootstrapSchema();
    assert.equal(tableCount(dbMod.db), first);
    assert.equal(
      (dbMod.db.prepare('PRAGMA integrity_check').get() as {integrity_check: string}).integrity_check,
      'ok',
    );
  });

  it('the ratings backfill UPDATE runs once only', () => {
    // A ratings row with no matching lifecycle event: the UPDATE's
    // WHERE (rated_user_id IS NULL AND rated_user_name = '') still
    // matches it AFTER the first run, so without the marker a second
    // boot would re-run the UPDATE on it.
    const nowMs = Date.now();
    const connId = dbMod.createGowaConnection({name: 'A', url: 'http://127.0.0.1:3000'}).id;
    dbMod.db
      .prepare(
        `INSERT INTO chat_close_ratings
           (closed_event_id, connection_id, device_id, chat_jid, status, expires_at)
         VALUES (424242, ?, 'd1', 'c@s.whatsapp.net', 'pending', ?)`,
      )
      .run(connId, nowMs + 3_600_000);
    // Count UPDATE executions with a trigger, not by re-reading the
    // row (the row looks identical after a re-run).
    dbMod.db.exec('CREATE TABLE IF NOT EXISTS _rating_update_count (n INTEGER NOT NULL)');
    dbMod.db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_count_rating_update
      AFTER UPDATE ON chat_close_ratings
      BEGIN INSERT INTO _rating_update_count (n) VALUES (1); END;
    `);
    const countUpdates = (): number =>
      Number(
        (dbMod.db.prepare('SELECT COUNT(*) AS n FROM _rating_update_count').get() as {n: number}).n,
      );
    // Clear the marker so this bootstrap must run the UPDATE once.
    dbMod.db.prepare("DELETE FROM settings WHERE key = 'schema_ratings_user_backfill_v1'").run();
    assert.equal(countUpdates(), 0);
    dbMod.bootstrapSchema();
    assert.equal(countUpdates(), 1, 'the first bootstrap runs the UPDATE once');
    dbMod.bootstrapSchema();
    assert.equal(countUpdates(), 1, 'the second bootstrap must not re-run the UPDATE');
    dbMod.db.exec('DROP TRIGGER IF EXISTS trg_count_rating_update');
    dbMod.db.exec('DROP TABLE IF EXISTS _rating_update_count');
  });

  it('a failing bootstrap throws a formatted error, not an import crash (child process)', async () => {
    // A database whose chat_close_ratings table lacks rated_at: the
    // bootstrap's index creation must fail. The import itself must NOT
    // throw — only the explicit bootstrap call fails, loudly.
    const brokenPath = path.join(tmpDir, 'broken.db');
    const {DatabaseSync} = await import('node:sqlite');
    const broken = new DatabaseSync(brokenPath);
    try {
      broken.exec(`
        CREATE TABLE chat_close_ratings (
          closed_event_id INTEGER PRIMARY KEY,
          connection_id TEXT NOT NULL DEFAULT '',
          device_id TEXT NOT NULL,
          chat_jid TEXT NOT NULL,
          status TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);
    } finally {
      broken.close();
    }
    const helper = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      'helpers',
      'run-bootstrap-on-db.ts',
    );
    const {stdout} = await execFileAsync(process.execPath, [helper, brokenPath], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
      env: {...process.env, GOWA_LITE_DB_PATH: brokenPath},
      timeout: 60_000,
    }).catch((err: {stdout?: string; stderr?: string; message: string}) => {
      throw new Error(`bootstrap helper failed: ${err.message}\nstdout: ${err.stdout ?? ''}\nstderr: ${err.stderr ?? ''}`);
    });
    const marker = 'BOOTSTRAP_RESULT ';
    const line = stdout.split('\n').find((l) => l.startsWith(marker));
    assert.ok(line, `helper printed no result line; stdout: ${stdout}`);
    const result = JSON.parse(line.slice(marker.length)) as {
      importOk: boolean;
      bootstrapThrew: boolean;
      errorMessage: string;
    };
    assert.equal(result.importOk, true, 'the import must not crash on a broken schema');
    assert.equal(result.bootstrapThrew, true, 'the bootstrap must throw on a broken schema');
    assert.match(result.errorMessage, /bootstrap/i, 'the error must name the bootstrap');
  });
});
