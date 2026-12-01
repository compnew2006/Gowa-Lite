import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';
import {countConnectionRows, seedConnectionDeviceRows} from './helpers/seed-connection-rows.ts';

/**
 * Phase 2.2 + 2.3 — gateway registry API tests (in-process Express mount).
 *
 * Only node/express/test modules are imported statically: server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set
 * at module top — a static server import would open the default
 * ./gowa-lite.db before the env assignment runs (see the registry test
 * file header note in the phase-2 log).
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-api-'));
const dbPath = path.join(tmpDir, 'api.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const MARKER = ['gw', 'api', 'leak', '4d2c'].join('-');

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('gateway-connections-api', () => {
  let dbMod: typeof import('../server/db.ts');
  let pair: MockGowaPair;
  let unauthMock: Server;
  let unauthUrl: string;
  let deadUrl: string;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let managerToken: string;
  let agentToken: string;
  let resetCalls = 0;

  async function api(
    pathName: string,
    method = 'GET',
    body?: unknown,
    token: string = adminToken,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function connectionCount(): number {
    return dbMod.listGowaConnections().length;
  }

  before(async () => {
    pair = await startMockGowaPair();
    unauthMock = createServer((_req, res) => {
      // No `code` in the body, so gowaFetch falls back to GOWA_UNAUTHORIZED.
      res.writeHead(401, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({message: 'bad credentials'}));
    });
    const unauthPort = await listen(unauthMock);
    unauthUrl = `http://127.0.0.1:${unauthPort}`;
    const deadProbe = createServer();
    const deadPort = await listen(deadProbe);
    await new Promise<void>((resolve) => deadProbe.close(() => resolve()));
    deadUrl = `http://127.0.0.1:${deadPort}`;

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const routes = await import('../server/routes/gateway-connections.ts');

    const admin = dbMod.createUser({
      username: 'apiadmin',
      display_name: 'API Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    const managerRole = dbMod.getRoleBySlug('manager');
    assert.ok(managerRole, 'manager system role must be seeded');
    const manager = dbMod.createUser({
      username: 'apimanager',
      display_name: 'API Manager',
      role: 'agent',
      role_id: managerRole.id,
      password: 'ManagerPass123',
    });
    const agent = dbMod.createUser({
      username: 'apiagent',
      display_name: 'API Agent',
      role: 'agent',
      password: 'AgentPass123',
    });
    adminToken = dbMod.createSession(admin.id);
    managerToken = dbMod.createSession(manager.id);
    agentToken = dbMod.createSession(agent.id);

    const app = express();
    app.use(express.json());
    app.use(
      routes.registerGatewayConnectionRoutes({
        resetAndReconnect: () => {
          resetCalls += 1;
        },
        // Stage 6 (F4): the routes now reset one connection at a time.
        resetConnection: () => {
          resetCalls += 1;
        },
      }),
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
    if (unauthMock) await new Promise<void>((resolve) => unauthMock.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('GET as manager (settings:read, no settings:write) returns 200', async () => {
    const {status, json} = await api('/api/settings/gateways', 'GET', undefined, managerToken);
    assert.equal(status, 200);
    assert.deepEqual(json.results, []);
  });

  it('GET as agent (no settings:read) returns 403', async () => {
    const {status} = await api('/api/settings/gateways', 'GET', undefined, agentToken);
    assert.equal(status, 403);
  });

  it('POST as manager without settings:write returns 403', async () => {
    const {status, json} = await api(
      '/api/settings/gateways',
      'POST',
      {name: 'Nope', url: pair.a.baseUrl},
      managerToken,
    );
    assert.equal(status, 403);
    assert.equal(json.code, 'FORBIDDEN');
  });

  it('POST with a reachable gateway creates the connection (201, connected)', async () => {
    const {status, json} = await api('/api/settings/gateways', 'POST', {
      name: 'Gateway A',
      url: pair.a.baseUrl,
      username: 'gowa',
      password: MARKER,
    });
    assert.equal(status, 201);
    const results = json.results as Record<string, unknown>;
    assert.equal(results.name, 'Gateway A');
    assert.equal(results.status, 'connected');
    assert.equal(results.has_password, true);
    assert.ok(!('password' in results));
    assert.ok(!('password_enc' in results));
    assert.ok(!JSON.stringify(json).includes(MARKER), 'marker must not leak in the response');
    assert.equal(connectionCount(), 1);
  });

  it('POST with a duplicate name (any case) returns 400 CONNECTION_NAME_TAKEN', async () => {
    const beforeCount = connectionCount();
    const {status, json} = await api('/api/settings/gateways', 'POST', {
      name: 'gateway a',
      url: pair.b.baseUrl,
    });
    assert.equal(status, 400);
    assert.equal(json.code, 'CONNECTION_NAME_TAKEN');
    assert.equal(connectionCount(), beforeCount);
  });

  it('POST with an unreachable gateway returns 400 CONNECTION_PROBE_FAILED', async () => {
    const beforeCount = connectionCount();
    const {status, json} = await api('/api/settings/gateways', 'POST', {
      name: 'Dead',
      url: deadUrl,
    });
    assert.equal(status, 400);
    assert.equal(json.code, 'CONNECTION_PROBE_FAILED');
    const results = json.results as Record<string, unknown>;
    assert.equal(results.code, 'GOWA_UNREACHABLE');
    assert.equal(connectionCount(), beforeCount);
  });

  it('POST with a 401 gateway returns 400 CONNECTION_PROBE_FAILED with GOWA_UNAUTHORIZED', async () => {
    const beforeCount = connectionCount();
    const {status, json} = await api('/api/settings/gateways', 'POST', {
      name: 'BadAuth',
      url: unauthUrl,
      username: 'u',
      password: 'wrong',
    });
    assert.equal(status, 400);
    assert.equal(json.code, 'CONNECTION_PROBE_FAILED');
    assert.equal((json.results as Record<string, unknown>).code, 'GOWA_UNAUTHORIZED');
    assert.equal(connectionCount(), beforeCount);
  });

  it('PATCH name-only succeeds without any probe request', async () => {
    const target = dbMod.getConnectionByName('Gateway A')!;
    const probesBefore = pair.a.requests.filter((r) => r.path === '/devices').length;
    const {status, json} = await api(`/api/settings/gateways/${target.id}`, 'PATCH', {
      name: 'Gateway A Renamed',
    });
    assert.equal(status, 200);
    assert.equal((json.results as Record<string, unknown>).name, 'Gateway A Renamed');
    const probesAfter = pair.a.requests.filter((r) => r.path === '/devices').length;
    assert.equal(probesAfter, probesBefore, 'name-only PATCH must not probe');
  });

  it('PATCH changing the URL to an unreachable gateway is rejected and keeps the old URL', async () => {
    const target = dbMod.getConnectionByName('Gateway A Renamed')!;
    const {status, json} = await api(`/api/settings/gateways/${target.id}`, 'PATCH', {
      url: deadUrl,
    });
    assert.equal(status, 400);
    assert.equal(json.code, 'CONNECTION_PROBE_FAILED');
    assert.equal(dbMod.getGowaConnection(target.id)?.url, pair.a.baseUrl);
  });

  it('PATCH changing the URL to a reachable gateway succeeds', async () => {
    const target = dbMod.getConnectionByName('Gateway A Renamed')!;
    const {status, json} = await api(`/api/settings/gateways/${target.id}`, 'PATCH', {
      url: pair.b.baseUrl,
    });
    assert.equal(status, 200);
    assert.equal((json.results as Record<string, unknown>).url, pair.b.baseUrl);
    assert.equal((json.results as Record<string, unknown>).status, 'connected');
  });

  it('POST /test without an id probes candidate values and creates no row', async () => {
    const beforeCount = connectionCount();
    const {status, json} = await api('/api/settings/gateways/test', 'POST', {
      url: pair.a.baseUrl,
      username: 'candidate',
      password: 'candidate-pass',
    });
    assert.equal(status, 200);
    const results = json.results as Record<string, unknown>;
    assert.equal(results.ok, true);
    assert.equal(results.devicesCount, 2);
    assert.equal(connectionCount(), beforeCount);
  });

  it('POST /test without an id fails cleanly on bad values and creates no row', async () => {
    const beforeCount = connectionCount();
    const bad = await api('/api/settings/gateways/test', 'POST', {
      url: unauthUrl,
      username: 'u',
      password: 'wrong',
    });
    assert.equal(bad.status, 200);
    assert.equal((bad.json.results as Record<string, unknown>).ok, false);
    assert.equal((bad.json.results as Record<string, unknown>).code, 'GOWA_UNAUTHORIZED');
    const empty = await api('/api/settings/gateways/test', 'POST', {url: ''});
    assert.equal(empty.status, 400);
    assert.equal(empty.json.code, 'INVALID_GOWA_URL');
    assert.equal(connectionCount(), beforeCount);
  });

  it('POST /:id/test updates the stored status (auth_failed on 401)', async () => {
    const target = dbMod.createGowaConnection({name: 'AuthFail', url: unauthUrl});
    const {status, json} = await api(`/api/settings/gateways/${target.id}/test`, 'POST', {});
    assert.equal(status, 200);
    assert.equal((json.results as Record<string, unknown>).ok, false);
    assert.equal((json.results as Record<string, unknown>).code, 'GOWA_UNAUTHORIZED');
    assert.equal(dbMod.getGowaConnection(target.id)?.status, 'auth_failed');
    assert.ok((dbMod.getGowaConnection(target.id)?.last_checked_at ?? 0) > 0);
  });

  it('disable writes status disabled, re-enable writes status unknown', async () => {
    const target = dbMod.getConnectionByName('Gateway A Renamed')!;
    const disabled = await api(`/api/settings/gateways/${target.id}/disable`, 'POST', {});
    assert.equal(disabled.status, 200);
    assert.equal((disabled.json.results as Record<string, unknown>).enabled, false);
    assert.equal((disabled.json.results as Record<string, unknown>).status, 'disabled');
    const enabled = await api(`/api/settings/gateways/${target.id}/enable`, 'POST', {});
    assert.equal(enabled.status, 200);
    assert.equal((enabled.json.results as Record<string, unknown>).enabled, true);
    assert.equal((enabled.json.results as Record<string, unknown>).status, 'unknown');
  });

  it('DELETE a connection with known devices returns 400 CONNECTION_HAS_DEVICES with the count', async () => {
    const target = dbMod.getConnectionByName('Gateway A Renamed')!;
    dbMod.setAccountAlias('d1', 'Line 1', target.id);
    dbMod.setAccountAlias('d2', 'Line 2', target.id);
    const {status, json} = await api(`/api/settings/gateways/${target.id}`, 'DELETE');
    assert.equal(status, 400);
    assert.equal(json.code, 'CONNECTION_HAS_DEVICES');
    assert.equal((json.results as Record<string, unknown>).devices_count, 2);
    assert.ok(dbMod.getGowaConnection(target.id), 'connection must survive a refused delete');
  });

  it('DELETE a connection without devices purges all its orphan rows in the 23 tables', async () => {
    const admin = dbMod.listUsers().find((u) => u.username === 'apiadmin')!;
    const doomed = dbMod.createGowaConnection({name: 'Orphaned', url: pair.a.baseUrl});
    const kept = dbMod.createGowaConnection({name: 'Survivor', url: pair.b.baseUrl});
    seedConnectionDeviceRows(dbMod.db, {connectionId: doomed.id, userId: admin.id});
    seedConnectionDeviceRows(dbMod.db, {connectionId: kept.id, userId: admin.id});
    // Simulate devices already deleted through the UI: the three
    // known-device sources are empty, the other 18 tables still hold
    // orphan history for this connection.
    for (const table of ['user_device_access', 'chat_assignments', 'chat_sync_state']) {
      dbMod.db.prepare(`DELETE FROM ${table} WHERE connection_id = ?`).run(doomed.id);
    }
    const before = countConnectionRows(dbMod.db, doomed.id);
    assert.equal(before.cached_messages, 1);
    assert.equal(before.user_device_access, 0);

    const {status} = await api(`/api/settings/gateways/${doomed.id}`, 'DELETE');
    assert.equal(status, 200);
    assert.equal(dbMod.getGowaConnection(doomed.id), null);
    const after = countConnectionRows(dbMod.db, doomed.id);
    assert.ok(
      Object.values(after).every((n) => n === 0),
      `orphan rows must be zero in all 23 tables, got ${JSON.stringify(after)}`,
    );
    const keptCounts = countConnectionRows(dbMod.db, kept.id);
    assert.ok(Object.values(keptCounts).every((n) => n === 1), 'other connection untouched');
  });

  it('unknown connection ids return 404 CONNECTION_NOT_FOUND', async () => {
    const patch = await api('/api/settings/gateways/no-such-id', 'PATCH', {name: 'X'});
    assert.equal(patch.status, 404);
    assert.equal(patch.json.code, 'CONNECTION_NOT_FOUND');
    const del = await api('/api/settings/gateways/no-such-id', 'DELETE');
    assert.equal(del.status, 404);
    const test = await api('/api/settings/gateways/no-such-id/test', 'POST', {});
    assert.equal(test.status, 404);
  });
});
