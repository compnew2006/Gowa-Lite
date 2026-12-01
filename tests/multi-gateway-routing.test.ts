import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair, type MockGowaServer} from './helpers/mock-gowa-multi.ts';

/**
 * Phase 3.3 + 3.4 — multi-gateway routing integration tests
 * (in-process Express mount, two mock gateways).
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set
 * at module top — a static server import would open the default
 * ./gowa-lite.db before the env assignment runs.
 *
 * Device `d1` is known on connection B ONLY (seeded by alias), so every
 * device-scoped call must reach mock B and never mock A. GET /api/devices
 * is device-less, so it goes to the default connection (A, created first).
 * A third connection C + device `d3` proves the 3.4 send guard: an
 * unreachable/disabled connection fails before any gateway request.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-multi-gateway-routing-'));
const dbPath = path.join(tmpDir, 'routing.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT_JID = '201000000001@s.whatsapp.net';

describe('multi-gateway-routing', () => {
  let dbMod: typeof import('../server/db.ts');
  let pair: MockGowaPair;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let connAId: string;
  let connBId: string;
  let connCId: string;

  async function api(
    pathName: string,
    method = 'GET',
    body?: unknown,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  /** Requests on one mock whose path matches exactly (optionally by method). */
  function count(mock: MockGowaServer, pathName: string, method?: string): number {
    return mock.requests.filter(
      (r) => r.path === pathName && (method === undefined || r.method === method),
    ).length;
  }

  before(async () => {
    pair = await startMockGowaPair();

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const deviceRoutes = await import('../server/routes/devices.ts');
    const inboxRoutes = await import('../server/routes/unified-inbox.ts');

    const admin = dbMod.createUser({
      username: 'routingadmin',
      display_name: 'Routing Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminToken = dbMod.createSession(admin.id);

    // A first: it is the default (first enabled) connection.
    // Repo creation does NO probe — the mocks are only hit by routed calls.
    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on B ONLY — every device-scoped call must go to B.
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    const app = express();
    app.use(express.json());
    app.use(
      deviceRoutes.registerDeviceRoutes({
        resetAndReconnect: () => {},
        resetConnection: () => {},
      } as never),
    );
    app.use(
      inboxRoutes.registerUnifiedInboxRoutes({
        broadcast: () => {},
        getDeviceOwnJid: () => '',
      } as never),
    );
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('send to d1 reaches gateway B only', async () => {
    const {status, json} = await api(
      `/api/unified/chats/d1/${encodeURIComponent(CHAT_JID)}/send`,
      'POST',
      {message: 'hello from B'},
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(count(pair.b, '/send/message', 'POST'), 1, 'B must get the send');
    assert.equal(count(pair.a, '/send/message', 'POST'), 0, 'A must see no send');
    const results = json.results as Record<string, unknown>;
    assert.equal(typeof results.message_id, 'string');
    assert.ok((results.message_id as string).startsWith('msg-conn-b-'), 'message_id must be B-tagged');
  });

  it('message fetch for d1 reaches gateway B only', async () => {
    // NOTE: the mock records url.pathname, which keeps %40 encoded.
    const path = `/chat/${encodeURIComponent(CHAT_JID)}/messages`;
    const beforeB = count(pair.b, path, 'GET');
    const beforeA = count(pair.a, path, 'GET');
    const {status, json} = await api(
      `/api/unified/chats/d1/${encodeURIComponent(CHAT_JID)}/messages?limit=5`,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.ok(count(pair.b, path, 'GET') > beforeB, 'B must serve the fetch');
    assert.equal(count(pair.a, path, 'GET'), beforeA, 'A must see no fetch');
    const results = json.results as Record<string, unknown>;
    assert.ok(Array.isArray(results.data), 'results.data must be an array');
  });

  it('history for d1 reaches gateway B only', async () => {
    const path = `/chat/${encodeURIComponent(CHAT_JID)}/history`;
    const beforeB = count(pair.b, path, 'POST');
    const beforeA = count(pair.a, path, 'POST');
    const {status, json} = await api(
      `/api/unified/chats/d1/${encodeURIComponent(CHAT_JID)}/history`,
      'POST',
      {count: 10},
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(count(pair.b, path, 'POST'), beforeB + 1, 'B must serve history');
    assert.equal(count(pair.a, path, 'POST'), beforeA, 'A must see no history');
  });

  it('QR login for d1 reaches gateway B only', async () => {
    const {status, json} = await api('/api/devices/d1/login');
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(count(pair.b, '/devices/d1/login', 'GET'), 1, 'B must serve the QR');
    assert.equal(count(pair.a, '/devices/d1/login', 'GET'), 0, 'A must see no QR request');
    const results = json.results as Record<string, unknown>;
    assert.equal(typeof results.qr_link, 'string');
  });

  it('reconnect for d1 reaches gateway B only', async () => {
    const {status, json} = await api('/api/devices/d1/reconnect', 'POST', {});
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(count(pair.b, '/devices/d1/reconnect', 'POST'), 1, 'B must get reconnect');
    assert.equal(count(pair.a, '/devices/d1/reconnect', 'POST'), 0, 'A must see no reconnect');
  });

  it('status for d1 reaches gateway B only', async () => {
    // Delta-based: the earlier send test's guard already fetched status once.
    const beforeB = count(pair.b, '/devices/d1/status', 'GET');
    const beforeA = count(pair.a, '/devices/d1/status', 'GET');
    const {status, json} = await api('/api/devices/d1/status');
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(count(pair.b, '/devices/d1/status', 'GET'), beforeB + 1, 'B must serve status');
    assert.equal(count(pair.a, '/devices/d1/status', 'GET'), beforeA, 'A must see no status request');
    assert.equal((json.results as Record<string, unknown>).is_logged_in, true);
  });

  it('GET /api/devices (device-less) lists BOTH enabled connections, d1 twice, tagged', async () => {
    // Phase 5: the device-less list merges every enabled connection instead
    // of going to the default connection only.
    const beforeB = count(pair.b, '/devices', 'GET');
    const beforeA = count(pair.a, '/devices', 'GET');
    const {status, json} = await api('/api/devices');
    assert.equal(status, 200, JSON.stringify(json));
    assert.ok(count(pair.a, '/devices', 'GET') > beforeA, 'A must serve the list');
    assert.ok(count(pair.b, '/devices', 'GET') > beforeB, 'B must serve the list too');
    const results = json.results as Array<Record<string, unknown>>;
    const d1Rows = results.filter((r) => r.id === 'd1');
    assert.equal(d1Rows.length, 2, 'd1 must appear once per connection');
    const names = d1Rows.map((r) => r.connection_name).sort();
    assert.deepEqual(names, ['Gateway A', 'Gateway B']);
    assert.ok(d1Rows.every((r) => r.source === 'live' && r.connection_status === 'connected'));
  });

  it('ambiguous device (d1 also on A) fails 400 with zero sends on either gateway', async () => {
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    const sendsBeforeA = count(pair.a, '/send/message', 'POST');
    const sendsBeforeB = count(pair.b, '/send/message', 'POST');
    const {status, json} = await api(
      `/api/unified/chats/d1/${encodeURIComponent(CHAT_JID)}/send`,
      'POST',
      {message: 'must not send'},
    );
    assert.equal(status, 400, JSON.stringify(json));
    assert.equal(json.code, 'DEVICE_CONNECTION_AMBIGUOUS');
    assert.equal(count(pair.a, '/send/message', 'POST'), sendsBeforeA, 'A must see no send');
    assert.equal(count(pair.b, '/send/message', 'POST'), sendsBeforeB, 'B must see no send');
  });

  it('3.4 guard: send to a device on an unreachable connection fails 502 with zero gateway requests', async () => {
    // Connection C points at live mock A, so any gateway attempt would be
    // recorded — the guard must fail before the fetch, on the registry row.
    connCId = dbMod.createGowaConnection({name: 'Gateway C', url: pair.a.baseUrl}).id;
    dbMod.setAccountAlias('d3', 'Line C', connCId);
    dbMod.setGowaConnectionStatus(connCId, 'unreachable', 'probe failed: timeout');
    const before = pair.a.requests.filter((r) => r.deviceId === 'd3').length;
    const {status, json} = await api(
      `/api/unified/chats/d3/${encodeURIComponent(CHAT_JID)}/send`,
      'POST',
      {message: 'must not send'},
    );
    assert.equal(status, 502, JSON.stringify(json));
    assert.equal(json.code, 'CONNECTION_UNREACHABLE');
    assert.ok(String(json.message).includes('probe failed: timeout'), 'error must carry last_error');
    assert.equal(
      pair.a.requests.filter((r) => r.deviceId === 'd3').length,
      before,
      'the unreachable gateway must receive zero requests for d3',
    );
  });

  it('3.4 guard: send to a device on a disabled connection fails 503 with zero gateway requests', async () => {
    dbMod.setGowaConnectionEnabled(connCId, false);
    const before = pair.a.requests.filter((r) => r.deviceId === 'd3').length;
    const {status, json} = await api(
      `/api/unified/chats/d3/${encodeURIComponent(CHAT_JID)}/send`,
      'POST',
      {message: 'must not send'},
    );
    assert.equal(status, 503, JSON.stringify(json));
    assert.equal(json.code, 'CONNECTION_DISABLED');
    assert.equal(
      pair.a.requests.filter((r) => r.deviceId === 'd3').length,
      before,
      'the disabled gateway must receive zero requests for d3',
    );
  });
});
