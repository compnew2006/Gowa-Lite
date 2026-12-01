import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Review fix (phase 3, item 4) — `idx_close_rating_device_status`
 * (schema.ts, Task 3.1 D7) was missing from CATEGORY_B_INDEXES, so a
 * future rebuild of `chat_close_ratings` through the migration path
 * would silently drop it until the next boot. The migration's
 * category-B index list must cover every index schema.ts creates for
 * every category-B table, with the same definition.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-category-b-indexes-'));
const dbPath = path.join(tmpDir, 'category-b-indexes.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CONN = 'conn-b-00000000-0000-4000-8000-000000000001';

function normSql(sql: string): string {
  return sql
    .replace(/IF NOT EXISTS/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+\(/g, '(')
    .trim();
}

describe('category-B migration index list (review fix, item 4)', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrateMod: typeof import('../server/db/migrate-multi-gateway.ts');
  let registryMod: typeof import('../server/db/gateway-registry-repo.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrateMod = await import('../server/db/migrate-multi-gateway.ts');
    registryMod = await import('../server/db/gateway-registry-repo.ts');
    dbMod.db
      .prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'B', 'http://127.0.0.1:9/b', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      )
      .run(CONN);
  });

  after(() => {
    dbMod.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('every schema.ts index on a category-B table is in CATEGORY_B_INDEXES with the same definition', () => {
    const categoryB = registryMod.DEVICE_TABLES.filter((t) => t.category === 'b').map((t) => t.table);
    assert.ok(categoryB.includes('chat_close_ratings'));
    for (const table of categoryB) {
      const live = dbMod.db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
        )
        .all(table) as Array<{name: string; sql: string}>;
      const listed = migrateMod.CATEGORY_B_INDEXES[table] ?? [];
      const listedByName = new Map(listed.map((entry) => [entry.name, normSql(entry.sql)]));
      for (const index of live) {
        assert.ok(
          listedByName.has(index.name),
          `${table}: index ${index.name} exists in schema.ts but is missing from CATEGORY_B_INDEXES`,
        );
        assert.equal(
          listedByName.get(index.name),
          normSql(index.sql),
          `${table}: index ${index.name} definition in CATEGORY_B_INDEXES must match schema.ts`,
        );
      }
    }
    // The index this review caught, named explicitly.
    const ratings = (migrateMod.CATEGORY_B_INDEXES['chat_close_ratings'] ?? []).map((e) => e.name);
    assert.ok(ratings.includes('idx_close_rating_device_status'));
  });

  it('a rebuild that drops idx_close_rating_device_status gets it back from the migration path', () => {
    dbMod.db
      .prepare(
        `INSERT INTO chat_close_ratings
           (closed_event_id, connection_id, device_id, chat_jid, status, expires_at)
         VALUES (?, ?, 'dev-1', '201000000001@s.whatsapp.net', 'queued', ?)`,
      )
      .run(7001, CONN, Date.now() + 3_600_000);
    // Simulate what a table rebuild does to indexes: the index is gone
    // while the rows survive.
    dbMod.db.exec('DROP INDEX IF EXISTS idx_close_rating_device_status');
    assert.equal(
      Number(
        (
          dbMod.db
            .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'idx_close_rating_device_status'")
            .get() as {n: number}
        ).n,
      ),
      0,
      'the index must be gone before the migration step runs',
    );
    migrateMod.migrateCategoryB('chat_close_ratings', CONN);
    const restored = dbMod.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_close_rating_device_status'")
      .get() as {sql: string} | undefined;
    assert.ok(restored, 'the migration step must recreate the index');
    assert.equal(
      normSql(restored.sql),
      normSql(
        'CREATE INDEX idx_close_rating_device_status ON chat_close_ratings (device_id, status, rated_at DESC)',
      ),
    );
    assert.equal(
      Number(
        (
          dbMod.db.prepare('SELECT COUNT(*) AS n FROM chat_close_ratings WHERE closed_event_id = ?').get(7001) as {
            n: number;
          }
        ).n,
      ),
      1,
      'the rating row must survive the index restoration',
    );
  });
});
