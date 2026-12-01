import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 1.6 (S8) — the dashboard must not leak other connections'
 * numbers: a device-restricted user sees only their own pairs' rows,
 * and the agents endpoint shows them only their own row. An
 * unrestricted user (empty pairs) still sees the totals as today.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-analytics-scope-'));
const dbPath = path.join(tmpDir, 'analytics-scope.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

// A fixed "now" inside the Riyadh day 2026-11-28; all seeded "today"
// rows use timestamps inside that day.
const NOW_MS = Date.UTC(2026, 10, 28, 12, 0, 0);
const TODAY_MS = Date.UTC(2026, 10, 28, 10, 0, 0);

describe('analytics-scope (S8)', () => {
  let dbMod: typeof import('../server/db.ts');
  let serviceMod: typeof import('../server/services/analytics-service.ts');
  let httpServer: Server;
  let base: string;
  let connAId: string;
  let connBId: string;
  let adminId: number;
  let agentAId: number;
  let agentBId: number;
  let adminToken: string;

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    serviceMod = await import('../server/services/analytics-service.ts');
    const analyticsRoutes = await import('../server/routes/analytics.ts');

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: 'http://127.0.0.1:9/a'}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: 'http://127.0.0.1:9/b'}).id;

    const admin = dbMod.createUser({
      username: 'scopeadmin',
      display_name: 'Scope Admin',
      role: 'admin',
      password: 'password-123',
    });
    adminId = admin.id;
    adminToken = dbMod.createSession(admin.id);

    agentAId = dbMod.createUser({
      username: 'scopeagentA',
      display_name: 'Scope Agent A',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`],
    }).id;
    agentBId = dbMod.createUser({
      username: 'scopeagentB',
      display_name: 'Scope Agent B',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connBId}::d1`],
    }).id;

    const db = dbMod.db;
    const insertAssignment = db.prepare(
      `INSERT INTO chat_assignments
         (connection_id, device_id, chat_jid, status, assigned_user_id, cached_title, last_activity_ms, updated_at)
       VALUES (?, 'd1', ?, ?, ?, '', 0, 0)`,
    );
    insertAssignment.run(connAId, 'a1@s.whatsapp.net', 'open', agentAId);
    insertAssignment.run(connBId, 'b1@s.whatsapp.net', 'open', agentBId);
    insertAssignment.run(connAId, 'a2@s.whatsapp.net', 'pending', null);
    insertAssignment.run(connBId, 'b2@s.whatsapp.net', 'pending', null);

    const insertEvent = db.prepare(
      `INSERT INTO chat_lifecycle_events
         (connection_id, device_id, chat_jid, event_type, actor_user_id, actor_name, created_at, created_at_ms)
       VALUES (?, 'd1', ?, 'closed', ?, ?, '2026-11-28T10:00:00.000Z', ?)`,
    );
    insertEvent.run(connAId, 'a3@s.whatsapp.net', agentAId, 'Scope Agent A', TODAY_MS);
    insertEvent.run(connBId, 'b3@s.whatsapp.net', agentBId, 'Scope Agent B', TODAY_MS);

    const insertMessage = db.prepare(
      `INSERT INTO cached_messages
         (connection_id, device_id, chat_jid, id, seq, sender_jid, content, timestamp_ms, is_from_me, is_revoked, cached_at, updated_at)
       VALUES (?, 'd1', 'a@s.whatsapp.net', ?, ?, '', '', ?, ?, 0, 0, 0)`,
    );
    insertMessage.run(connAId, 'm-a1', 1, TODAY_MS, 0);
    insertMessage.run(connBId, 'm-b1', 2, TODAY_MS, 0);
    insertMessage.run(connAId, 'm-a2', 3, TODAY_MS, 1);
    insertMessage.run(connBId, 'm-b2', 4, TODAY_MS, 1);

    const app = express();
    app.use(express.json());
    app.use(analyticsRoutes.registerAnalyticsRoutes());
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
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('unrestricted-admin-sees-totals', () => {
    const admin = dbMod.getUserById(adminId)!;
    const overview = serviceMod.getAnalyticsOverview(NOW_MS, admin);
    assert.equal(overview.openChats, 2);
    assert.equal(overview.waitingChats, 2);
    assert.equal(overview.closedToday, 2);
    assert.equal(overview.messagesReceivedToday, 2);
    assert.equal(overview.messagesSentToday, 2);
  });

  it('device-restricted-user-sees-only-own-connection', () => {
    const agentA = dbMod.getUserById(agentAId)!;
    const overviewA = serviceMod.getAnalyticsOverview(NOW_MS, agentA);
    assert.equal(overviewA.openChats, 1);
    assert.equal(overviewA.waitingChats, 1);
    assert.equal(overviewA.closedToday, 1);
    assert.equal(overviewA.messagesReceivedToday, 1);
    assert.equal(overviewA.messagesSentToday, 1);

    const agentB = dbMod.getUserById(agentBId)!;
    const overviewB = serviceMod.getAnalyticsOverview(NOW_MS, agentB);
    assert.equal(overviewB.openChats, 1);
    assert.equal(overviewB.waitingChats, 1);
    assert.equal(overviewB.closedToday, 1);
    assert.equal(overviewB.messagesReceivedToday, 1);
    assert.equal(overviewB.messagesSentToday, 1);
  });

  it('agents-endpoint-scoped-to-own-row', () => {
    const agentA = dbMod.getUserById(agentAId)!;
    const rowsA = serviceMod.getAnalyticsAgents(NOW_MS, agentA);
    assert.equal(rowsA.length, 1);
    assert.equal(rowsA[0]?.userId, agentAId);
    assert.equal(rowsA[0]?.assignedNow, 1);
    assert.equal(rowsA[0]?.closedToday, 1);

    const admin = dbMod.getUserById(adminId)!;
    const rowsAdmin = serviceMod.getAnalyticsAgents(NOW_MS, admin);
    assert.equal(rowsAdmin.length, 2);
  });

  it('overview-route-still-returns-totals-for-admin', async () => {
    const res = await fetch(`${base}/api/analytics/overview`, {
      headers: {Authorization: `Bearer ${adminToken}`},
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as {results: {openChats: number; waitingChats: number}};
    assert.equal(json.results.openChats, 2);
    assert.equal(json.results.waitingChats, 2);
  });
});
