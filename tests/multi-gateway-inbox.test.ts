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
 * Phase 5 — unified inbox across two gateways (in-process Express mount).
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set
 * at module top — a static server import would open the default
 * ./gowa-lite.db before the env assignment runs.
 *
 * Device `d1` is known on BOTH connections (aliases Line A / Line B), so
 * the same bare device id must appear twice everywhere, tagged per
 * connection, and the same chat jid must appear once per connection.
 * The mock serves, per gateway, one shared chat
 * (201000000001@s.whatsapp.net, gateway-tagged name) plus one private
 * chat (…011 for A, …022 for B).
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-multi-gateway-inbox-'));
const dbPath = path.join(tmpDir, 'inbox.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const SHARED_JID = '201000000001@s.whatsapp.net';
const PRIVATE_A_JID = '201000000011@s.whatsapp.net';
const PRIVATE_B_JID = '201000000022@s.whatsapp.net';

describe('multi-gateway-inbox', () => {
  let dbMod: typeof import('../server/db.ts');
  let lifecycleRepo: typeof import('../server/db/lifecycle-repo.ts');
  let pair: MockGowaPair;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let adminId: number;
  let connAId: string;
  let connBId: string;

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

  /** The inbox list is wrapped: {code, message, results: {data, ...}}. */
  function inbox(json: Record<string, unknown>): Record<string, unknown> {
    return json.results as Record<string, unknown>;
  }

  function chatsOf(json: Record<string, unknown>): Array<Record<string, unknown>> {
    return (inbox(json).data ?? []) as Array<Record<string, unknown>>;
  }

  before(async () => {
    pair = await startMockGowaPair();

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    lifecycleRepo = await import('../server/db/lifecycle-repo.ts');
    const deviceRoutes = await import('../server/routes/devices.ts');
    const inboxRoutes = await import('../server/routes/unified-inbox.ts');

    const admin = dbMod.createUser({
      username: 'inboxadmin',
      display_name: 'Inbox Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminId = admin.id;
    adminToken = dbMod.createSession(admin.id);

    // A first: it is the default (first enabled) connection.
    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on BOTH connections — the collision case.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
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

  it('5.1 inbox merges both connections: shared chat twice, tagged; no errors', async () => {
    const {status, json} = await api('/api/unified/chats?deviceIds=d1');
    assert.equal(status, 200, JSON.stringify(json));
    const chats = chatsOf(json);
    assert.equal(chats.length, 4, '2 chats per connection: shared + private');
    const shared = chats.filter((c) => c.jid === SHARED_JID);
    assert.equal(shared.length, 2, 'the shared jid must appear once per connection');
    const byConnection = new Map(shared.map((c) => [c.connection_id as string, c]));
    assert.equal(byConnection.get(connAId)?.connection_name, 'Gateway A');
    assert.equal(byConnection.get(connAId)?.name, 'Chat on gateway-a');
    assert.equal(byConnection.get(connBId)?.connection_name, 'Gateway B');
    assert.equal(byConnection.get(connBId)?.name, 'Chat on gateway-b');
    assert.ok(chats.some((c) => c.jid === PRIVATE_A_JID && c.connection_id === connAId));
    assert.ok(chats.some((c) => c.jid === PRIVATE_B_JID && c.connection_id === connBId));
    assert.deepEqual(inbox(json).connection_errors, [], 'no connection failed');
    assert.equal(inbox(json).no_enabled_connections, false);
    const accounts = inbox(json).accounts as Array<Record<string, unknown>>;
    const d1Accounts = accounts.filter((a) => a.id === 'd1');
    assert.equal(d1Accounts.length, 2, 'd1 must appear once per connection in accounts');
    assert.deepEqual(
      d1Accounts.map((a) => a.display_name).sort(),
      ['Line A', 'Line B'],
    );
  });

  it('5.1 B down: A list complete + connection_errors=[B] + 200, zero /chats to B', async () => {
    pair.b.setDevicesDown(true);
    const chatsBeforeB = count(pair.b, '/chats', 'GET');
    try {
      const {status, json} = await api('/api/unified/chats?deviceIds=d1');
      assert.equal(status, 200, JSON.stringify(json));
      const chats = chatsOf(json);
      assert.equal(chats.length, 2, 'only A chats survive');
      assert.ok(chats.every((c) => c.connection_id === connAId));
      assert.ok(chats.some((c) => c.jid === SHARED_JID));
      assert.ok(chats.some((c) => c.jid === PRIVATE_A_JID));
      assert.ok(!chats.some((c) => c.jid === PRIVATE_B_JID));
      const errors = inbox(json).connection_errors as Array<Record<string, unknown>>;
      assert.equal(errors.length, 1, 'exactly one failing connection');
      assert.equal(errors[0].connection_id, connBId);
      assert.equal(errors[0].connection_name, 'Gateway B');
      assert.equal(typeof errors[0].message, 'string');
      assert.ok((errors[0].message as string).length > 0);
      assert.equal(
        count(pair.b, '/chats', 'GET'),
        chatsBeforeB,
        'no chat fetch is attempted on the down connection',
      );
      // 5.2 (down window): assignable-accounts keeps B's d1 cached only.
      const assignable = await api('/api/users/assignable-accounts');
      assert.equal(assignable.status, 200, JSON.stringify(assignable.json));
      const catalog = assignable.json.results as Record<string, unknown>;
      const d1Rows = (catalog.accounts as Array<Record<string, unknown>>).filter(
        (a) => a.id === 'd1',
      );
      assert.equal(d1Rows.length, 2);
      const liveA = d1Rows.find((a) => a.connection_id === connAId);
      const cachedB = d1Rows.find((a) => a.connection_id === connBId);
      assert.equal(liveA?.source, 'live');
      assert.equal(liveA?.display_name, 'Line A');
      assert.equal(cachedB?.source, 'cached');
      assert.equal(cachedB?.state, 'disconnected');
      assert.equal(cachedB?.display_name, 'Line B');
      assert.equal(catalog.gowa_reachable, true, 'A is still reachable');
    } finally {
      pair.b.setDevicesDown(false);
    }
  });

  it('5.3 disabling B hides its chats immediately; re-enabling brings them back', async () => {
    const devicesBeforeB = count(pair.b, '/devices', 'GET');
    dbMod.setGowaConnectionEnabled(connBId, false);
    try {
      const hidden = await api('/api/unified/chats?deviceIds=d1');
      assert.equal(hidden.status, 200, JSON.stringify(hidden.json));
      const chats = chatsOf(hidden.json);
      assert.equal(chats.length, 2, 'only A chats while B is disabled');
      assert.ok(chats.every((c) => c.connection_id === connAId));
      assert.deepEqual(inbox(hidden.json).connection_errors, [], 'a disabled connection is not an error');
      assert.equal(
        count(pair.b, '/devices', 'GET'),
        devicesBeforeB,
        'no live request goes to a disabled connection',
      );
    } finally {
      dbMod.setGowaConnectionEnabled(connBId, true);
    }
    const restored = await api('/api/unified/chats?deviceIds=d1');
    assert.equal(restored.status, 200, JSON.stringify(restored.json));
    assert.equal(chatsOf(restored.json).length, 4, 'B chats return on re-enable');
    assert.ok(chatsOf(restored.json).some((c) => c.connection_id === connBId));
  });

  it('5.3 disabling all connections yields no_enabled_connections', async () => {
    dbMod.setGowaConnectionEnabled(connAId, false);
    dbMod.setGowaConnectionEnabled(connBId, false);
    try {
      const {status, json} = await api('/api/unified/chats?deviceIds=d1');
      assert.equal(status, 200, JSON.stringify(json));
      assert.equal(chatsOf(json).length, 0);
      assert.equal(inbox(json).no_enabled_connections, true);
      assert.deepEqual(inbox(json).accounts, []);
    } finally {
      dbMod.setGowaConnectionEnabled(connAId, true);
      dbMod.setGowaConnectionEnabled(connBId, true);
    }
  });

  it('5.2 /api/devices and /api/unified/accounts list d1 twice, tagged live/connected', async () => {
    const devices = await api('/api/devices');
    assert.equal(devices.status, 200, JSON.stringify(devices.json));
    const d1Devices = (devices.json.results as Array<Record<string, unknown>>).filter(
      (d) => d.id === 'd1',
    );
    assert.equal(d1Devices.length, 2, 'd1 must appear once per connection');
    const byConn = new Map(d1Devices.map((d) => [d.connection_id as string, d]));
    assert.equal(byConn.get(connAId)?.connection_name, 'Gateway A');
    assert.equal(byConn.get(connAId)?.source, 'live');
    assert.equal(byConn.get(connAId)?.connection_status, 'connected');
    assert.equal(byConn.get(connAId)?.resolved_name, 'Line A');
    assert.equal(byConn.get(connBId)?.connection_name, 'Gateway B');
    assert.equal(byConn.get(connBId)?.source, 'live');
    assert.equal(byConn.get(connBId)?.connection_status, 'connected');
    assert.equal(byConn.get(connBId)?.resolved_name, 'Line B');
    assert.deepEqual(devices.json.connection_errors, []);

    const accounts = await api('/api/unified/accounts');
    assert.equal(accounts.status, 200, JSON.stringify(accounts.json));
    const d1Accounts = (accounts.json.results as Array<Record<string, unknown>>).filter(
      (a) => a.id === 'd1',
    );
    assert.equal(d1Accounts.length, 2);
    assert.deepEqual(
      d1Accounts.map((a) => a.display_name).sort(),
      ['Line A', 'Line B'],
    );
    assert.ok(
      d1Accounts.every((a) => a.source === 'live' && a.connection_status === 'connected'),
    );
  });

  it('5.2 disabled connection contributes cached/disconnected devices only, zero live requests', async () => {
    const devicesBeforeB = count(pair.b, '/devices', 'GET');
    dbMod.setGowaConnectionEnabled(connBId, false);
    try {
      const devices = await api('/api/devices');
      assert.equal(devices.status, 200, JSON.stringify(devices.json));
      const d1Rows = (devices.json.results as Array<Record<string, unknown>>).filter(
        (d) => d.id === 'd1',
      );
      assert.equal(d1Rows.length, 2);
      const cachedB = d1Rows.find((d) => d.connection_id === connBId);
      assert.equal(cachedB?.source, 'cached');
      assert.equal(cachedB?.state, 'disconnected');
      assert.equal(cachedB?.connection_status, 'disabled');
      assert.equal(cachedB?.resolved_name, 'Line B');
      assert.equal(
        count(pair.b, '/devices', 'GET'),
        devicesBeforeB,
        'no live request goes to a disabled connection',
      );

      const accounts = await api('/api/unified/accounts');
      assert.equal(accounts.status, 200, JSON.stringify(accounts.json));
      const d1Accounts = (accounts.json.results as Array<Record<string, unknown>>).filter(
        (a) => a.id === 'd1',
      );
      const cachedAccountB = d1Accounts.find((a) => a.connection_id === connBId);
      assert.equal(cachedAccountB?.source, 'cached');
      assert.equal(cachedAccountB?.state, 'disconnected');
      assert.equal(cachedAccountB?.connection_status, 'disabled');
    } finally {
      dbMod.setGowaConnectionEnabled(connBId, true);
    }
  });

  it('5.2 /api/users/assignable-accounts lists d1 live on both connections', async () => {
    const {status, json} = await api('/api/users/assignable-accounts');
    assert.equal(status, 200, JSON.stringify(json));
    const catalog = json.results as Record<string, unknown>;
    assert.equal(catalog.gowa_reachable, true);
    assert.deepEqual(catalog.connection_errors, []);
    const d1Rows = (catalog.accounts as Array<Record<string, unknown>>).filter(
      (a) => a.id === 'd1',
    );
    assert.equal(d1Rows.length, 2);
    assert.ok(d1Rows.every((a) => a.source === 'live'));
    assert.deepEqual(
      d1Rows.map((a) => a.display_name).sort(),
      ['Line A', 'Line B'],
    );
  });

  it('tab scope: same (d1, jid) closed on A and open on B stays two tagged rows', async () => {
    const now = new Date().toISOString();
    const nowMs = Date.now();
    // The closed row's closed_at is "now" — later than any cached customer
    // message from the earlier tests, so the reopen evaluation in the
    // all-tab call must not reopen it mid-test.
    lifecycleRepo.upsertChatAssignmentRow({
      deviceId: 'd1',
      chatJid: SHARED_JID,
      connectionId: connAId,
      status: 'closed',
      assignedUserId: adminId,
      assignedAt: null,
      claimedAt: null,
      closedById: adminId,
      closedAt: now,
      closeReason: 'done',
      cachedTitle: 'Chat on gateway-a',
      lastActivityMs: nowMs,
      updatedAt: nowMs,
    });
    lifecycleRepo.upsertChatAssignmentRow({
      deviceId: 'd1',
      chatJid: SHARED_JID,
      connectionId: connBId,
      status: 'open',
      assignedUserId: adminId,
      assignedAt: now,
      claimedAt: now,
      closedById: null,
      closedAt: null,
      closeReason: '',
      cachedTitle: 'Chat on gateway-b',
      lastActivityMs: nowMs,
      updatedAt: nowMs,
    });

    const closed = await api('/api/unified/chats?deviceIds=d1&tab=closed');
    assert.equal(closed.status, 200, JSON.stringify(closed.json));
    const closedShared = chatsOf(closed.json).filter((c) => c.jid === SHARED_JID);
    assert.equal(closedShared.length, 1, 'closed tab shows only the A copy');
    assert.equal(closedShared[0].connection_id, connAId);
    assert.equal(
      (closedShared[0].lifecycle as Record<string, unknown> | undefined)?.status,
      'closed',
    );

    const all = await api('/api/unified/chats?deviceIds=d1&tab=all');
    assert.equal(all.status, 200, JSON.stringify(all.json));
    const allShared = chatsOf(all.json).filter((c) => c.jid === SHARED_JID);
    assert.equal(allShared.length, 2, 'all tab shows both copies, no dedup across connections');
    const statuses = new Map(
      allShared.map((c) => [
        c.connection_id as string,
        (c.lifecycle as Record<string, unknown> | undefined)?.status,
      ]),
    );
    assert.equal(statuses.get(connAId), 'closed');
    assert.equal(statuses.get(connBId), 'open');
  });
});
