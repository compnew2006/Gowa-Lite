import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {countConnectionRows, seedConnectionDeviceRows} from './helpers/seed-connection-rows.ts';

/**
 * Phase 2.1 — gateway registry repository tests.
 *
 * The leak marker is built with join() (never written as a literal
 * password in this file) so a `grep` for the value cannot match the
 * source itself; the test proves the value never appears in a JSON
 * response, in server logs, or in the stored (encrypted) column.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-registry-'));
const dbPath = path.join(tmpDir, 'registry.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;

const MARKER = ['gw', 'leak', 'probe', '7f3a', 'z9'].join('-');
const WEBHOOK_MARKER = ['wh', 'leak', 'probe', '7f3a', 'z9'].join('-');

describe('gateway-registry', () => {
  let dbMod: typeof import('../server/db.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('creates and reads a connection with flags only, no secrets', () => {
    const created = dbMod.createGowaConnection({
      name: 'Riyadh',
      url: 'http://127.0.0.1:19001',
      username: 'gowa-user',
      password: 'gowa-pass-1',
      webhook_secret: 'hook-1',
    });
    assert.equal(created.name, 'Riyadh');
    assert.equal(created.url, 'http://127.0.0.1:19001');
    assert.equal(created.username, 'gowa-user');
    assert.equal(created.has_password, true);
    assert.equal(created.has_webhook_secret, true);
    assert.equal(created.enabled, true);
    assert.equal(created.status, 'unknown');
    assert.ok(!('password' in created), 'public view must not carry a password field');
    assert.ok(!('webhook_secret' in created), 'public view must not carry a webhook secret field');
    assert.ok(!('password_enc' in created), 'public view must not carry the encrypted column');

    const fetched = dbMod.getGowaConnection(created.id);
    assert.deepEqual(fetched, created);
    assert.equal(dbMod.getConnectionByName('riyadh')?.id, created.id);
    assert.equal(dbMod.getConnectionByName('RIYADH')?.id, created.id);
  });

  it('lists connections sorted by name', () => {
    dbMod.createGowaConnection({name: 'Jeddah', url: 'http://127.0.0.1:19002'});
    dbMod.createGowaConnection({name: 'Abha', url: 'http://127.0.0.1:19003'});
    const names = dbMod.listGowaConnections().map((c) => c.name);
    assert.deepEqual(names, ['Abha', 'Jeddah', 'Riyadh']);
  });

  it('rejects a duplicate name case-insensitively', () => {
    const beforeCount = dbMod.listGowaConnections().length;
    assert.throws(
      () => dbMod.createGowaConnection({name: 'RIYADH', url: 'http://127.0.0.1:19004'}),
      (err: unknown) => {
        const coded = err as {code?: unknown; status?: unknown};
        assert.equal(coded.code, 'CONNECTION_NAME_TAKEN');
        assert.equal(coded.status, 400);
        return true;
      },
    );
    assert.equal(dbMod.listGowaConnections().length, beforeCount);
  });

  it('updates fields, clears the password, and renames', () => {
    const target = dbMod.getConnectionByName('Jeddah')!;
    const renamed = dbMod.updateGowaConnection(target.id, {name: 'Jeddah North'});
    assert.equal(renamed?.name, 'Jeddah North');
    assert.equal(renamed?.has_password, false);

    const withPass = dbMod.updateGowaConnection(target.id, {
      url: 'http://127.0.0.1:19005/',
      password: 'new-pass',
    });
    assert.equal(withPass?.url, 'http://127.0.0.1:19005');
    assert.equal(withPass?.has_password, true);

    const cleared = dbMod.updateGowaConnection(target.id, {password: ''});
    assert.equal(cleared?.has_password, false);

    assert.throws(
      () => dbMod.updateGowaConnection(target.id, {name: 'Riyadh'}),
      (err: unknown) => (err as {code?: unknown}).code === 'CONNECTION_NAME_TAKEN',
    );
    assert.equal(dbMod.updateGowaConnection('no-such-id', {name: 'X'}), null);
  });

  it('disables with status disabled and re-enables with status unknown', () => {
    const target = dbMod.getConnectionByName('Abha')!;
    const disabled = dbMod.setGowaConnectionEnabled(target.id, false);
    assert.equal(disabled?.enabled, false);
    assert.equal(disabled?.status, 'disabled');
    const enabled = dbMod.setGowaConnectionEnabled(target.id, true);
    assert.equal(enabled?.enabled, true);
    assert.equal(enabled?.status, 'unknown');
    assert.equal(dbMod.setGowaConnectionEnabled('no-such-id', false), null);
  });

  it('writes lifecycle status only through setGowaConnectionStatus', () => {
    const target = dbMod.getConnectionByName('Abha')!;
    const before = Date.now();
    const updated = dbMod.setGowaConnectionStatus(target.id, 'unreachable', 'boom');
    assert.equal(updated?.status, 'unreachable');
    assert.equal(updated?.last_error, 'boom');
    assert.ok((updated?.last_checked_at ?? 0) >= before);
    assert.equal(dbMod.setGowaConnectionStatus('no-such-id', 'connected'), null);
  });

  it('returns credentials only through the server-side getter', () => {
    const created = dbMod.createGowaConnection({
      name: 'Creds',
      url: 'http://127.0.0.1:19006',
      username: 'u',
      password: 'p4ss-word',
      webhook_secret: 'hook-secret',
    });
    const creds = dbMod.getGowaConnectionWithCredentials(created.id);
    assert.equal(creds?.password, 'p4ss-word');
    assert.equal(creds?.webhook_secret, 'hook-secret');
    assert.equal(dbMod.getGowaConnectionWithCredentials('no-such-id'), null);
  });

  it('upgrades a legacy plaintext secret to encrypted on first read', () => {
    const created = dbMod.createGowaConnection({
      name: 'Legacy',
      url: 'http://127.0.0.1:19007',
    });
    dbMod.db
      .prepare('UPDATE gowa_connections SET password_enc = ? WHERE id = ?')
      .run('legacy-plain-value', created.id);
    const creds = dbMod.getGowaConnectionWithCredentials(created.id);
    assert.equal(creds?.password, 'legacy-plain-value');
    const stored = dbMod.db
      .prepare('SELECT password_enc AS v FROM gowa_connections WHERE id = ?')
      .get(created.id) as {v: string};
    assert.ok(stored.v.startsWith('enc:v1:'), 'stored value must be re-encrypted');
    assert.ok(!stored.v.includes('legacy-plain-value'));
  });

  it('never leaks the password marker in responses, logs, or stored columns', () => {
    const logs: string[] = [];
    const origLog = console.log;
    const origError = console.error;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    let createdId = '';
    try {
      const created = dbMod.createGowaConnection({
        name: 'LeakCheck',
        url: 'http://127.0.0.1:19008',
        username: 'leak-user',
        password: MARKER,
        webhook_secret: WEBHOOK_MARKER,
      });
      createdId = created.id;
      const listed = dbMod.listGowaConnections();
      const fetched = dbMod.getGowaConnection(createdId);
      const byName = dbMod.getConnectionByName('LeakCheck');
      const blob = JSON.stringify({listed, fetched, byName});
      assert.ok(!blob.includes(MARKER), 'password marker must not appear in responses');
      assert.ok(!blob.includes(WEBHOOK_MARKER), 'webhook marker must not appear in responses');
    } finally {
      console.log = origLog;
      console.error = origError;
    }
    assert.ok(
      !logs.join('\n').includes(MARKER),
      'password marker must not appear in server logs',
    );
    assert.ok(
      !logs.join('\n').includes(WEBHOOK_MARKER),
      'webhook marker must not appear in server logs',
    );
    const stored = dbMod.db
      .prepare('SELECT password_enc AS p, webhook_secret_enc AS w FROM gowa_connections WHERE id = ?')
      .get(createdId) as {p: string; w: string};
    assert.ok(stored.p.startsWith('enc:v1:'));
    assert.ok(stored.w.startsWith('enc:v1:'));
    assert.ok(!stored.p.includes(MARKER));
    assert.ok(!stored.w.includes(WEBHOOK_MARKER));
    // And the server-side getter still decrypts both correctly.
    const creds = dbMod.getGowaConnectionWithCredentials(createdId);
    assert.equal(creds?.password, MARKER);
    assert.equal(creds?.webhook_secret, WEBHOOK_MARKER);
  });

  it('cleans up one device locally and keeps its other rows', () => {
    const admin = dbMod.createUser({
      username: 'regadmin',
      display_name: 'Reg Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    const connA = dbMod.createGowaConnection({name: 'CleanA', url: 'http://127.0.0.1:19009'});
    const connB = dbMod.createGowaConnection({name: 'CleanB', url: 'http://127.0.0.1:19010'});
    seedConnectionDeviceRows(dbMod.db, {connectionId: connA.id, userId: admin.id});
    seedConnectionDeviceRows(dbMod.db, {connectionId: connB.id, userId: admin.id});
    dbMod.setAccountAlias('d1', 'Line A', connA.id);
    dbMod.setAccountAlias('d1', 'Line B', connB.id);

    const out = dbMod.deleteDeviceLocalRows(connA.id, 'd1');
    assert.equal(out.aliasRemoved, true);
    assert.equal(out.accessRows, 1);
    assert.equal(out.assignmentRows, 1);
    assert.equal(out.syncRows, 1);

    const pairs = dbMod.listKnownDeviceIds();
    assert.ok(!pairs.some((p) => p.connectionId === connA.id && p.deviceId === 'd1'));
    assert.ok(pairs.some((p) => p.connectionId === connB.id && p.deviceId === 'd1'));
    // History is kept deliberately: the cached message survives.
    const kept = dbMod.db
      .prepare('SELECT COUNT(*) AS c FROM cached_messages WHERE connection_id = ? AND device_id = ?')
      .get(connA.id, 'd1') as {c: number};
    assert.equal(kept.c, 1);
    assert.equal(dbMod.getAccountAlias('d1', connB.id), 'Line B');
  });

  it('deletes a connection and purges all its orphan rows in the 23 tables', () => {
    const admin = dbMod.listUsers().find((u) => u.username === 'regadmin')!;
    const doomed = dbMod.createGowaConnection({name: 'Doomed', url: 'http://127.0.0.1:19011'});
    const kept = dbMod.createGowaConnection({name: 'Kept', url: 'http://127.0.0.1:19012'});
    seedConnectionDeviceRows(dbMod.db, {connectionId: doomed.id, userId: admin.id});
    seedConnectionDeviceRows(dbMod.db, {connectionId: kept.id, userId: admin.id});
    dbMod.setAccountAlias('d1', 'Doomed Line', doomed.id);

    const before = countConnectionRows(dbMod.db, doomed.id);
    assert.ok(Object.values(before).every((n) => n === 1), 'one seeded row per table');

    assert.equal(dbMod.deleteGowaConnection(doomed.id), true);
    assert.equal(dbMod.getGowaConnection(doomed.id), null);
    const after = countConnectionRows(dbMod.db, doomed.id);
    assert.ok(
      Object.values(after).every((n) => n === 0),
      `orphan rows must be zero in all 23 tables, got ${JSON.stringify(after)}`,
    );
    assert.equal(dbMod.getAccountAlias('d1', doomed.id), '');
    const keptCounts = countConnectionRows(dbMod.db, kept.id);
    assert.ok(Object.values(keptCounts).every((n) => n === 1), 'other connection untouched');
    assert.equal(dbMod.deleteGowaConnection(doomed.id), false);
  });
});
