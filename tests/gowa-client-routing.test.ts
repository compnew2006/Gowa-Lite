import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Phase 3.1 — gowa-client per-connection routing unit tests.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set at
 * module top (a static server import would open the default
 * ./gowa-lite.db before the env assignment runs).
 *
 * The mock pair proves routing by identity: A and B answer /devices
 * with the same device ids but different JIDs, and /assets/* with
 * gateway-tagged bytes.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gowa-client-routing-'));
const dbPath = path.join(tmpDir, 'routing.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('gowa-client-routing', () => {
  let dbMod: typeof import('../server/db.ts');
  let client: typeof import('../server/gowa-client.ts');
  let pair: MockGowaPair;
  let connAId: string;
  let connBId: string;

  function codeOf(err: unknown): string | undefined {
    return (err as {code?: string} | null)?.code;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    client = await import('../server/gowa-client.ts');

    // A first: it is the default (first enabled) connection.
    connAId = dbMod.createGowaConnection({
      name: 'Gateway A',
      url: pair.a.baseUrl,
      username: 'gowa-a',
      password: 'pw-a-secret',
    }).id;
    connBId = dbMod.createGowaConnection({
      name: 'Gateway B',
      url: pair.b.baseUrl,
      username: 'gowa-b',
      password: 'pw-b-secret',
    }).id;
  });

  after(async () => {
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('disabled connection rejects CONNECTION_DISABLED with zero gateway requests', async () => {
    dbMod.setGowaConnectionEnabled(connAId, false);
    try {
      const before = pair.a.requests.length;
      await assert.rejects(
        client.gowaFetch('/devices', {connectionId: connAId}),
        (err: unknown) => codeOf(err) === 'CONNECTION_DISABLED',
      );
      assert.equal(pair.a.requests.length, before, 'disabled must be a pure registry read');
    } finally {
      dbMod.setGowaConnectionEnabled(connAId, true);
    }
  });

  it('unknown connection id rejects 404 CONNECTION_NOT_FOUND with zero gateway requests', async () => {
    const beforeA = pair.a.requests.length;
    const beforeB = pair.b.requests.length;
    await assert.rejects(
      client.gowaFetch('/devices', {connectionId: '00000000-0000-4000-8000-000000000000'}),
      (err: unknown) =>
        codeOf(err) === 'CONNECTION_NOT_FOUND' &&
        (err as {status?: number}).status === 404,
    );
    assert.equal(pair.a.requests.length, beforeA);
    assert.equal(pair.b.requests.length, beforeB);
  });

  it('enabled connection fetches from its own gateway with the decrypted password', async () => {
    const beforeB = pair.b.requests.length;
    const devices = await client.gowaFetch<Array<{id: string; jid: string}>>('/devices', {
      connectionId: connAId,
    });
    assert.ok(Array.isArray(devices));
    assert.equal(devices[0]?.jid, '201000000101@s.whatsapp.net', 'must be gateway A identity');
    assert.equal(pair.b.requests.length, beforeB, 'gateway B must see nothing');
    const last = [...pair.a.requests].reverse().find((r) => r.path === '/devices');
    assert.ok(last, 'gateway A must have seen /devices');
    assert.equal(
      last.auth,
      `Basic ${Buffer.from('gowa-a:pw-a-secret').toString('base64')}`,
      'the stored (encrypted) password must be decrypted and sent',
    );
  });

  it('gowaFetchBinary rejects an absolute URL from the other gateway origin (400, zero requests there)', async () => {
    const beforeA = pair.a.requests.filter((r) => r.path.startsWith('/assets/')).length;
    await assert.rejects(
      client.gowaFetchBinary(`${pair.a.baseUrl}/assets/x.png`, {
        deviceId: 'd1',
        connectionId: connBId,
      }),
      (err: unknown) => codeOf(err) === 'INVALID_ASSET_PATH',
    );
    assert.equal(
      pair.a.requests.filter((r) => r.path.startsWith('/assets/')).length,
      beforeA,
      'the other gateway must never be fetched',
    );
  });

  it('gowaFetchBinary with a relative path fetches from the device connection gateway', async () => {
    const asset = await client.gowaFetchBinary('/assets/photo.jpg', {
      deviceId: 'd1',
      connectionId: connBId,
    });
    assert.ok(asset.buffer.toString('utf8').includes('asset-bytes-conn-b'), 'bytes must be B-tagged');
    const hit = pair.b.requests.find((r) => r.path === '/assets/photo.jpg');
    assert.ok(hit, 'gateway B must have served the asset');
    assert.equal(hit.deviceId, 'd1', 'X-Device-Id must be forwarded');
    assert.equal(
      hit.auth,
      `Basic ${Buffer.from('gowa-b:pw-b-secret').toString('base64')}`,
      'the Binary call must authenticate as connection B',
    );
  });
});
