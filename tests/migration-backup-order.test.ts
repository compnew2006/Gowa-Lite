import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';

/**
 * Review fix 7 — the pre-migration backup must precede the plaintext
 * password upgrade: `getGowaConfig()` upgrades a plaintext legacy
 * `gowa_password` to encrypted ON READ, so calling it before
 * `makeBackup()` would bake the upgraded value into the "pre-migration"
 * backup and lose the original. The backup must hold the exact
 * pre-migration bytes; the live DB may upgrade afterwards.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-migration-order-'));
const dbPath = path.join(tmpDir, 'order.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const PLAINTEXT_PASSWORD = 'legacy-plaintext-secret';

function settingValue(dbFile: string, key: string): string | null {
  const db = new DatabaseSync(dbFile, {readOnly: true});
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | {value: string}
      | undefined;
    return row?.value ?? null;
  } finally {
    db.close();
  }
}

describe('migration-backup-order', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrate: typeof import('../server/db/migrate-multi-gateway.ts');
  let backupMod: typeof import('../scripts/backup-db.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrate = await import('../server/db/migrate-multi-gateway.ts');
    backupMod = await import('../scripts/backup-db.ts');

    dbMod.createUser({
      username: 'orderadmin',
      display_name: 'Migration Order Admin',
      role: 'admin',
      password: 'x'.repeat(12),
    });
    // Legacy single-gateway config with a PLAINTEXT password: the read
    // in getGowaConfig() upgrades it in place.
    dbMod.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gowa_url', ?, datetime('now'))")
      .run('http://127.0.0.1:9');
    dbMod.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gowa_username', ?, datetime('now'))")
      .run('legacy-user');
    dbMod.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gowa_password', ?, datetime('now'))")
      .run(PLAINTEXT_PASSWORD);
    assert.equal(settingValue(dbPath, 'gowa_password'), PLAINTEXT_PASSWORD);
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('pre-migration-backup-predates-password-upgrade: the backup holds the plaintext password', async () => {
    const result = await migrate.migrateSingleGatewayToFirstConnection();
    assert.equal(result.status, 'migrated');
    assert.ok(result.backupPath, 'a pre-migration backup must exist');
    assert.ok(fs.existsSync(result.backupPath!));
    assert.equal(backupMod.verifyBackup(result.backupPath!), true);

    // The backup is the pre-migration snapshot: the legacy password in
    // it is still the plaintext value (the upgrade must have happened
    // only after the backup was taken).
    assert.equal(settingValue(result.backupPath!, 'gowa_password'), PLAINTEXT_PASSWORD);
    // ...while the live DB has moved on: the legacy keys are deleted by
    // the migration (the password now lives encrypted on the connection).
    assert.equal(settingValue(dbPath, 'gowa_password'), null);
  });
});
