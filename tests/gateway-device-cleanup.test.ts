import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {seedConnectionDeviceRows} from './helpers/seed-connection-rows.ts';

/**
 * Phase 2.6 — device-delete local cleanup tests (in-process Express mount).
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), after GOWA_LITE_DB_PATH is set.
 * The gateway is a tiny local mock: DELETE /devices/:id succeeds for a
 * known device and 404s otherwise. The legacy single-gateway config
 * (setGowaConfig) still drives gowaFetch here — per-connection routing
 * lands in phase 3.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-device-cleanup-'));
const dbPath = path.join(tmpDir, 'cleanup.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('gateway-device-cleanup', () => {
  let dbMod: typeof import('../server/db.ts');
  let gateway: Server;
  const deletedOnGateway = new Set<string>();
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let adminId: number;
  let connectionId: string;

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

  before(async () => {
    gateway = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const match = /^\/devices\/([^/]+)$/.exec(url.pathname);
      // Stateful: the first DELETE of d1 succeeds; a second one 404s
      // (the device is already gone from the gateway) — the realistic
      // failing-delete path for a device the caller may access.
      if (req.method === 'DELETE' && match && decodeURIComponent(match[1]) === 'd1') {
        if (deletedOnGateway.has('d1')) {
          res.writeHead(404, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no such device'}));
          return;
        }
        deletedOnGateway.add('d1');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({code: 'SUCCESS', results: {id: 'd1'}}));
        return;
      }
      res.writeHead(404, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no such device'}));
    });
    const gatewayPort = await listen(gateway);

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const routes = await import('../server/routes/devices.ts');

    const admin = dbMod.createUser({
      username: 'cleanupadmin',
      display_name: 'Cleanup Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminToken = dbMod.createSession(admin.id);
    adminId = admin.id;
    // Legacy single-gateway config still drives gowaFetch in phase 2.
    dbMod.setGowaConfig({url: `http://127.0.0.1:${gatewayPort}`, username: '', password: ''});

    const connection = dbMod.createGowaConnection({
      name: 'Cleanup',
      url: `http://127.0.0.1:${gatewayPort}`,
    });
    connectionId = connection.id;
    seedConnectionDeviceRows(dbMod.db, {connectionId, userId: admin.id});
    dbMod.setAccountAlias('d1', 'Line 1', connectionId);

    const app = express();
    app.use(express.json());
    app.use(
      routes.registerDeviceRoutes({
        resetAndReconnect: () => {},
        resetConnection: () => {},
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
    if (gateway) await new Promise<void>((resolve) => gateway.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('deleting a device through the API empties the scoped known-device list', async () => {
    const before = dbMod.listKnownDeviceIds();
    assert.ok(before.some((p) => p.connectionId === connectionId && p.deviceId === 'd1'));

    const {status} = await api('/api/devices/d1', 'DELETE');
    assert.equal(status, 200);

    const after = dbMod.listKnownDeviceIds();
    assert.ok(!after.some((p) => p.connectionId === connectionId && p.deviceId === 'd1'));
    assert.equal(dbMod.getAccountAlias('d1', connectionId), '');
    for (const table of ['user_device_access', 'chat_assignments', 'chat_sync_state']) {
      const row = dbMod.db
        .prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE connection_id = ? AND device_id = ?`)
        .get(connectionId, 'd1') as {c: number};
      assert.equal(row.c, 0, `${table} must be empty for the deleted device`);
    }
    // History is deliberately kept: re-adding the device revives it.
    const kept = dbMod.db
      .prepare('SELECT COUNT(*) AS c FROM cached_messages WHERE connection_id = ? AND device_id = ?')
      .get(connectionId, 'd1') as {c: number};
    assert.equal(kept.c, 1);
  });

  it('a failed gateway delete keeps the local rows', async () => {
    // Re-seed the known-device rows, then delete the same device again:
    // the gateway now 404s (already deleted there), so the route must
    // fail BEFORE any local cleanup.
    dbMod.db
      .prepare('INSERT INTO user_device_access (connection_id, user_id, device_id) VALUES (?, ?, ?)')
      .run(connectionId, adminId, 'd1');
    dbMod.setAccountAlias('d1', 'Line 1', connectionId);
    const {status, json} = await api('/api/devices/d1', 'DELETE');
    assert.equal(status, 404);
    assert.equal(json.code, 'NOT_FOUND');
    const pairs = dbMod.listKnownDeviceIds();
    assert.ok(pairs.some((p) => p.connectionId === connectionId && p.deviceId === 'd1'));
  });
});
