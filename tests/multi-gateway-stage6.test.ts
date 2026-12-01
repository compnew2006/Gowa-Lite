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
 * Stage 6 (multi-gateway) — failing-first tests for the convergence-review
 * findings F1–F9 (tasks 6.1–6.6). Written RED before the fixes; each test
 * names the finding it pins.
 *
 * Setup mirrors tests/multi-gateway-inbox.test.ts: two mock gateways A/B
 * share device `d1`; the same chat jid exists on both.
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set
 * at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-multi-gateway-stage6-'));
const dbPath = path.join(tmpDir, 'stage6.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const SHARED_JID = '201000000001@s.whatsapp.net';
const MARKER = ['stage6', 'secret', '9f31'].join('-');

function count(mock: MockGowaServer, pathName: string, method?: string): number {
  return mock.requests.filter(
    (r) => r.path === pathName && (method === undefined || r.method === method),
  ).length;
}

describe('multi-gateway-stage6', () => {
  let dbMod: typeof import('../server/db.ts');
  let pair: MockGowaPair;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let agentToken: string;
  let agentId: number;
  let connAId: string;
  let connBId: string;
  let resetConnectionCalls: string[] = [];
  let globalResetCalls = 0;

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

  before(async () => {
    pair = await startMockGowaPair();

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const deviceRoutes = await import('../server/routes/devices.ts');
    const inboxRoutes = await import('../server/routes/unified-inbox.ts');
    const gatewayRoutes = await import('../server/routes/gateway-connections.ts');

    const admin = dbMod.createUser({
      username: 'stage6admin',
      display_name: 'Stage6 Admin',
      role: 'admin',
      password: 'Password123',
    });
    adminToken = dbMod.createSession(admin.id);

    // A first: it is the default (first enabled) connection.
    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on BOTH connections — the collision case.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    // Agent restricted to (A, d1) ONLY — the F2 cross-access case.
    const agent = dbMod.createUser({
      username: 'stage6agent',
      display_name: 'Stage6 Agent',
      role: 'agent',
      password: 'Password123',
      allowed_device_ids: [`${connAId}::d1`],
    });
    agentId = agent.id;
    agentToken = dbMod.createSession(agent.id);

    const app = express();
    app.use(express.json());
    const bridgeStub = {
      broadcast: () => {},
      getDeviceOwnJid: () => '',
      listUpstreamConnections: () => [
        {connection_id: connAId, connection_name: 'Gateway A', status: 'connected', upstream_devices: ['d1']},
        {connection_id: connBId, connection_name: 'Gateway B', status: 'connected', upstream_devices: ['d1']},
      ],
      resetAndReconnect: () => {
        globalResetCalls += 1;
      },
      resetConnection: (id: string) => {
        resetConnectionCalls.push(id);
      },
    };
    app.use(deviceRoutes.registerDeviceRoutes(bridgeStub as never));
    app.use(inboxRoutes.registerUnifiedInboxRoutes(bridgeStub as never));
    app.use(gatewayRoutes.registerGatewayConnectionRoutes(bridgeStub as never));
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

  it('F1: live inbound message on B is cached under B only; A untouched', async () => {
    const sync = await import('../server/services/chat-sync.ts');
    const msgB = {
      id: 'm-b-1',
      chat_jid: SHARED_JID,
      sender_jid: '201000000099@s.whatsapp.net',
      content: 'from-B',
      timestamp: '2026-11-30T00:00:00Z',
      is_from_me: false,
      media_type: '',
      filename: '',
      url: '',
      file_length: 0,
    };
    sync.handleUpstreamGowaEvent('d1', {
      code: 'MESSAGE_RECEIVED',
      message: '',
      result: msgB,
      device_id: 'd1',
      connection_id: connBId,
    });
    const cachedB = dbMod.getCachedMessage('d1', SHARED_JID, 'm-b-1', connBId);
    assert.ok(cachedB, 'message must be cached under B');
    assert.equal(cachedB.content, 'from-B');
    assert.equal(
      dbMod.getCachedMessage('d1', SHARED_JID, 'm-b-1', connAId),
      null,
      'A cache must not contain the B message',
    );

    // A second message on A lands under A and leaves B intact.
    sync.handleUpstreamGowaEvent('d1', {
      code: 'MESSAGE_RECEIVED',
      message: '',
      result: {...msgB, id: 'm-a-1', content: 'from-A'},
      device_id: 'd1',
      connection_id: connAId,
    });
    assert.equal(dbMod.getCachedMessage('d1', SHARED_JID, 'm-a-1', connAId)?.content, 'from-A');
    assert.equal(dbMod.getCachedMessage('d1', SHARED_JID, 'm-b-1', connBId)?.content, 'from-B');
    assert.equal(dbMod.getCachedMessage('d1', SHARED_JID, 'm-a-1', connBId), null);
  });

  it('F1: live revoke on B revokes under B only', async () => {
    const sync = await import('../server/services/chat-sync.ts');
    sync.handleUpstreamGowaEvent('d1', {
      code: 'MESSAGE_REVOKED',
      message: '',
      result: {
        revoked_message_id: 'm-b-1',
        chat_jid: SHARED_JID,
        sender_jid: '201000000099@s.whatsapp.net',
        timestamp: '2026-11-30T00:01:00Z',
      },
      device_id: 'd1',
      connection_id: connBId,
    });
    assert.equal(dbMod.getCachedMessage('d1', SHARED_JID, 'm-b-1', connBId)?.is_revoked, true);
    assert.notEqual(dbMod.getCachedMessage('d1', SHARED_JID, 'm-a-1', connAId)?.is_revoked, true);
  });

  it('F1: reaction recorded under B only', async () => {
    const reactions = await import('../server/services/message-reactions.ts');
    const event = reactions.recordMessageReaction(
      'd1',
      SHARED_JID,
      'm-b-1',
      {emoji: '👍', sender_jid: '201000000099@s.whatsapp.net', is_from_me: false, timestamp: '2026-11-30T00:02:00Z'},
      connBId,
    );
    assert.ok(event, 'reaction event must be produced');
    // recordMessageReaction writes message_reaction_changes (the cached
    // message's reactions_json is materialised on fetch); assert the
    // change row is scoped to B, with no row under A.
    const reactionRows = (
      dbMod.db
        .prepare(
          'SELECT connection_id, COUNT(*) AS n FROM message_reaction_changes WHERE device_id = ? AND chat_jid = ? AND message_id = ? GROUP BY connection_id',
        )
        .all('d1', SHARED_JID, 'm-b-1') as Array<{connection_id: string; n: number}>
    );
    assert.deepEqual(
      reactionRows.map((r) => [r.connection_id, r.n]),
      [[connBId, 1]],
    );
  });

  it('F2: agent (A,d1) sees only A on REST — /api/devices + /api/unified/chats', async () => {
    const {status, json} = await api('/api/devices', 'GET', undefined, agentToken);
    assert.equal(status, 200, JSON.stringify(json));
    const devices = json.results as Array<Record<string, unknown>>;
    assert.ok(devices.some((d) => d.id === 'd1' && d.connection_id === connAId), 'A d1 must be visible');
    assert.ok(!devices.some((d) => d.id === 'd1' && d.connection_id === connBId), 'B d1 must be hidden');

    const inbox = await api('/api/unified/chats', 'GET', undefined, agentToken);
    assert.equal(inbox.status, 200, JSON.stringify(inbox.json));
    const data = (inbox.json.results as Record<string, unknown>).data as Array<Record<string, unknown>>;
    assert.ok(data.length > 0, 'agent must see A chats');
    assert.ok(data.every((c) => c.connection_id === connAId), 'no B chat may leak into the agent inbox');

    const cross = await api(
      `/api/unified/chats?deviceIds=${encodeURIComponent(`${connBId}::d1`)}`,
      'GET',
      undefined,
      agentToken,
    );
    assert.equal(cross.status, 403, JSON.stringify(cross.json));
    assert.equal(cross.json.code, 'DEVICE_FORBIDDEN');
  });

  it('F2: WS events for (B,d1) are not delivered to the (A,d1) agent; unscoped ambiguous events are dropped', async () => {
    const routing = await import('../server/ws-bridge/event-routing.ts');
    const agent = dbMod.getUserById(agentId);
    assert.ok(agent, 'agent must exist');
    const messageResult = {
      id: 'm-ws-1',
      chat_jid: SHARED_JID,
      sender_jid: '201000000099@s.whatsapp.net',
      content: 'hello',
      timestamp: '2026-11-30T00:00:00Z',
      is_from_me: false,
    };
    assert.equal(
      routing.shouldDeliverWsEventToUser(agent, {
        code: 'MESSAGE_RECEIVED',
        device_id: 'd1',
        connection_id: connBId,
        result: messageResult,
      }).allowed,
      false,
      'B event must not be delivered to the A-only agent',
    );
    assert.equal(
      routing.shouldDeliverWsEventToUser(agent, {
        code: 'MESSAGE_RECEIVED',
        device_id: 'd1',
        connection_id: connAId,
        result: messageResult,
      }).allowed,
      true,
      'A event must be delivered',
    );
    assert.equal(
      routing.shouldDeliverWsEventToUser(agent, {
        code: 'MESSAGE_RECEIVED',
        device_id: 'd1',
        result: messageResult,
      }).allowed,
      false,
      'unscoped event for a device on two connections must be dropped, not delivered on a bare check',
    );
  });

  it('F2: filterAllowedDevices keeps only the allowed (connection, device) pair', async () => {
    const rbac = await import('../server/rbac.ts');
    const agent = dbMod.getUserById(agentId);
    assert.ok(agent);
    const kept = rbac.filterAllowedDevices(agent, [
      {id: 'd1', connection_id: connAId},
      {id: 'd1', connection_id: connBId},
    ]);
    assert.deepEqual(kept.map((d) => d.connection_id), [connAId]);
    assert.equal(rbac.hasDeviceAccess(agent, 'd1', connBId), false);
    assert.equal(rbac.hasDeviceAccess(agent, 'd1', connAId), true);
  });

  it('F3: chat-state write without connection on an ambiguous device is 400; with B it writes under B only', async () => {
    const ambiguous = await api(`/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/block`, 'POST', {
      blocked: true,
    });
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const scoped = await api(`/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/block`, 'POST', {
      blocked: true,
      connection_id: connBId,
    });
    assert.equal(scoped.status, 200, JSON.stringify(scoped.json));
    assert.equal(dbMod.isChatBlocked('d1', SHARED_JID, connBId), true);
    assert.equal(dbMod.isChatBlocked('d1', SHARED_JID, connAId), false);
    // Unblock again under B so later tests are unaffected.
    const unblock = await api(`/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/block`, 'POST', {
      blocked: false,
      connection_id: connBId,
    });
    assert.equal(unblock.status, 200, JSON.stringify(unblock.json));
  });

  it('F4: registry edits reset only that connection; name-only PATCH resets nothing', async () => {
    resetConnectionCalls = [];
    globalResetCalls = 0;
    const nameOnly = await api(`/api/settings/gateways/${connAId}`, 'PATCH', {name: 'Gateway A Renamed'});
    assert.equal(nameOnly.status, 200, JSON.stringify(nameOnly.json));
    assert.deepEqual(resetConnectionCalls, [], 'name-only PATCH must not reset any socket');
    assert.equal(globalResetCalls, 0, 'name-only PATCH must not trigger a global reset');

    const urlPatch = await api(`/api/settings/gateways/${connAId}`, 'PATCH', {url: pair.a.baseUrl});
    assert.equal(urlPatch.status, 200, JSON.stringify(urlPatch.json));
    assert.deepEqual(resetConnectionCalls, [connAId], 'credential PATCH resets only that connection');
    assert.equal(globalResetCalls, 0);

    const disabled = await api(`/api/settings/gateways/${connBId}/disable`, 'POST', {});
    assert.equal(disabled.status, 200, JSON.stringify(disabled.json));
    assert.deepEqual(resetConnectionCalls, [connAId, connBId]);
    const enabled = await api(`/api/settings/gateways/${connBId}/enable`, 'POST', {});
    assert.equal(enabled.status, 200, JSON.stringify(enabled.json));
    assert.deepEqual(resetConnectionCalls, [connAId, connBId, connBId]);
    assert.equal(globalResetCalls, 0, 'enable/disable must not trigger a global reset');
  });

  it('F9: connection created disabled is stored status disabled, not connected', async () => {
    resetConnectionCalls = [];
    const {status, json} = await api('/api/settings/gateways', 'POST', {
      name: 'Gateway Disabled',
      url: pair.b.baseUrl,
      enabled: false,
    });
    assert.equal(status, 201, JSON.stringify(json));
    const results = json.results as Record<string, unknown>;
    assert.equal(results.status, 'disabled');
    assert.deepEqual(resetConnectionCalls, [], 'a disabled connection has no sockets to reset');
    // Cleanup: remove it so later tests see exactly the A/B pair.
    const del = await api(`/api/settings/gateways/${String(results.id)}`, 'DELETE');
    assert.equal(del.status, 200, JSON.stringify(del.json));
  });

  it('F6: POST /api/devices requires connection_id with two enabled connections and creates on that one only', async () => {
    const beforeA = count(pair.a, '/devices', 'POST');
    const beforeB = count(pair.b, '/devices', 'POST');
    const missing = await api('/api/devices', 'POST', {display_name: 'No connection'});
    assert.equal(missing.status, 400, JSON.stringify(missing.json));

    const created = await api('/api/devices', 'POST', {
      display_name: 'On B only',
      connection_id: connBId,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const results = created.json.results as Record<string, unknown>;
    assert.equal(results.connection_id, connBId);
    assert.equal(results.connection_name, 'Gateway B');
    assert.equal(count(pair.b, '/devices', 'POST'), beforeB + 1, 'B must receive the create');
    assert.equal(count(pair.a, '/devices', 'POST'), beforeA, 'A must not receive the create');
  });

  it('F7: send and device delete to an unknown device fail closed without touching any gateway', async () => {
    const beforeA = pair.a.requests.length;
    const beforeB = pair.b.requests.length;
    const send = await api(
      `/api/unified/chats/ghost-unknown/${encodeURIComponent(SHARED_JID)}/send`,
      'POST',
      {message: 'hello?'},
    );
    assert.equal(send.status, 404, JSON.stringify(send.json));
    assert.equal(send.json.code, 'DEVICE_CONNECTION_UNKNOWN');
    assert.equal(pair.a.requests.length, beforeA, 'no request may go to A for an unknown device');
    assert.equal(pair.b.requests.length, beforeB, 'no request may go to B for an unknown device');

    const del = await api('/api/devices/ghost-unknown', 'DELETE');
    assert.equal(del.status, 404, JSON.stringify(del.json));
    assert.equal(del.json.code, 'DEVICE_CONNECTION_UNKNOWN');
    assert.equal(pair.a.requests.length, beforeA);
    assert.equal(pair.b.requests.length, beforeB);
  });

  it('F8: registry mutations are audit-logged with user_id, connection_id and operation, without secrets', async () => {
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(' '));
    };
    try {
      const created = await api('/api/settings/gateways', 'POST', {
        name: 'Gateway Audit',
        url: pair.a.baseUrl,
        password: MARKER,
      });
      assert.equal(created.status, 201, JSON.stringify(created.json));
      const id = String((created.json.results as Record<string, unknown>).id);
      const audit = lines.filter((l) => l.includes('[gateway-audit]'));
      assert.ok(audit.length >= 1, `expected an audit line, got: ${lines.join('\n')}`);
      const line = audit[audit.length - 1];
      assert.ok(line.includes('operation=create'), line);
      assert.ok(line.includes(`connection_id=${id}`), line);
      assert.ok(/user_id=\d+/.test(line), line);
      assert.ok(!line.includes(MARKER), 'audit line must never contain a secret');
      assert.ok(!JSON.stringify(created.json).includes(MARKER), 'response must not leak the password');
      const del = await api(`/api/settings/gateways/${id}`, 'DELETE');
      assert.equal(del.status, 200, JSON.stringify(del.json));
      assert.ok(
        lines.some((l) => l.includes('[gateway-audit]') && l.includes('operation=delete')),
        'delete must be audit-logged too',
      );
    } finally {
      console.log = origLog;
    }
  });
});
