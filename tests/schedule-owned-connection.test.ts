import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Review fixes 2/3/4 (Phase 1 security review, NO-GO items) — schedule
 * creation and management must resolve the OWNED connection FIRST and
 * pass it through every gateway call, never create on a routing-guessed
 * gateway and stamp ownership afterwards.
 *
 * Fixture: device `dA` is known on Gateway A ONLY (alias). `bareAgent`
 * holds the legacy bare ('', dA) grant — it passes the bare
 * `assertDeviceAccess` check while holding NO pair on A — and `agentA`
 * holds (A, dA). Device `d1` is known on BOTH gateways (collision case
 * for the manage/reschedule paths).
 *
 * Note on the reviewer's literal "(B,dA) grant" case: holding (B,dA)
 * writes a `user_device_access` row, which itself makes the device
 * known on B (`listKnownDeviceIds`), so that state cannot exist. The
 * reachable equivalent — the grant shape that passes the bare device
 * check while holding no pair on A — is the legacy bare grant, and it
 * is what the first tests below use. The explicit-mismatch case
 * (`?connection_id=B` on an A-only device) is tested literally.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-sched-owned-'));
const dbPath = path.join(tmpDir, 'sched-owned.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE_A_ONLY = 'dA';
const DEVICE_BOTH = 'd1';
const GROUP_JID = '120363000000000001@g.us';
const PRIVATE_JID = '201000000001@s.whatsapp.net';

function futureIso(): string {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

describe('schedule-owned-connection (review fixes 2/3/4)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let pair: MockGowaPair;
  let connAId: string;
  let connBId: string;
  let adminToken: string;
  let adminId: number;
  let bareAgentToken: string;
  let agentAToken: string;

  async function api(
    pathName: string,
    token: string,
    method = 'GET',
    body?: Record<string, unknown>,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function sendMessageCalls(which: 'a' | 'b'): number {
    const mock = which === 'a' ? pair.a : pair.b;
    return mock.requests.filter((r) => r.method === 'POST' && r.path === '/send/message').length;
  }

  function scheduleActionCalls(
    which: 'a' | 'b',
    method: string,
    pathSuffix: string,
  ): number {
    const mock = which === 'a' ? pair.a : pair.b;
    return mock.requests.filter(
      (r) => r.method === method && r.path.endsWith(pathSuffix),
    ).length;
  }

  function gatewayCalls(which: 'a' | 'b'): number {
    // Every request the mock saw, any path — the media create goes to
    // /send/image, not /send/message, so the text counter above cannot
    // see it.
    const mock = which === 'a' ? pair.a : pair.b;
    return mock.requests.length;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const authRoutes = await import('../server/routes/auth.ts');
    const scheduleRoutes = await import('../server/routes/schedules.ts');
    const inboxScheduleRoutes = await import('../server/routes/inbox-schedules.ts');

    // bareAgent FIRST, before any connection exists, so the bare 'dA'
    // grant stays the legacy ('', dA) pair instead of being stamped
    // with the first connection. Review fix (phase 3, item 3):
    // createUser with bare devices and no enabled connection now fails
    // with a clear 400 — so the legacy row is seeded directly. The
    // intent here is the ROW (a pre-migration bare grant), not the
    // createUser path.
    const admin = dbMod.createUser({
      username: 'schedadmin',
      display_name: 'Sched Admin',
      role: 'admin',
      password: 'password-123',
    });
    adminId = admin.id;
    adminToken = dbMod.createSession(admin.id);

    const bareAgent = dbMod.createUser({
      username: 'schedbareagent',
      display_name: 'Sched Bare Agent',
      role: 'agent',
        password: 'password-123',
    });
    dbMod.db.exec('PRAGMA foreign_keys = OFF');
    try {
      dbMod.db
        .prepare('INSERT INTO user_device_access (user_id, connection_id, device_id) VALUES (?, ?, ?)')
        .run(bareAgent.id, '', DEVICE_A_ONLY);
    } finally {
      dbMod.db.exec('PRAGMA foreign_keys = ON');
    }
    bareAgentToken = dbMod.createSession(bareAgent.id);

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // dA is known on A ONLY; d1 is known on BOTH.
    dbMod.setAccountAlias(DEVICE_A_ONLY, 'Line A', connAId);
    dbMod.setAccountAlias(DEVICE_BOTH, 'Line A', connAId);
    dbMod.setAccountAlias(DEVICE_BOTH, 'Line B', connBId);

    const agentA = dbMod.createUser({
      username: 'schedagenta',
      display_name: 'Sched Agent A',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connAId}::${DEVICE_A_ONLY}`],
    });
    agentAToken = dbMod.createSession(agentA.id);

    const bridgeStub = {
      broadcast: () => {},
      sendToUser: () => {},
      getDeviceOwnJid: () => '',
      disconnectSession: (_token: string) => {},
      resetConnection: (_id: string) => {},
      listUpstreamConnections: () => [],
    };
    const app = express();
    app.use(express.json());
    app.use(authRoutes.registerAuthRoutes(bridgeStub as never));
    app.use(scheduleRoutes.registerScheduleRoutes(bridgeStub as never));
    const inboxRouter = express.Router();
    inboxScheduleRoutes.registerInboxScheduleRoutes(inboxRouter, bridgeStub as never);
    app.use(inboxRouter);
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      httpServer?.close(() => resolve());
    });
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('fix-2: bare-grant agent cannot create a schedule on an A-only device — 404, zero gateway sends', async () => {
    const aBefore = sendMessageCalls('a');
    const bBefore = sendMessageCalls('b');
    const res = await api(`/api/devices/${DEVICE_A_ONLY}/schedules`, bareAgentToken, 'POST', {
      phone: '201000000001',
      message: 'orphan?',
      scheduled_at: futureIso(),
    });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'DEVICE_CONNECTION_UNKNOWN');
    assert.equal(sendMessageCalls('a'), aBefore, 'no orphan schedule may be created on gateway A');
    assert.equal(sendMessageCalls('b'), bBefore, 'no send may reach gateway B either');
  });

  it('fix-2: explicit mismatched connection_id — 404, zero gateway sends', async () => {
    const aBefore = sendMessageCalls('a');
    const bBefore = sendMessageCalls('b');
    const res = await api(
      `/api/devices/${DEVICE_A_ONLY}/schedules?connection_id=${connBId}`,
      agentAToken,
      'POST',
      {
        phone: '201000000001',
        message: 'orphan?',
        scheduled_at: futureIso(),
      },
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(sendMessageCalls('a'), aBefore, 'explicit B must not create on gateway A');
    assert.equal(sendMessageCalls('b'), bBefore, 'explicit B must not create on gateway B either');
  });

  it('fix-2: happy path creates and stamps ownership under the same owned connection', async () => {
    const aBefore = sendMessageCalls('a');
    const bBefore = sendMessageCalls('b');
    const res = await api(`/api/devices/${DEVICE_A_ONLY}/schedules`, agentAToken, 'POST', {
      phone: '201000000001',
      message: 'hello owned',
      scheduled_at: futureIso(),
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(sendMessageCalls('a'), aBefore + 1, 'the create must go to gateway A');
    assert.equal(sendMessageCalls('b'), bBefore, 'gateway B must see no send');
    const row = dbMod.db
      .prepare('SELECT connection_id, schedule_id FROM schedule_ownership WHERE device_id = ?')
      .get(DEVICE_A_ONLY) as {connection_id: string; schedule_id: string} | undefined;
    assert.ok(row, 'ownership must be recorded for the created schedule');
    assert.equal(row?.connection_id, connAId, 'ownership must be stamped under the gateway the create went to');
    assert.ok((row?.schedule_id ?? '').length > 0);
  });

  it('fix-3: bare-grant agent cannot create a group-drawer schedule on an A-only device — 404, zero gateway sends', async () => {
    const aBefore = sendMessageCalls('a');
    const bBefore = sendMessageCalls('b');
    const res = await api(
      `/api/unified/chats/${DEVICE_A_ONLY}/${encodeURIComponent(GROUP_JID)}/schedules`,
      bareAgentToken,
      'POST',
      {message: 'group orphan?', scheduled_at: futureIso()},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'DEVICE_CONNECTION_UNKNOWN');
    assert.equal(sendMessageCalls('a'), aBefore, 'no orphan group schedule may be created on gateway A');
    assert.equal(sendMessageCalls('b'), bBefore, 'no send may reach gateway B either');
  });

  it('fix-3: bare-grant agent cannot create a media group-drawer schedule on an A-only device — 404, zero gateway calls', async () => {
    // Media twin of the text drawer case above: the create goes through
    // the `uploaded` branch (createMediaScheduleViaGowa,
    // inbox-schedules.ts:332), but the owned-connection resolution
    // runs first, so a bare grant must 404 before any gateway call.
    const aBefore = gatewayCalls('a');
    const bBefore = gatewayCalls('b');
    const form = new FormData();
    form.set(
      'file',
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {type: 'image/png'}),
      'photo.png',
    );
    form.set('message', 'media group orphan?');
    form.set('scheduled_at', futureIso());
    const res = await fetch(
      `${base}/api/unified/chats/${DEVICE_A_ONLY}/${encodeURIComponent(GROUP_JID)}/schedules`,
      {method: 'POST', headers: {Authorization: `Bearer ${bareAgentToken}`}, body: form},
    );
    const json = (await res.json()) as Record<string, unknown>;
    assert.equal(res.status, 404, JSON.stringify(json));
    assert.equal(json.code, 'DEVICE_CONNECTION_UNKNOWN');
    assert.equal(gatewayCalls('a'), aBefore, 'no orphan media schedule may be created on gateway A');
    assert.equal(gatewayCalls('b'), bBefore, 'no send may reach gateway B either');
  });

  it('fix-3: group-drawer happy path creates on the owned connection', async () => {
    const aBefore = sendMessageCalls('a');
    const bBefore = sendMessageCalls('b');
    const res = await api(
      `/api/unified/chats/${DEVICE_A_ONLY}/${encodeURIComponent(GROUP_JID)}/schedules`,
      adminToken,
      'POST',
      {message: 'group hello', scheduled_at: futureIso()},
    );
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(sendMessageCalls('a'), aBefore + 1, 'the group create must go to gateway A');
    assert.equal(sendMessageCalls('b'), bBefore, 'gateway B must see no send');
  });

  it('fix-4: manage action with explicit connection_id=B reaches gateway B only', async () => {
    const aBefore = scheduleActionCalls('a', 'POST', '/pause');
    const bBefore = scheduleActionCalls('b', 'POST', '/pause');
    const res = await api(
      `/api/devices/${DEVICE_BOTH}/schedules/sched-1/pause?connection_id=${connBId}`,
      adminToken,
      'POST',
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(scheduleActionCalls('b', 'POST', '/pause'), bBefore + 1, 'pause must reach gateway B');
    assert.equal(scheduleActionCalls('a', 'POST', '/pause'), aBefore, 'pause must not reach gateway A');
  });

  it('fix-4: drawer reschedule with explicit connection_id=B patches gateway B only', async () => {
    dbMod.recordScheduleOwnership(
      DEVICE_BOTH,
      'sched-1',
      {id: adminId, display_name: 'Sched Admin'},
      PRIVATE_JID,
      connBId,
    );
    const aBefore = scheduleActionCalls('a', 'PATCH', '/sched-1');
    const bBefore = scheduleActionCalls('b', 'PATCH', '/sched-1');
    const res = await api(
      `/api/unified/chats/${DEVICE_BOTH}/${encodeURIComponent(PRIVATE_JID)}/schedules/sched-1?connection_id=${connBId}`,
      adminToken,
      'PATCH',
      {scheduled_at: futureIso()},
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(scheduleActionCalls('b', 'PATCH', '/sched-1'), bBefore + 1, 'reschedule PATCH must reach gateway B');
    assert.equal(scheduleActionCalls('a', 'PATCH', '/sched-1'), aBefore, 'reschedule PATCH must not reach gateway A');
  });

  it('fix-4: page reschedule with explicit connection_id=B patches gateway B only', async () => {
    const aBefore = scheduleActionCalls('a', 'PATCH', '/sched-1');
    const bBefore = scheduleActionCalls('b', 'PATCH', '/sched-1');
    const res = await api(
      `/api/devices/${DEVICE_BOTH}/schedules/sched-1?connection_id=${connBId}`,
      adminToken,
      'PATCH',
      {scheduled_at: futureIso()},
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(scheduleActionCalls('b', 'PATCH', '/sched-1'), bBefore + 1, 'page reschedule PATCH must reach gateway B');
    assert.equal(scheduleActionCalls('a', 'PATCH', '/sched-1'), aBefore, 'page reschedule PATCH must not reach gateway A');
  });
});
