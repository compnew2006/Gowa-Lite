import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Review fix (phase 3, item 3) — creating or updating a user with bare
 * devices while no connection is enabled must fail early with a clear
 * 400, not roll the whole creation back with a raw
 * SQLITE_CONSTRAINT_FOREIGNKEY (500). Before this fix
 * `stampBareDevicePairs` returned the ('', device) pairs unchanged
 * when no enabled connection existed, and the insert into
 * `user_device_access` failed the connection FK.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-no-conn-user-'));
const dbPath = path.join(tmpDir, 'no-conn-user.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('create/update user with bare devices and no enabled connection', () => {
  let dbMod: typeof import('../server/db.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
  });

  after(() => {
    dbMod.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('createUser with bare devices and no enabled connection fails with a clear 400 and creates no user', () => {
    assert.throws(
      () =>
        dbMod.createUser({
          username: 'no-conn-agent',
          display_name: 'No Conn Agent',
          role: 'agent',
          allowed_device_ids: ['dev-1'],
          password: 'test-password-123',
        }),
      (err: unknown) => {
        assert.equal((err as {status?: number}).status, 400);
        assert.equal((err as {code?: string}).code, 'NO_ENABLED_CONNECTION');
        assert.match((err as Error).message, /بوابة مفعّلة/);
        return true;
      },
    );
    assert.equal(
      Number(
        (
          dbMod.db
            .prepare('SELECT COUNT(*) AS n FROM users WHERE username = ?')
            .get('no-conn-agent') as {n: number}
        ).n,
      ),
      0,
      'no user row may be created when the 400 is thrown',
    );
  });

  it('updateUser with bare devices and no enabled connection fails with a clear 400 and keeps the old access', () => {
    const user = dbMod.createUser({
      username: 'plain-agent',
      display_name: 'Plain Agent',
      role: 'agent',
      password: 'test-password-123',
    });
    assert.throws(
      () =>
        dbMod.updateUser(user.id, {
          allowed_device_ids: ['dev-1'],
        }),
      (err: unknown) => {
        assert.equal((err as {status?: number}).status, 400);
        assert.equal((err as {code?: string}).code, 'NO_ENABLED_CONNECTION');
        return true;
      },
    );
    const after = dbMod.getUserById(user.id);
    assert.ok(after);
    assert.deepEqual(after.allowed_device_ids, []);
  });

  it('with one enabled connection, bare devices stamp to it and creation succeeds', () => {
    const conn = dbMod.createGowaConnection({name: 'Only GW', url: 'http://127.0.0.1:9/only'});
    const user = dbMod.createUser({
      username: 'stamped-agent',
      display_name: 'Stamped Agent',
      role: 'agent',
      allowed_device_ids: ['dev-1'],
      password: 'test-password-123',
    });
    assert.ok(user);
    // The wire/display shape stays bare, but the stored row must be
    // stamped with the enabled connection.
    assert.deepEqual(user.allowed_device_ids, ['dev-1']);
    const stored = dbMod.db
      .prepare('SELECT connection_id, device_id FROM user_device_access WHERE user_id = ?')
      .get(user.id) as {connection_id: string; device_id: string};
    assert.equal(stored.connection_id, conn.id);
    assert.equal(stored.device_id, 'dev-1');
  });
});
