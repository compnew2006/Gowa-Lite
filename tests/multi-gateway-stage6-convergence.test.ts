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
 * Stage 6 convergence fixes — failing-first tests for the 8 live
 * cross-connection bleed paths the re-review found (plus the F3
 * lifecycle remainder). Written RED before the fixes; each test names
 * the item it pins.
 *
 * Setup mirrors tests/multi-gateway-stage6.test.ts: two mock gateways
 * A/B share device `d1`; the same chat jid exists on both. The bridge
 * stub's upstream list is mutable so the F7 empty-index case can be
 * simulated (upstream announces no device at all).
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set
 * at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-multi-gateway-conv-'));
const dbPath = path.join(tmpDir, 'conv.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const SHARED_JID = '201000000001@s.whatsapp.net';
const LIFECYCLE_JID = '201000000002@s.whatsapp.net';

function count(mock: MockGowaServer, pathName: string, method?: string): number {
  return mock.requests.filter(
    (r) => r.path === pathName && (method === undefined || r.method === method),
  ).length;
}

function countChatMessages(mock: MockGowaServer, jid: string): number {
  return mock.requests.filter(
    (r) => r.path === `/chat/${encodeURIComponent(jid)}/messages` && r.method === 'GET',
  ).length;
}

describe('multi-gateway-stage6-convergence', () => {
  let dbMod: typeof import('../server/db.ts');
  let pair: MockGowaPair;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let agentAToken: string;
  let agentBToken: string;
  let agentBothToken: string;
  let managerAToken: string;
  let managerBToken: string;
  let granterBToken: string;
  let grantTargetId: number;
  let connAId: string;
  let connBId: string;
  let upstreamConnections: Array<{
    connection_id: string;
    connection_name: string;
    status: string;
    upstream_devices: string[];
  }>;

  async function api(
    pathName: string,
    method = 'GET',
    body?: unknown,
    token?: string,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function defaultUpstream(): typeof upstreamConnections {
    return [
      {connection_id: connAId, connection_name: 'Gateway A', status: 'connected', upstream_devices: ['d1']},
      {connection_id: connBId, connection_name: 'Gateway B', status: 'connected', upstream_devices: ['d1']},
    ];
  }

  before(async () => {
    pair = await startMockGowaPair();

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const deviceRoutes = await import('../server/routes/devices.ts');
    const inboxRoutes = await import('../server/routes/unified-inbox.ts');
    const gatewayRoutes = await import('../server/routes/gateway-connections.ts');
    const businessHoursRoutes = await import('../server/routes/business-hours.ts');
    const authRoutes = await import('../server/routes/auth.ts');
    const miscRoutes = await import('../server/routes/misc.ts');
    const lifecycleRoutes = await import('../server/routes/chat-lifecycle.ts');

    const admin = dbMod.createUser({
      username: 'convadmin',
      display_name: 'Conv Admin',
      role: 'admin',
      password: 'password-123',
    });
    adminToken = dbMod.createSession(admin.id);

    // A first: it is the default (first enabled) connection.
    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on BOTH connections — the collision case.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    const agentA = dbMod.createUser({
      username: 'convagentA',
      display_name: 'Conv Agent A',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`],
    });
    agentAToken = dbMod.createSession(agentA.id);

    const agentB = dbMod.createUser({
      username: 'convagentB',
      display_name: 'Conv Agent B',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    agentBToken = dbMod.createSession(agentB.id);

    const agentBoth = dbMod.createUser({
      username: 'convagentBoth',
      display_name: 'Conv Agent Both',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`, `${connBId}::d1`],
    });
    agentBothToken = dbMod.createSession(agentBoth.id);

    // Manager holding (A,d1) only: has accounts:write (unlike agent),
    // so it can reach the device handlers and prove the per-connection
    // access check inside them.
    const managerRole = dbMod.getRoleBySlug('manager');
    assert.ok(managerRole, 'manager role must exist');
    const managerA = dbMod.createUser({
      username: 'convmanagerA',
      display_name: 'Conv Manager A',
      role_id: managerRole.id,
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`],
    });
    managerAToken = dbMod.createSession(managerA.id);

    // Manager holding (B,d1) only: has misc:status.read (unlike agent),
    // so it can reach the statuses route and prove the tagging there.
    const managerB = dbMod.createUser({
      username: 'convmanagerB',
      display_name: 'Conv Manager B',
      role_id: managerRole.id,
      password: 'password-123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    managerBToken = dbMod.createSession(managerB.id);

    // Non-admin granter: holds (B, d1) only, may create users and grant
    // device access. Its role carries every agent permission plus the
    // user/grant permissions, so the privilege-escalation check does not
    // mask the device-grant check under test.
    const granterRole = dbMod.createRole({
      name: 'Conv Granters',
      permissions: [
        'chats:read',
        'chats:write',
        'chats:create',
        'chats:revoke_own',
        'chats:assign',
        'chats:close',
        'notes:read',
        'notes:write',
        'schedules:read',
        'schedules:write',
        'schedules:manage',
        'accounts:read',
        'accounts:assign',
        'users:read',
        'users:write',
      ],
    });
    const granterB = dbMod.createUser({
      username: 'convgranterB',
      display_name: 'Conv Granter B',
      role_id: granterRole.id,
      password: 'password-123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    granterBToken = dbMod.createSession(granterB.id);

    grantTargetId = dbMod.createUser({
      username: 'convtarget',
      display_name: 'Conv Target',
      role: 'agent',
      password: 'password-123',
    }).id;

    upstreamConnections = defaultUpstream();
    const bridgeStub = {
      broadcast: () => {},
      sendToUser: () => {},
      getDeviceOwnJid: () => '',
      listUpstreamConnections: () => upstreamConnections,
      resetAndReconnect: () => {},
      resetConnection: (_id: string) => {},
    };
    const app = express();
    app.use(express.json());
    app.use(authRoutes.registerAuthRoutes(bridgeStub as never));
    app.use(gatewayRoutes.registerGatewayConnectionRoutes(bridgeStub as never));
    app.use(businessHoursRoutes.registerBusinessHoursRoutes());
    app.use(deviceRoutes.registerDeviceRoutes(bridgeStub as never));
    app.use(lifecycleRoutes.registerChatLifecycleRoutes(bridgeStub as never));
    app.use(inboxRoutes.registerUnifiedInboxRoutes(bridgeStub as never));
    app.use(miscRoutes.registerMiscRoutes());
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

  it('1: a note on (A,d1,chat) is invisible from B, and notes need a connection on an ambiguous device', async () => {
    const created = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes`,
      'POST',
      {content: 'note-on-A-only', connection_id: connAId},
      adminToken,
    );
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const noteId = Number((created.json.results as Record<string, unknown>).id);
    assert.ok(Number.isInteger(noteId) && noteId > 0, 'note id must be returned');

    const fromA = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes?connection_id=${connAId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(fromA.status, 200, JSON.stringify(fromA.json));
    const notesA = (fromA.json.results as Record<string, unknown>).notes as Array<Record<string, unknown>>;
    assert.ok(notesA.some((n) => n.id === noteId), 'A must list the note');

    const fromB = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes?connection_id=${connBId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(fromB.status, 200, JSON.stringify(fromB.json));
    const notesB = (fromB.json.results as Record<string, unknown>).notes as Array<Record<string, unknown>>;
    assert.ok(!notesB.some((n) => n.id === noteId), 'B must not see the A note');

    const agentAOnA = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes?connection_id=${connAId}`,
      'GET',
      undefined,
      agentAToken,
    );
    assert.equal(agentAOnA.status, 200, JSON.stringify(agentAOnA.json));

    const agentCross = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes?connection_id=${connBId}`,
      'GET',
      undefined,
      agentAToken,
    );
    assert.equal(agentCross.status, 403, JSON.stringify(agentCross.json));
    assert.equal(agentCross.json.code, 'DEVICE_FORBIDDEN');

    const ambiguous = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const ambiguousPost = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes`,
      'POST',
      {content: 'no-connection-note'},
      adminToken,
    );
    assert.equal(ambiguousPost.status, 400, JSON.stringify(ambiguousPost.json));
    assert.equal(ambiguousPost.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    // Cleanup: delete the note under A so later tests start clean.
    const deleted = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes/${noteId}?connection_id=${connAId}`,
      'DELETE',
      undefined,
      adminToken,
    );
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
  });

  it('1: note update/delete are scoped — a B note is 404 from A', async () => {
    const created = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes`,
      'POST',
      {content: 'note-on-B-only', connection_id: connBId},
      adminToken,
    );
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const noteId = Number((created.json.results as Record<string, unknown>).id);

    const patchWrong = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes/${noteId}`,
      'PATCH',
      {content: 'edited-from-A', connection_id: connAId},
      adminToken,
    );
    assert.equal(patchWrong.status, 404, JSON.stringify(patchWrong.json));

    const patchRight = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes/${noteId}`,
      'PATCH',
      {content: 'edited-from-B', connection_id: connBId},
      adminToken,
    );
    assert.equal(patchRight.status, 200, JSON.stringify(patchRight.json));

    const deleteWrong = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes/${noteId}?connection_id=${connAId}`,
      'DELETE',
      undefined,
      adminToken,
    );
    assert.equal(deleteWrong.status, 404, JSON.stringify(deleteWrong.json));

    const deleteRight = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes/${noteId}?connection_id=${connBId}`,
      'DELETE',
      undefined,
      adminToken,
    );
    assert.equal(deleteRight.status, 200, JSON.stringify(deleteRight.json));
  });

  it('1+3e: content access is per-connection — claimed on A, still pending (redacted) on B', async () => {
    // Agent (both) claims the chat under A, so A is open to them.
    const claim = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/claim`,
      'POST',
      {connection_id: connAId},
      agentBothToken,
    );
    assert.equal(claim.status, 200, JSON.stringify(claim.json));

    const fromA = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes?connection_id=${connAId}`,
      'GET',
      undefined,
      agentBothToken,
    );
    assert.equal(fromA.status, 200, JSON.stringify(fromA.json));
    assert.equal(
      (fromA.json.results as Record<string, unknown>).content_redacted,
      undefined,
      'A must not redact for the assignee',
    );

    const fromB = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/notes?connection_id=${connBId}`,
      'GET',
      undefined,
      agentBothToken,
    );
    assert.equal(fromB.status, 200, JSON.stringify(fromB.json));
    assert.equal((fromB.json.results as Record<string, unknown>).content_redacted, true);
    assert.equal((fromB.json.results as Record<string, unknown>).redaction_reason, 'pending');
  });

  it('7: GET messages needs a connection on an ambiguous device; A and B messages stay apart', async () => {
    const ambiguous = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/messages`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const fromA = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/messages?connection_id=${connAId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(fromA.status, 200, JSON.stringify(fromA.json));
    const dataA = (fromA.json.results as Record<string, unknown>).data as Array<Record<string, unknown>>;
    assert.ok(dataA.length > 0, 'A must return messages');
    assert.equal(dataA[0]?.id, 'm-conn-a-1');

    const fromB = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/messages?connection_id=${connBId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(fromB.status, 200, JSON.stringify(fromB.json));
    const dataB = (fromB.json.results as Record<string, unknown>).data as Array<Record<string, unknown>>;
    assert.ok(dataB.length > 0, 'B must return messages');
    assert.equal(dataB[0]?.id, 'm-conn-b-1');

    const agentCross = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/messages?connection_id=${connBId}`,
      'GET',
      undefined,
      agentAToken,
    );
    assert.equal(agentCross.status, 403, JSON.stringify(agentCross.json));
    assert.equal(agentCross.json.code, 'DEVICE_FORBIDDEN');
  });

  it('8: business hours are per-connection — different hours on (A,d1) vs (B,d1)', async () => {
    const putA = await api(
      '/api/accounts/d1/business-hours',
      'PUT',
      {
        enabled: true,
        utc_offset_min: 180,
        away_messages: ['A away'],
        min_delay_min: 2,
        max_delay_min: 5,
        windows: [{days: [1, 2, 3, 4, 5], start_time: '09:00', end_time: '17:00'}],
        connection_id: connAId,
      },
      adminToken,
    );
    assert.equal(putA.status, 200, JSON.stringify(putA.json));

    const getA = await api(
      `/api/accounts/d1/business-hours?connection_id=${connAId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(getA.status, 200, JSON.stringify(getA.json));
    const settingsA = getA.json.results as Record<string, unknown>;
    assert.equal(settingsA.enabled, true);
    assert.deepEqual(settingsA.away_messages, ['A away']);
    assert.equal(
      ((settingsA.windows as Array<Record<string, unknown>>)[0]?.start_time),
      '09:00',
    );

    const getB = await api(
      `/api/accounts/d1/business-hours?connection_id=${connBId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(getB.status, 200, JSON.stringify(getB.json));
    const settingsB = getB.json.results as Record<string, unknown>;
    assert.equal(settingsB.enabled, false, 'B must keep defaults until configured');
    assert.notDeepEqual(settingsB.away_messages, ['A away'], 'B must not inherit A away messages');

    const ambiguous = await api('/api/accounts/d1/business-hours', 'PUT', {
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['no-connection'],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: [],
    }, adminToken);
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const putB = await api(
      '/api/accounts/d1/business-hours',
      'PUT',
      {
        enabled: true,
        utc_offset_min: 180,
        away_messages: ['B away'],
        min_delay_min: 1,
        max_delay_min: 3,
        windows: [{days: [0, 6], start_time: '10:00', end_time: '14:00'}],
        connection_id: connBId,
      },
      adminToken,
    );
    assert.equal(putB.status, 200, JSON.stringify(putB.json));

    const getBAfter = await api(
      `/api/accounts/d1/business-hours?connection_id=${connBId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(getBAfter.status, 200, JSON.stringify(getBAfter.json));
    assert.deepEqual((getBAfter.json.results as Record<string, unknown>).away_messages, ['B away']);

    const getAAfter = await api(
      `/api/accounts/d1/business-hours?connection_id=${connAId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(getAAfter.status, 200, JSON.stringify(getAAfter.json));
    assert.deepEqual((getAAfter.json.results as Record<string, unknown>).away_messages, ['A away']);
  });

  it('3b: device routes resolve the connection — status/login/logout/code/reconnect/alias are per-connection', async () => {
    const ambiguous = await api('/api/devices/d1/status', 'GET', undefined, adminToken);
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const beforeA = count(pair.a, '/devices/d1/status', 'GET');
    const beforeB = count(pair.b, '/devices/d1/status', 'GET');
    const statusB = await api(
      `/api/devices/d1/status?connection_id=${connBId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(statusB.status, 200, JSON.stringify(statusB.json));
    assert.equal(count(pair.b, '/devices/d1/status', 'GET'), beforeB + 1, 'B must serve the status');
    assert.equal(count(pair.a, '/devices/d1/status', 'GET'), beforeA, 'A must not be touched');

    const agentCross = await api(
      `/api/devices/d1/status?connection_id=${connBId}`,
      'GET',
      undefined,
      agentAToken,
    );
    assert.equal(agentCross.status, 403, JSON.stringify(agentCross.json));
    assert.equal(agentCross.json.code, 'DEVICE_FORBIDDEN');

    const loginA = await api(
      `/api/devices/d1/login?connection_id=${connAId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(loginA.status, 200, JSON.stringify(loginA.json));
    const qrLink = String((loginA.json.results as Record<string, unknown>).qr_link ?? '');
    // Review fix 8: the connection is signed INSIDE the link as
    // `connectionId` (like the media links) — no unsigned
    // `connection_id=` appendage anymore.
    assert.ok(qrLink.includes(`connectionId=${connAId}`), 'qr_link must carry the signed connection');
    assert.equal(count(pair.a, '/devices/d1/login', 'GET'), 1, 'A must serve the login');

    const logoutB = await api(
      `/api/devices/d1/logout?connection_id=${connBId}`,
      'POST',
      {},
      adminToken,
    );
    assert.equal(logoutB.status, 200, JSON.stringify(logoutB.json));
    assert.equal(count(pair.b, '/devices/d1/logout', 'POST'), 1, 'B must serve the logout');
    assert.equal(count(pair.a, '/devices/d1/logout', 'POST'), 0, 'A must not be touched');

    const codeB = await api('/api/devices/d1/login/code', 'POST', {
      phone: '+966500000001',
      connection_id: connBId,
    }, adminToken);
    assert.equal(codeB.status, 200, JSON.stringify(codeB.json));
    assert.equal(count(pair.b, '/devices/d1/login/code', 'POST'), 1, 'B must serve the pair code');

    const reconnectA = await api(
      `/api/devices/d1/reconnect?connection_id=${connAId}`,
      'POST',
      {},
      adminToken,
    );
    assert.equal(reconnectA.status, 200, JSON.stringify(reconnectA.json));
    assert.equal(count(pair.a, '/devices/d1/reconnect', 'POST'), 1, 'A must serve the reconnect');

    const aliasAmbiguous = await api('/api/devices/d1/alias', 'PATCH', {alias: 'No conn'}, adminToken);
    assert.equal(aliasAmbiguous.status, 400, JSON.stringify(aliasAmbiguous.json));
    assert.equal(aliasAmbiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const aliasB = await api('/api/devices/d1/alias', 'PATCH', {
      alias: 'B name',
      connection_id: connBId,
    }, adminToken);
    assert.equal(aliasB.status, 200, JSON.stringify(aliasB.json));
    assert.equal(dbMod.getAccountAlias('d1', connBId), 'B name');
    assert.equal(dbMod.getAccountAlias('d1', connAId), 'Line A', 'A alias must be untouched');
  });

  it('3b: qr-image serves from the resolved connection and refuses cross-connection fetches', async () => {
    const loginB = await api(
      `/api/devices/d1/login?connection_id=${connBId}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(loginB.status, 200, JSON.stringify(loginB.json));
    const qrLinkB = String((loginB.json.results as Record<string, unknown>).qr_link ?? '');
    assert.ok(qrLinkB.length > 0, 'qr_link must be present');

    // The signed URL carries the connection; fetching it serves B bytes.
    const fetchedB = await fetch(`${base}${qrLinkB}`, {
      headers: {Authorization: `Bearer ${adminToken}`},
    });
    assert.equal(fetchedB.status, 200, 'B qr-image must serve');
    const bytesB = await fetchedB.text();
    assert.ok(bytesB.includes('asset-bytes-conn-b'), `B bytes expected, got: ${bytesB}`);

    // The same URL as the (A,d1)-only agent is a 403.
    const agentFetch = await fetch(`${base}${qrLinkB}`, {
      headers: {Authorization: `Bearer ${agentAToken}`},
    });
    assert.equal(agentFetch.status, 403, 'agent (A,d1) must not fetch the B qr-image');

    // Without a connection the dual-known device is ambiguous. The
    // signed `connectionId` param is stripped (review fix 8 renamed
    // it from the old unsigned `connection_id=` appendage).
    const noConnUrl = qrLinkB.replace(/&connectionId=[^&]*/, '').replace(/\?connectionId=[^&]*&?/, '?');
    const noConn = await fetch(`${base}${noConnUrl}`, {
      headers: {Authorization: `Bearer ${adminToken}`},
    });
    assert.equal(noConn.status, 400, 'qr-image without connection must be ambiguous');
  });

  it('3a: misc statuses tag devices with their connection — a (B,d1) manager sees no A statuses', async () => {
    // Task 2.7 (U13): the route lists devices from EVERY connection now
    // (the old default-connection-only listing hid the B device entirely,
    // so the old assertions — no d1 account at all, zero items — pinned
    // the bug, not the intent). The intent is isolation: the (B,d1)
    // manager sees HIS copy, tagged with B, and nothing from A. Bare
    // 'd1' is unique among HIS allowed devices, so it selects the B copy.
    const asManagerB = await api(
      '/api/misc/statuses?deviceIds=d1',
      'GET',
      undefined,
      managerBToken,
    );
    assert.equal(asManagerB.status, 200, JSON.stringify(asManagerB.json));
    const accountsB = (asManagerB.json.results as Record<string, unknown>).accounts as Array<
      Record<string, unknown>
    >;
    assert.ok(
      accountsB.some((a) => a.id === 'd1' && a.connection_id === connBId),
      'B-only manager must see his own B device, tagged with B',
    );
    assert.ok(
      !accountsB.some((a) => a.connection_id === connAId),
      'B-only manager must not see the A device',
    );
    const itemsB = (asManagerB.json.results as Record<string, unknown>).data as Array<
      Record<string, unknown>
    >;
    assert.ok(itemsB.length > 0, 'B-only manager must see his own B statuses');
    assert.ok(
      itemsB.every((item) => item.connection_id === connBId),
      'every B-manager status must come from gateway B',
    );

    // The admin asks for A's copy by its scoped key and gets A's
    // statuses, tagged with A.
    const asAdmin = await api(
      `/api/misc/statuses?deviceIds=${encodeURIComponent(`${connAId}::d1`)}`,
      'GET',
      undefined,
      adminToken,
    );
    assert.equal(asAdmin.status, 200, JSON.stringify(asAdmin.json));
    const accountsAdmin = (asAdmin.json.results as Record<string, unknown>).accounts as Array<
      Record<string, unknown>
    >;
    assert.ok(accountsAdmin.some((a) => a.id === 'd1'), 'admin must see the A device');
    const itemsAdmin = (asAdmin.json.results as Record<string, unknown>).data as Array<
      Record<string, unknown>
    >;
    assert.ok(itemsAdmin.length > 0, 'admin must see status items from the tagged connection');
    assert.ok(itemsAdmin.every((item) => item.device_id === 'd1'));
    assert.ok(
      itemsAdmin.every((item) => item.connection_id === connAId),
      'admin scoped-A statuses must all come from gateway A',
    );

    // A bare duplicated filter is ambiguous: it matches no copy (the
    // unique-bare rule shared with the groups directory), never the
    // wrong gateway's data and never a 400.
    const asAdminBare = await api('/api/misc/statuses?deviceIds=d1', 'GET', undefined, adminToken);
    assert.equal(asAdminBare.status, 200, JSON.stringify(asAdminBare.json));
    const itemsAdminBare = (asAdminBare.json.results as Record<string, unknown>).data as Array<
      Record<string, unknown>
    >;
    assert.equal(itemsAdminBare.length, 0, 'ambiguous bare d1 must match no copy');
  });

  it('3d: a bare device filter selects only the single allowed copy; ambiguous bare is 400', async () => {
    const agentAList = await api(
      '/api/unified/chats?deviceIds=d1',
      'GET',
      undefined,
      agentAToken,
    );
    assert.equal(agentAList.status, 200, JSON.stringify(agentAList.json));
    const dataA = (agentAList.json.results as Record<string, unknown>).data as Array<
      Record<string, unknown>
    >;
    assert.ok(dataA.length > 0, 'agent must see A chats');
    assert.ok(
      dataA.every((c) => c.connection_id === connAId),
      'no B chat may leak through a bare filter',
    );

    const agentBothList = await api(
      '/api/unified/chats?deviceIds=d1',
      'GET',
      undefined,
      agentBothToken,
    );
    assert.equal(agentBothList.status, 400, JSON.stringify(agentBothList.json));
    assert.equal(agentBothList.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const scoped = await api(
      `/api/unified/chats?deviceIds=${encodeURIComponent(`${connBId}::d1`)}`,
      'GET',
      undefined,
      agentBothToken,
    );
    assert.equal(scoped.status, 200, JSON.stringify(scoped.json));
    const dataScoped = (scoped.json.results as Record<string, unknown>).data as Array<
      Record<string, unknown>
    >;
    assert.ok(dataScoped.length > 0, 'scoped filter must return B chats');
    assert.ok(dataScoped.every((c) => c.connection_id === connBId));
  });

  it('3e: enrich catchup/presence never probe a connection the user does not hold', async () => {
    const enrich = await import('../server/services/unified-chats-enrich.ts');
    // Agent ids: admin=1, agentA=2, agentB=3, agentBoth=4 (creation order).
    const agent = dbMod.getUserById(2);
    assert.ok(agent, 'agentA must exist');
    assert.equal(agent.username, 'convagentA');
    const both = dbMod.getUserById(4);
    assert.ok(both, 'agentBoth must exist');
    assert.equal(both.username, 'convagentBoth');

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    // One fresh jid per user, so a probe for one never satisfies the
    // other's unknown-presence check (presence is set after a probe).
    const jidA = '201000000003@s.whatsapp.net';
    const jidBoth = '201000000004@s.whatsapp.net';
    const makeChat = (jid: string) => ({
      jid,
      name: 'Enrich Chat',
      last_message_time: nowIso,
      ephemeral_expiration: 0,
      created_at: '',
      updated_at: '',
      archived: false,
      device_id: 'd1',
      device_display_name: 'Line B',
      device_state: 'logged_in' as const,
      connection_id: connBId,
      connection_name: 'Gateway B',
    });
    const devices = [
      {
        device: {id: 'd1', state: 'logged_in' as const, created_at: ''},
        connectionId: connBId,
        connectionName: 'Gateway B',
      },
    ];
    const bridgeStub = {broadcast: () => {}, getDeviceOwnJid: () => ''};

    // Presence: agent (A,d1) must trigger no probe on B; agentBoth must.
    const beforePresenceA = countChatMessages(pair.b, jidA);
    await enrich.resolveMissingChatMessagePresence({
      pagedChats: [makeChat(jidA)],
      devices,
      user: agent,
    });
    assert.equal(
      countChatMessages(pair.b, jidA),
      beforePresenceA,
      'no B probe for the (A,d1)-only agent',
    );
    const beforePresenceBoth = countChatMessages(pair.b, jidBoth);
    await enrich.resolveMissingChatMessagePresence({
      pagedChats: [makeChat(jidBoth)],
      devices,
      user: both,
    });
    assert.equal(
      countChatMessages(pair.b, jidBoth),
      beforePresenceBoth + 1,
      'the (A+B,d1) agent may probe B',
    );

    // Catchup: seed a pending watermark under B for each jid, then run
    // the catchup once per user (a run consumes its pending row).
    const seedCatchup = (jid: string): void => {
      // The presence probe above already creates the sync row for its
      // jid — (re)mark it pending instead of inserting a duplicate.
      dbMod.db
        .prepare(
          `INSERT INTO chat_sync_state
             (connection_id, device_id, chat_jid, last_message_time, last_message_ms,
              needs_catchup, catchup_prev_ms, has_messages, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 0, NULL, ?)
           ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
             needs_catchup = 1, last_message_time = excluded.last_message_time,
             last_message_ms = excluded.last_message_ms, updated_at = excluded.updated_at`,
        )
        .run(connBId, 'd1', jid, nowIso, nowMs, nowMs);
    };
    seedCatchup(jidA);
    seedCatchup(jidBoth);
    const beforeCatchupA = countChatMessages(pair.b, jidA);
    await enrich.runInitialUnreadCatchup({
      pagedChats: [makeChat(jidA)],
      devices,
      user: agent,
      wsBridge: bridgeStub as never,
    });
    assert.equal(
      countChatMessages(pair.b, jidA),
      beforeCatchupA,
      'no B catchup fetch for the (A,d1)-only agent',
    );
    const beforeCatchupBoth = countChatMessages(pair.b, jidBoth);
    await enrich.runInitialUnreadCatchup({
      pagedChats: [makeChat(jidBoth)],
      devices,
      user: both,
      wsBridge: bridgeStub as never,
    });
    assert.ok(
      countChatMessages(pair.b, jidBoth) > beforeCatchupBoth,
      'the (A+B,d1) agent catchup may fetch from B',
    );
  });

  it('3c: a non-admin granter cannot grant what it does not hold — grants are pair-based', async () => {
    // Bare 'd1' from a (B,d1)-only granter: before the fix this succeeded
    // and stamped the grant to the FIRST connection (A) — an escalation.
    const bare = await api(
      '/api/users',
      'POST',
      {
        username: 'convbare',
        display_name: 'Conv Bare',
        password: 'password-123',
        role: 'agent',
        allowed_device_ids: ['d1'],
      },
      granterBToken,
    );
    assert.equal(bare.status, 400, JSON.stringify(bare.json));

    // An explicit pair the granter holds works.
    const held = await api(
      '/api/users',
      'POST',
      {
        username: 'convheld',
        display_name: 'Conv Held',
        password: 'password-123',
        role: 'agent',
        allowed_device_ids: [`${connBId}::d1`],
      },
      granterBToken,
    );
    assert.equal(held.status, 201, JSON.stringify(held.json));
    const heldId = Number((held.json.results as Record<string, unknown>).id);
    const heldPairs = dbMod.getUserById(heldId)?.allowed_device_pairs ?? [];
    assert.deepEqual(heldPairs, [`${connBId}::d1`]);

    // An explicit pair the granter does NOT hold is a 403.
    const unheld = await api(
      '/api/users',
      'POST',
      {
        username: 'convunheld',
        display_name: 'Conv Unheld',
        password: 'password-123',
        role: 'agent',
        allowed_device_ids: [`${connAId}::d1`],
      },
      granterBToken,
    );
    assert.equal(unheld.status, 403, JSON.stringify(unheld.json));
    assert.equal(unheld.json.code, 'DEVICE_FORBIDDEN');

    // Same rules on PATCH.
    const patchBare = await api(
      `/api/users/${grantTargetId}`,
      'PATCH',
      {allowed_device_ids: ['d1']},
      granterBToken,
    );
    assert.equal(patchBare.status, 400, JSON.stringify(patchBare.json));

    const patchHeld = await api(
      `/api/users/${grantTargetId}`,
      'PATCH',
      {allowed_device_ids: [`${connBId}::d1`]},
      granterBToken,
    );
    assert.equal(patchHeld.status, 200, JSON.stringify(patchHeld.json));
    assert.deepEqual(dbMod.getUserById(grantTargetId)?.allowed_device_pairs, [
      `${connBId}::d1`,
    ]);

    const patchUnheld = await api(
      `/api/users/${grantTargetId}`,
      'PATCH',
      {allowed_device_ids: [`${connAId}::d1`]},
      granterBToken,
    );
    assert.equal(patchUnheld.status, 403, JSON.stringify(patchUnheld.json));
    assert.deepEqual(dbMod.getUserById(grantTargetId)?.allowed_device_pairs, [
      `${connBId}::d1`,
    ]);
  });

  it('3e: schedules content access is per-connection — claimed on A, redacted on B', async () => {
    // Claim the chat under A first (self-contained: the 1+3e test also
    // claims it, but this test must not depend on running after it).
    // A re-claim by the same assignee is 409 ALREADY_CLAIMED — either
    // outcome means the A assignment exists.
    const claim = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/claim`,
      'POST',
      {connection_id: connAId},
      agentBothToken,
    );
    assert.ok(
      claim.status === 200 || claim.status === 409,
      JSON.stringify(claim.json),
    );

    const fromB = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/schedules?connection_id=${connBId}`,
      'GET',
      undefined,
      agentBothToken,
    );
    assert.equal(fromB.status, 200, JSON.stringify(fromB.json));
    assert.equal((fromB.json.results as Record<string, unknown>).content_redacted, true);
    assert.equal((fromB.json.results as Record<string, unknown>).redaction_reason, 'pending');

    const fromA = await api(
      `/api/unified/chats/d1/${encodeURIComponent(SHARED_JID)}/schedules?connection_id=${connAId}`,
      'GET',
      undefined,
      agentBothToken,
    );
    assert.notEqual(fromA.status, 400, JSON.stringify(fromA.json));
    assert.notEqual(fromA.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');
    assert.notEqual(
      (fromA.json.results as Record<string, unknown> | undefined)?.content_redacted,
      true,
      'A must not redact for the assignee',
    );
  });

  it('F3: lifecycle writes are strict — ambiguous without a connection is 400; unbound writes land under the transitional scope', async () => {
    const ambiguous = await api(
      `/api/unified/chats/d1/${encodeURIComponent(LIFECYCLE_JID)}/claim`,
      'POST',
      {},
      adminToken,
    );
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');

    const claimB = await api(
      `/api/unified/chats/d1/${encodeURIComponent(LIFECYCLE_JID)}/claim`,
      'POST',
      {connection_id: connBId},
      adminToken,
    );
    assert.equal(claimB.status, 200, JSON.stringify(claimB.json));
    const rowB = dbMod.db
      .prepare(
        'SELECT status FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
      )
      .get(connBId, 'd1', LIFECYCLE_JID) as {status: string} | undefined;
    assert.equal(rowB?.status, 'open', 'claim must land under B');
    const rowA = dbMod.db
      .prepare(
        'SELECT status FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
      )
      .get(connAId, 'd1', LIFECYCLE_JID) as {status: string} | undefined;
    assert.equal(rowA, undefined, 'no assignment row may land under A');

    // Task 3.2 (D5): an unbound device is known nowhere, so there is no
    // scope to write under — the claim fails closed with 404 instead of
    // landing under the transitional scope. The old '' landing was only
    // possible before the connection FK; the FK refuses new '' rows, so
    // the resolver now throws DEVICE_CONNECTION_UNKNOWN (two enabled
    // connections here, so the first-use exception does not apply).
    const ghostClaim = await api(
      `/api/unified/chats/ghost-unknown/${encodeURIComponent(LIFECYCLE_JID)}/claim`,
      'POST',
      {},
      adminToken,
    );
    assert.equal(ghostClaim.status, 404, JSON.stringify(ghostClaim.json));
    assert.equal(ghostClaim.json.code, 'DEVICE_CONNECTION_UNKNOWN');
    const ghostEmpty = dbMod.db
      .prepare(
        'SELECT status FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
      )
      .get('', 'ghost-unknown', LIFECYCLE_JID) as {status: string} | undefined;
    assert.equal(ghostEmpty, undefined, 'no assignment row may land under the transitional scope');
    const ghostA = dbMod.db
      .prepare(
        'SELECT status FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
      )
      .get(connAId, 'ghost-unknown', LIFECYCLE_JID) as {status: string} | undefined;
    assert.equal(ghostA, undefined, 'unbound claim must not land under the default connection');
  });

  it('5: a block on A does not block the same chat on B', async () => {
    dbMod.setChatBlockedState('d1', SHARED_JID, true, Date.now(), connAId);
    try {
      assert.equal(dbMod.isChatBlocked('d1', SHARED_JID, connAId), true);
      assert.equal(
        dbMod.isChatBlocked('d1', SHARED_JID, connBId),
        false,
        'B must not be blocked by an A block',
      );
      assert.equal(
        dbMod.isChatBlocked('d1', SHARED_JID, ''),
        false,
        'the transitional scope must not inherit the A block',
      );
    } finally {
      dbMod.setChatBlockedState('d1', SHARED_JID, false, Date.now(), connAId);
    }
    assert.equal(dbMod.isChatBlocked('d1', SHARED_JID, connAId), false);
  });

  it('6: with two enabled connections and an empty live index, send fails closed without touching any gateway', async () => {
    const binding = await import('../server/services/gateway-binding.ts');
    const emptyIndex = binding.buildLiveDeviceIndex([]);
    assert.throws(
      () => binding.resolveSendConnectionId('ghost-6-unknown', undefined, emptyIndex),
      (err: unknown) => {
        const coded = err as {code?: unknown; status?: unknown};
        assert.equal(coded.code, 'DEVICE_CONNECTION_UNKNOWN');
        assert.equal(coded.status, 404);
        return true;
      },
    );

    // Same through HTTP: the relay announces no device at all.
    upstreamConnections = [];
    try {
      const beforeA = pair.a.requests.length;
      const beforeB = pair.b.requests.length;
      const send = await api(
        `/api/unified/chats/ghost-6-unknown/${encodeURIComponent(SHARED_JID)}/send`,
        'POST',
        {message: 'hello?'},
        adminToken,
      );
      assert.equal(send.status, 404, JSON.stringify(send.json));
      assert.equal(send.json.code, 'DEVICE_CONNECTION_UNKNOWN');
      assert.equal(pair.a.requests.length, beforeA, 'no request may go to A');
      assert.equal(pair.b.requests.length, beforeB, 'no request may go to B');
    } finally {
      upstreamConnections = defaultUpstream();
    }

    // With exactly one enabled connection the legacy default still applies.
    dbMod.setGowaConnectionEnabled(connBId, false);
    try {
      assert.equal(
        binding.resolveSendConnectionId('ghost-6-unknown', undefined, emptyIndex),
        connAId,
        'one enabled connection keeps the default',
      );
    } finally {
      dbMod.setGowaConnectionEnabled(connBId, true);
    }
  });

  it('2: device delete without a connection is 400 when the device is known on two connections; with a connection it deletes only that copy', async () => {
    const beforeA = count(pair.a, '/devices/d1', 'DELETE');
    const beforeB = count(pair.b, '/devices/d1', 'DELETE');
    const ambiguous = await api('/api/devices/d1', 'DELETE', undefined, adminToken);
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.json));
    assert.equal(ambiguous.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');
    assert.equal(count(pair.a, '/devices/d1', 'DELETE'), beforeA, 'nothing may be deleted');
    assert.equal(count(pair.b, '/devices/d1', 'DELETE'), beforeB, 'nothing may be deleted');

    // A manager holding (A,d1) only may not delete the B copy.
    const managerCross = await api(
      '/api/devices/d1?connection_id=' + connBId,
      'DELETE',
      undefined,
      managerAToken,
    );
    assert.equal(managerCross.status, 403, JSON.stringify(managerCross.json));
    assert.equal(managerCross.json.code, 'DEVICE_FORBIDDEN');

    const devicesBefore = await api('/api/devices', 'GET', undefined, adminToken);
    assert.equal(devicesBefore.status, 200, JSON.stringify(devicesBefore.json));
    const beforeList = devicesBefore.json.results as Array<Record<string, unknown>>;
    assert.ok(beforeList.some((d) => d.id === 'd1' && d.connection_id === connAId));
    assert.ok(beforeList.some((d) => d.id === 'd1' && d.connection_id === connBId));

    const deleted = await api(
      '/api/devices/d1?connection_id=' + connBId,
      'DELETE',
      undefined,
      adminToken,
    );
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
    assert.equal(count(pair.b, '/devices/d1', 'DELETE'), beforeB + 1, 'B must receive the delete');
    assert.equal(count(pair.a, '/devices/d1', 'DELETE'), beforeA, 'A must not be touched');

    const devicesAfter = await api('/api/devices', 'GET', undefined, adminToken);
    assert.equal(devicesAfter.status, 200, JSON.stringify(devicesAfter.json));
    const afterList = devicesAfter.json.results as Array<Record<string, unknown>>;
    assert.ok(afterList.some((d) => d.id === 'd1' && d.connection_id === connAId));
    assert.ok(!afterList.some((d) => d.id === 'd1' && d.connection_id === connBId));
  });
});
