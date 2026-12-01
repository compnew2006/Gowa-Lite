import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Phase 2.5 — fresh-install bootstrap tests.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), after GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-bootstrap-'));
const dbPath = path.join(tmpDir, 'bootstrap.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;

describe('gateway-bootstrap', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrateMod: typeof import('../server/db/migrate-multi-gateway.ts');
  let pair: MockGowaPair;

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrateMod = await import('../server/db/migrate-multi-gateway.ts');
  });

  after(async () => {
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('a fresh install with a gateway URL creates exactly one connection', () => {
    const session = dbMod.initializeFirstAdmin({
      username: 'bootadmin',
      displayName: 'Boot Admin',
      password: 'AdminPass123',
      passwordHashOverride: dbMod.hashPassword('AdminPass123'),
      gowaUrl: pair.a.baseUrl,
      gowaName: 'First Gateway',
      gowaUsername: 'gowa',
      gowaPassword: 'boot-pass',
    });
    assert.ok(session, 'first admin must be created');
    const connections = dbMod.listGowaConnections();
    assert.equal(connections.length, 1);
    assert.equal(connections[0].name, 'First Gateway');
    assert.equal(connections[0].url, pair.a.baseUrl);
    assert.equal(connections[0].username, 'gowa');
    assert.equal(connections[0].has_password, true);
    assert.equal(connections[0].status, 'unknown');
    // And no legacy single-gateway keys were written.
    assert.equal(dbMod.getSetting('gowa_url'), null);
    assert.equal(dbMod.getSetting('gowa_username'), null);
    assert.equal(dbMod.getSetting('gowa_password'), null);
  });

  it('a second bootstrap attempt creates no second connection', () => {
    const again = dbMod.initializeFirstAdmin({
      username: 'second',
      displayName: 'Second',
      password: 'AdminPass123',
      passwordHashOverride: dbMod.hashPassword('AdminPass123'),
      gowaUrl: pair.b.baseUrl,
      gowaUsername: 'gowa',
    });
    assert.equal(again, null);
    assert.equal(dbMod.listGowaConnections().length, 1);
  });

  it('starting up on a bootstrapped DB creates no second connection', async () => {
    const result = await migrateMod.migrateSingleGatewayToFirstConnection();
    assert.equal(result.status, 'already-migrated');
    assert.equal(dbMod.listGowaConnections().length, 1);
  });

  it('a connection name defaults to the URL hostname when none is given', () => {
    // Proven through the shared helper (same code path as bootstrap):
    assert.equal(
      dbMod.defaultConnectionNameForUrl(pair.b.baseUrl),
      '127.0.0.1',
    );
    assert.equal(
      dbMod.defaultConnectionNameForUrl('not a url at all'),
      'الخادم الرئيسي',
    );
  });
});
