import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import http, {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {WebSocket} from 'ws';
import {expandWsBatchFrame, extractWsEventTarget} from '../src/lib/events.ts';
import type {GowaDevice} from '../server/gowa-client.ts';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Phase 4 — multi-gateway WS bridge + per-connection webhooks.
 *
 * Two mock gateways (A/B) share device `d1` with different JIDs. The
 * bridge reconciles both for real (HTTP /devices + live upstream WS
 * sockets), so "drop B" and "reset B" are exercised against live
 * sockets, not stubs.
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set
 * at module top — a static server import would open the default
 * ./gowa-lite.db before the env assignment runs.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-multi-gateway-ws-'));
const dbPath = path.join(tmpDir, 'ws.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;
const prevWebhookSecret = process.env.GOWA_WEBHOOK_SECRET;

const CHAT_JID = '201000000001@s.whatsapp.net';
const FOREIGN_JID = '201000000099@s.whatsapp.net';
const JID_A = '201000000101@s.whatsapp.net';
const JID_B = '201000000202@s.whatsapp.net';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(
  predicate: () => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await sleep(50);
  }
}

function sign(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function messageResult(id: string, content: string): Record<string, unknown> {
  return {
    id,
    chat_jid: CHAT_JID,
    sender_jid: FOREIGN_JID,
    content,
    timestamp: '2026-11-30T00:00:00Z',
    is_from_me: false,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
  };
}

describe('multi-gateway-ws (phase 4)', () => {
  let dbMod: typeof import('../server/db.ts');
  let wsMod: typeof import('../server/ws-bridge.ts');
  // Dynamic imports (see header): event-routing pulls in chat-lifecycle
  // and chat-sync, which open the DB — they must load AFTER the env
  // assignment above, i.e. inside before().
  let findEventDevice: typeof import('../server/ws-bridge/event-routing.ts').findEventDevice;
  let hasDeviceAccess: typeof import('../server/rbac.ts').hasDeviceAccess;
  let bridge: InstanceType<typeof import('../server/ws-bridge.ts').GowaWsBridge>;
  let pair: MockGowaPair;
  let httpServer: Server;
  let appServer: Server;
  let base: string;
  let adminToken: string;
  let connAId: string;
  let connBId: string;
  let clientWs: WebSocket;
  const frames: Array<Record<string, unknown>> = [];

  function allEvents(): Array<Record<string, unknown>> {
    return frames.flatMap((f) => expandWsBatchFrame(f as never) as unknown as Array<Record<string, unknown>>);
  }

  function bridgeStatusFrames(): Array<Record<string, unknown>> {
    return allEvents().filter((f) => f.code === 'BRIDGE_STATUS');
  }

  function messageFrames(): Array<Record<string, unknown>> {
    return allEvents().filter((f) => f.code === 'MESSAGE_RECEIVED');
  }

  function latestBridgeStatus(): Record<string, unknown> {
    const list = bridgeStatusFrames();
    assert.ok(list.length > 0, 'expected at least one BRIDGE_STATUS frame');
    return list[list.length - 1];
  }

  async function postWebhook(
    pathName: string,
    secret: string,
    body: Record<string, unknown>,
  ): Promise<{status: number; text: string; json: Record<string, unknown> | null}> {
    const raw = JSON.stringify(body);
    const res = await fetch(`${base}${pathName}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(secret, raw)},
      body: raw,
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return {status: res.status, text, json};
  }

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
    pair = await startMockGowaPair();

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    wsMod = await import('../server/ws-bridge.ts');
    ({findEventDevice} = await import('../server/ws-bridge/event-routing.ts'));
    ({hasDeviceAccess} = await import('../server/rbac.ts'));
    const webhookMod = await import('../server/routes/gowa-webhook.ts');
    const deviceRoutes = await import('../server/routes/devices.ts');

    const admin = dbMod.createUser({
      username: 'wsadmin',
      display_name: 'WS Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminToken = dbMod.createSession(admin.id);

    // A first: it is the default (first enabled) connection.
    connAId = dbMod.createGowaConnection({
      name: 'Gateway A',
      url: pair.a.baseUrl,
      webhook_secret: 'secret-a',
    }).id;
    connBId = dbMod.createGowaConnection({
      name: 'Gateway B',
      url: pair.b.baseUrl,
      webhook_secret: 'secret-b',
    }).id;
    // d1 is known on BOTH connections locally (alias rows) — the
    // ambiguity case for connection-less resolution.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);
    dbMod.setAccountAlias('d2-conn-b', 'Second B', connBId);

    httpServer = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const port = await new Promise<number>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });

    bridge = new wsMod.GowaWsBridge(httpServer);
    // Constructor reconcile runs async — wait until both sub-relays
    // hold their devices AND their upstream sockets are open.
    await bridge.reconcileUpstreams();
    await waitFor(
      () => pair.a.upstreamSocketCount() === 2 && pair.b.upstreamSocketCount() === 2,
      'both gateways hold 2 upstream sockets',
    );

    const ticket = wsMod.issueWsTicket(admin, dbMod.createSession(admin.id));
    clientWs = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
    clientWs.on('message', (data) => {
      frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    await new Promise<void>((resolve) => clientWs.once('open', resolve));
    await sleep(100);

    const app = express();
    // Webhook router FIRST (raw body), exactly like server.ts.
    app.use(webhookMod.registerGowaWebhookRoutes(bridge));
    app.use(express.json());
    app.use(deviceRoutes.registerDeviceRoutes(bridge));
    appServer = app.listen(0, '127.0.0.1');
    const appPort = await new Promise<number>((resolve) => {
      appServer.once('listening', () =>
        resolve((appServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${appPort}`;
  });

  after(async () => {
    try {
      clientWs?.close();
    } catch {
      // ignore
    }
    try {
      bridge?.shutdown();
    } catch {
      // ignore
    }
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (appServer) await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
    if (prevWebhookSecret === undefined) delete process.env.GOWA_WEBHOOK_SECRET;
    else process.env.GOWA_WEBHOOK_SECRET = prevWebhookSecret;
  });

  it('4.1 independent reconciles: each connection holds its own devices, sockets and status', async () => {
    const conns = bridge.listUpstreamConnections();
    assert.equal(conns.length, 2, 'exactly the two registry connections');
    const byId = new Map(conns.map((c) => [c.connection_id, c]));
    const a = byId.get(connAId);
    const b = byId.get(connBId);
    assert.ok(a && b);
    assert.equal(a.status, 'connected');
    assert.equal(b.status, 'connected');
    assert.deepEqual([...a.upstream_devices].sort(), ['d1', 'd2-conn-a']);
    assert.deepEqual([...b.upstream_devices].sort(), ['d1', 'd2-conn-b']);
    assert.equal(dbMod.getGowaConnection(connAId)?.status, 'connected');
    assert.equal(dbMod.getGowaConnection(connBId)?.status, 'connected');
    assert.equal(pair.a.upstreamSocketCount(), 2);
    assert.equal(pair.b.upstreamSocketCount(), 2);

    // Per-connection identity: the same device id resolves to a
    // different own-JID per connection, and to '' with no connection
    // (known on both — no guessing).
    assert.equal(bridge.getDeviceOwnJid('d1', connAId), JID_A);
    assert.equal(bridge.getDeviceOwnJid('d1', connBId), JID_B);
    assert.equal(bridge.getDeviceOwnJid('d1'), '');
    // Regression (phase3-is-from-me): the transitional '' id means the
    // DEFAULT connection — it must still resolve after syncRelays
    // dropped the '' relay, e.g. when a second fetch resolves the
    // device through '' rows written by the first fetch.
    assert.equal(bridge.getDeviceOwnJid('d1', ''), JID_A);
  });

  it('4.2 cross-injection: a MESSAGE from socket B is stamped B and does not collapse with the same id from A', async () => {
    const before = messageFrames().length;
    pair.b.sendUpstream(
      {code: 'MESSAGE_RECEIVED', message: '', result: messageResult('m-x1', 'from B'), device_id: 'd1', session_id: 'd1'},
      'd1',
    );
    await waitFor(
      () => messageFrames().some((f) => (f.result as {content?: string}).content === 'from B'),
      'B message frame arrives',
    );
    const fromB = messageFrames().find(
      (f) => (f.result as {content?: string}).content === 'from B',
    )!;
    assert.equal(fromB.connection_id, connBId, 'frame must carry connection B');
    assert.equal(fromB.device_id, 'd1');
    // The stamp is what the frontend cache patch keys on: the B frame
    // extracts to connection B, never A.
    assert.equal(extractWsEventTarget(fromB as never).connectionId, connBId);

    // Same message id, same chat, from A: the per-connection dedup key
    // must NOT collapse it into the B frame.
    pair.a.sendUpstream(
      {code: 'MESSAGE_RECEIVED', message: '', result: messageResult('m-x1', 'from A'), device_id: 'd1', session_id: 'd1'},
      'd1',
    );
    await waitFor(
      () => messageFrames().some((f) => (f.result as {content?: string}).content === 'from A'),
      'A message frame arrives despite the identical id',
    );
    const fromA = messageFrames().find(
      (f) => (f.result as {content?: string}).content === 'from A',
    )!;
    assert.equal(fromA.connection_id, connAId);
    assert.equal(messageFrames().length, before + 2, 'both frames delivered, none deduplicated away');
  });

  it('4.2 BRIDGE_STATUS carries upstream_connections[] and no new gateway-status event exists', async () => {
    const status = latestBridgeStatus();
    const result = status.result as Record<string, unknown>;
    assert.ok(!('upstream_devices' in result), 'the old flat field must be gone from the frame');
    assert.ok(Array.isArray(result.upstream_connections), 'upstream_connections[] required');
    const conns = result.upstream_connections as Array<Record<string, unknown>>;
    assert.equal(conns.length, 2);
    for (const conn of conns) {
      assert.equal(typeof conn.connection_id, 'string');
      assert.equal(typeof conn.connection_name, 'string');
      assert.equal(conn.status, 'connected');
      assert.ok(Array.isArray(conn.upstream_devices));
      assert.ok((conn.upstream_devices as string[]).includes('d1'));
    }
    assert.ok(!allEvents().some((f) => f.code === 'GATEWAY_STATUS_UPDATED'),
      'no separate gateway-status event may be invented');
  });

  it('4.2 findEventDevice + hasDeviceAccess: scoped matching, ambiguous without a connection', () => {
    const devicesA: GowaDevice[] = [
      {id: 'd1', jid: JID_A, state: 'logged_in', created_at: ''},
      {id: 'd2-conn-a', jid: JID_A, state: 'logged_in', created_at: ''},
    ];
    const devicesB: GowaDevice[] = [
      {id: 'd1', jid: JID_B, state: 'logged_in', created_at: ''},
      {id: 'd2-conn-b', jid: JID_B, state: 'logged_in', created_at: ''},
    ];
    const byConnection = new Map([
      [connAId, devicesA],
      [connBId, devicesB],
    ]);
    // Scoped: the same id resolves inside the requested connection.
    assert.equal(findEventDevice(byConnection, 'd1', '', connAId), 'd1');
    assert.equal(findEventDevice(byConnection, 'd1', '', connBId), 'd1');
    // Unscoped across both: ambiguous — undefined, never a guess.
    assert.equal(findEventDevice(byConnection, 'd1', ''), undefined);
    // A device on one connection only resolves unscoped.
    assert.equal(findEventDevice(byConnection, 'd2-conn-a', ''), 'd2-conn-a');
    // Array form (one connection's list) is unchanged.
    assert.equal(findEventDevice(devicesA, 'd1', ''), 'd1');

    const scopedUser = {allowed_device_ids: [`${connAId}::d1`]} as never;
    assert.equal(hasDeviceAccess(scopedUser, 'd1', connAId), true);
    assert.equal(hasDeviceAccess(scopedUser, 'd1', connBId), false);
    // Stage 6 (F2): the bare fallback is gone — a bare entry no longer
    // grants a NAMED connection; it only matches the legacy '' scope
    // (and the connection-unaware any-pair check).
    const bareUser = {allowed_device_ids: ['d1']} as never;
    assert.equal(hasDeviceAccess(bareUser, 'd1', connBId), false);
    assert.equal(hasDeviceAccess(bareUser, 'd1', ''), true);
    assert.equal(hasDeviceAccess(bareUser, 'd1'), true);
    assert.equal(hasDeviceAccess({allowed_device_ids: []} as never, 'd1', connBId), true);
  });

  it('4.3 cross signature: B secret on the A path → 401 and no broadcast', async () => {
    const before = messageFrames().length;
    const {status, json} = await postWebhook(`/api/webhooks/gowa/${connAId}`, 'secret-b', {
      event: 'message',
      device_id: 'd1',
      session_id: 'd1',
      payload: messageResult('m-wh-x', 'must not arrive'),
    });
    assert.equal(status, 401, JSON.stringify(json));
    assert.equal(json?.code, 'INVALID_SIGNATURE');
    await sleep(300);
    assert.equal(messageFrames().length, before, 'no event may be broadcast on a bad signature');
  });

  it('4.3 B secret on the B path → 204 + broadcast stamped B only', async () => {
    const {status} = await postWebhook(`/api/webhooks/gowa/${connBId}`, 'secret-b', {
      event: 'message',
      device_id: 'd1',
      session_id: 'd1',
      payload: messageResult('m-wh-b', 'webhook B'),
    });
    assert.equal(status, 204);
    await waitFor(
      () => messageFrames().some((f) => (f.result as {content?: string}).content === 'webhook B'),
      'webhook B frame arrives',
    );
    const frame = messageFrames().find(
      (f) => (f.result as {content?: string}).content === 'webhook B',
    )!;
    assert.equal(frame.connection_id, connBId);
    assert.equal(frame.device_id, 'd1');
  });

  it('4.3 legacy route verifies against the first connection stored secret', async () => {
    const {status} = await postWebhook('/api/webhooks/gowa', 'secret-a', {
      event: 'message',
      device_id: 'd1',
      session_id: 'd1',
      payload: messageResult('m-wh-legacy', 'legacy A'),
    });
    assert.equal(status, 204);
    await waitFor(
      () => messageFrames().some((f) => (f.result as {content?: string}).content === 'legacy A'),
      'legacy webhook frame arrives',
    );
    const frame = messageFrames().find(
      (f) => (f.result as {content?: string}).content === 'legacy A',
    )!;
    assert.equal(frame.connection_id, connAId, 'legacy route attributes to the first connection');
  });

  it('4.3 unknown connection → 404', async () => {
    const {status, json} = await postWebhook('/api/webhooks/gowa/does-not-exist', 'secret-b', {
      event: 'message',
      device_id: 'd1',
      session_id: 'd1',
      payload: messageResult('m-wh-404', 'nowhere'),
    });
    assert.equal(status, 404);
    assert.equal(json?.code, 'CONNECTION_NOT_FOUND');
  });

  it('4.3 connection without a stored secret → 401 WEBHOOK_DISABLED', async () => {
    dbMod.updateGowaConnection(connBId, {webhook_secret: ''});
    const {status, json} = await postWebhook(`/api/webhooks/gowa/${connBId}`, 'secret-b', {
      event: 'message',
      device_id: 'd1',
      session_id: 'd1',
      payload: messageResult('m-wh-nosecret', 'no secret'),
    });
    assert.equal(status, 401, JSON.stringify(json));
    assert.equal(json?.code, 'WEBHOOK_DISABLED');
  });

  it('4.3 legacy route does NOT fall back to the env secret (S5)', async () => {
    dbMod.updateGowaConnection(connAId, {webhook_secret: ''});
    process.env.GOWA_WEBHOOK_SECRET = 'env-secret-x';
    try {
      // The env secret must NOT verify on the per-connection path
      // (stored secret is empty there → disabled, not env fallback).
      const disabled = await postWebhook(`/api/webhooks/gowa/${connAId}`, 'env-secret-x', {
        event: 'message',
        device_id: 'd1',
        session_id: 'd1',
        payload: messageResult('m-wh-env-a', 'env on A path'),
      });
      assert.equal(disabled.status, 401);
      assert.equal(disabled.json?.code, 'WEBHOOK_DISABLED');
      // ...and it must NOT verify on the legacy path either (Task 1.2,
      // S5): clearing the stored secret disables the route, even while
      // the env secret stays set.
      const legacy = await postWebhook('/api/webhooks/gowa', 'env-secret-x', {
        event: 'message',
        device_id: 'd1',
        session_id: 'd1',
        payload: messageResult('m-wh-env-legacy', 'env legacy'),
      });
      assert.equal(legacy.status, 401);
      assert.equal(legacy.json?.code, 'WEBHOOK_DISABLED');
      // No broadcast frame arrives for the rejected delivery.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        messageFrames().some((f) => (f.result as {content?: string}).content === 'env legacy'),
        false,
      );
    } finally {
      delete process.env.GOWA_WEBHOOK_SECRET;
    }
  });

  it('4.4 resetConnection(B) resets B sockets only — A sockets stay open', async () => {
    const closedA = pair.a.closedUpstreamCount;
    const closedB = pair.b.closedUpstreamCount;
    bridge.resetConnection(connBId);
    // Wait for the close first: the socket count alone is stale — the
    // old entries are still listed until their close handshake lands.
    await waitFor(() => pair.b.closedUpstreamCount > closedB, 'B sockets close');
    await waitFor(() => pair.b.upstreamSocketCount() === 2, 'B sockets reopen after scoped reset');
    assert.equal(pair.a.closedUpstreamCount, closedA, 'no A socket may close');
    assert.equal(pair.a.upstreamSocketCount(), 2);
    assert.equal(dbMod.getGowaConnection(connBId)?.status, 'connected');
  });

  it('4.4 deleting a device on B resets B only (route level)', async () => {
    const closedA = pair.a.closedUpstreamCount;
    const closedB = pair.b.closedUpstreamCount;
    const {status} = await api('/api/devices/d2-conn-b', 'DELETE');
    assert.equal(status, 200);
    await waitFor(() => pair.b.closedUpstreamCount > closedB, 'B sockets close on delete');
    await waitFor(() => pair.b.upstreamSocketCount() === 1, 'B keeps only d1 after the delete + reset');
    assert.equal(pair.a.closedUpstreamCount, closedA, 'no A socket may close');
    assert.equal(pair.a.upstreamSocketCount(), 2);
    assert.equal(dbMod.getAccountAlias('d2-conn-b', connBId), '');
  });

  // Stage 6 (F6): device creation requires an explicit connection when
  // more than one is enabled — the old "default connection" behaviour is
  // gone, so the test chooses A explicitly and still asserts only A's
  // sockets reset.
  it('4.4 creating a device on connection A resets A only (route level)', async () => {
    const closedA = pair.a.closedUpstreamCount;
    const closedB = pair.b.closedUpstreamCount;
    const {status, json} = await api('/api/devices', 'POST', {
      device_id: 'd-new-a',
      display_name: 'New A',
      connection_id: connAId,
    });
    assert.equal(status, 201, JSON.stringify(json));
    await waitFor(() => pair.a.closedUpstreamCount > closedA, 'A sockets close on create');
    await waitFor(() => pair.a.upstreamSocketCount() === 3, 'A gains the new device socket');
    assert.equal(pair.b.closedUpstreamCount, closedB, 'no B socket may close');
    assert.equal(pair.b.upstreamSocketCount(), 1);
  });

  it('4.1/4.2 dropping B live leaves A untouched; the DB is written only on transition', async () => {
    const statusBefore = bridgeStatusFrames().length;
    const rowBefore = dbMod.getGowaConnection(connBId)!;
    assert.equal(rowBefore.status, 'connected');

    // Drop B entirely: upstream sockets + HTTP gateway.
    pair.b.closeUpstreamSockets();
    await pair.b.close();
    await bridge.reconcileConnection(connBId);

    await waitFor(
      () => {
        const latest = latestBridgeStatus().result as {upstream_connections: Array<Record<string, unknown>>};
        return latest.upstream_connections.some(
          (c) => c.connection_id === connBId && c.status === 'unreachable',
        );
      },
      'BRIDGE_STATUS re-broadcast with B unreachable',
    );
    const latest = latestBridgeStatus().result as {upstream_connections: Array<Record<string, unknown>>};
    const entryA = latest.upstream_connections.find((c) => c.connection_id === connAId)!;
    const entryB = latest.upstream_connections.find((c) => c.connection_id === connBId)!;
    assert.equal(entryA.status, 'connected', 'A must stay connected');
    assert.deepEqual([...(entryA.upstream_devices as string[])].sort(), ['d-new-a', 'd1', 'd2-conn-a']);
    assert.equal(entryB.status, 'unreachable');
    assert.deepEqual(entryB.upstream_devices, [], 'B must hold no sockets');
    assert.equal(pair.a.upstreamSocketCount(), 3, 'A sockets stay open');
    assert.equal(pair.b.upstreamSocketCount(), 0);

    // DB: exactly one transition write (connected → unreachable).
    const rowAfter = dbMod.getGowaConnection(connBId)!;
    assert.equal(rowAfter.status, 'unreachable');
    assert.ok(rowAfter.last_error.length > 0, 'last_error must record the failure');
    assert.ok(rowAfter.last_checked_at > rowBefore.last_checked_at, 'transition must be written');

    // A second reconcile on the stable unreachable state writes nothing
    // and broadcasts nothing.
    const checkedAt = rowAfter.last_checked_at;
    const statusCount = bridgeStatusFrames().length;
    await bridge.reconcileConnection(connBId);
    await sleep(300);
    assert.equal(dbMod.getGowaConnection(connBId)?.last_checked_at, checkedAt, 'no periodic DB write');
    assert.equal(bridgeStatusFrames().length, statusCount, 'no broadcast without a transition');
    assert.ok(statusCount > statusBefore, 'the transition itself did broadcast');
    assert.equal(dbMod.getGowaConnection(connAId)?.status, 'connected');
  });
});
