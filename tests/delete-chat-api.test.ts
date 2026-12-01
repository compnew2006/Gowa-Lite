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
 * Re-review round 3, fix 3 — manual API writes on a deleted chat
 * (notes / schedules) must 404 before writing anything.
 *
 * The note routes write conversation_notes + a chat_lifecycle_events
 * row (note_added / note_edited / note_deleted); the schedule routes
 * write a lifecycle row (schedule_created / schedule_paused / ...) and
 * (for creates) a gateway schedule + an ownership row. None of them
 * checks the deleted_chats tombstone, so an authenticated caller
 * hitting the API directly with the JID of a hidden (deleted) chat
 * resurrects its artifacts. The fix is a tombstone check at the top
 * of each write handler returning 404 CHAT_DELETED before any write.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-delete-chat-api-'));
const dbPath = path.join(tmpDir, 'delete-chat-api.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE = 'd1';
const DEL_NOTE = '201000000031@s.whatsapp.net';
const DEL_NOTE_EDIT = '201000000032@s.whatsapp.net';
const DEL_NOTE_DELETE = '201000000033@s.whatsapp.net';
const DEL_DRAWER_SCHED = '201000000034@s.whatsapp.net';
const DEL_PAGE_SCHED = '201000000035@s.whatsapp.net';
const DEL_DRAWER_ACTION = '201000000036@s.whatsapp.net';
const DEL_PAGE_ACTION = '201000000037@s.whatsapp.net';
const LIVE_NOTE = '201000000038@s.whatsapp.net';
const LIVE_DRAWER_SCHED = '201000000039@s.whatsapp.net';
const LIVE_PAGE_SCHED = '201000000040@s.whatsapp.net';
const LIVE_DRAWER_ACTION = '201000000041@s.whatsapp.net';
const DEL_CLAIM = '201000000051@s.whatsapp.net';
const DEL_ASSIGN = '201000000052@s.whatsapp.net';
const DEL_CLOSE = '201000000053@s.whatsapp.net';
const DEL_BULK_CLOSE = '201000000054@s.whatsapp.net';
const DEL_BULK_ASSIGN = '201000000055@s.whatsapp.net';
const LIVE_CLAIM = '201000000056@s.whatsapp.net';
const LIVE_ASSIGN = '201000000057@s.whatsapp.net';
const LIVE_CLOSE = '201000000058@s.whatsapp.net';
const LIVE_BULK_CLOSE = '201000000059@s.whatsapp.net';
const LIVE_BULK_ASSIGN = '201000000060@s.whatsapp.net';

function futureIso(): string {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

describe('deleted-chat API writes (re-review round 3, fix 3)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let pair: MockGowaPair;
  let connAId: string;
  let adminToken: string;
  let adminId = 0;
  let agentId = 0;
  let editNoteId = 0;
  let deleteNoteId = 0;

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

  function countNotes(chatJid: string): number {
    return Number(
      (
        dbMod.db
          .prepare(
            'SELECT COUNT(*) AS n FROM conversation_notes WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
          )
          .get(connAId, DEVICE, chatJid) as {n: number}
      ).n,
    );
  }

  function countLifecycle(chatJid: string, eventType?: string): number {
    const row = (
      eventType
        ? dbMod.db
            .prepare(
              `SELECT COUNT(*) AS n FROM chat_lifecycle_events
               WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND event_type = ?`,
            )
            .get(connAId, DEVICE, chatJid, eventType)
        : dbMod.db
            .prepare(
              `SELECT COUNT(*) AS n FROM chat_lifecycle_events
               WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
            )
            .get(connAId, DEVICE, chatJid)
    ) as {n: number};
    return Number(row.n);
  }

  function countAssignments(chatJid: string): number {
    return Number(
      (
        dbMod.db
          .prepare(
            'SELECT COUNT(*) AS n FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
          )
          .get(connAId, DEVICE, chatJid) as {n: number}
      ).n,
    );
  }

  function countRatings(chatJid: string): number {
    return Number(
      (
        dbMod.db
          .prepare(
            'SELECT COUNT(*) AS n FROM chat_close_ratings WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
          )
          .get(connAId, DEVICE, chatJid) as {n: number}
      ).n,
    );
  }

  function countCached(chatJid: string): number {
    return Number(
      (
        dbMod.db
          .prepare(
            'SELECT COUNT(*) AS n FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
          )
          .get(connAId, DEVICE, chatJid) as {n: number}
      ).n,
    );
  }

  function sendMessageCalls(): number {
    return pair.a.requests.filter((r) => r.method === 'POST' && r.path === '/send/message').length;
  }

  function pauseCalls(): number {
    return pair.a.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/pause')).length;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const authRoutes = await import('../server/routes/auth.ts');
    const noteRoutes = await import('../server/routes/inbox-notes.ts');
    const scheduleRoutes = await import('../server/routes/schedules.ts');
    const inboxScheduleRoutes = await import('../server/routes/inbox-schedules.ts');
    const lifecycleRoutes = await import('../server/routes/chat-lifecycle.ts');

    const admin = dbMod.createUser({
      username: 'delapiadmin',
      display_name: 'Del API Admin',
      role: 'admin',
      password: 'password-123',
    });
    adminId = admin.id;
    adminToken = dbMod.createSession(admin.id);

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    dbMod.setAccountAlias(DEVICE, 'Line A', connAId);

    // Assign target for the assign tests: an agent scoped to this
    // (connection, device) pair, like the bulk-lifecycle fixture.
    const agentRole = dbMod.listRoles().find((r) => r.slug === 'agent')!;
    const agent = dbMod.createUser({
      username: 'delapiagent',
      display_name: 'Del API Agent',
      role: 'agent',
      role_id: agentRole.id,
      allowed_device_ids: [DEVICE],
      password: 'password-123',
    });
    agentId = agent.id;

    // Close-rating ON for this pair, so the live close control proves
    // the rating prompt is actually sent — and the deleted close proves
    // it is not (no queued rating row, no gateway send).
    dbMod.setSetting(`close_rating_enabled:${connAId}::${DEVICE}`, 'true');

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
    const notesRouter = express.Router();
    noteRoutes.registerInboxNoteRoutes(notesRouter, bridgeStub as never);
    app.use(notesRouter);
    app.use(scheduleRoutes.registerScheduleRoutes(bridgeStub as never));
    const inboxRouter = express.Router();
    inboxScheduleRoutes.registerInboxScheduleRoutes(inboxRouter, bridgeStub as never);
    app.use(inboxRouter);
    app.use(lifecycleRoutes.registerChatLifecycleRoutes(bridgeStub as never));
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;

    // Notes for the PATCH / DELETE tests: created before the delete so
    // the handlers have a real note id to look up — the delete then
    // removes the note, and the tombstone guard must answer
    // CHAT_DELETED (not the plain NOT_FOUND the missing-note lookup
    // would give).
    const editNote = dbMod.createConversationNote({
      deviceId: DEVICE,
      chatJid: DEL_NOTE_EDIT,
      createdById: adminId,
      createdByName: 'Del API Admin',
      content: 'note to edit',
      connectionId: connAId,
    });
    editNoteId = editNote.id;
    const deleteNote = dbMod.createConversationNote({
      deviceId: DEVICE,
      chatJid: DEL_NOTE_DELETE,
      createdById: adminId,
      createdByName: 'Del API Admin',
      content: 'note to delete',
      connectionId: connAId,
    });
    deleteNoteId = deleteNote.id;

    // Ownership rows for the pause tests: the schedule id is what the
    // manage check and (for the page route) the chat lookup read.
    dbMod.recordScheduleOwnership(
      DEVICE,
      'sched-del-drawer',
      {id: adminId, display_name: 'Del API Admin'},
      DEL_DRAWER_ACTION,
      connAId,
    );
    dbMod.recordScheduleOwnership(
      DEVICE,
      'sched-del-page',
      {id: adminId, display_name: 'Del API Admin'},
      DEL_PAGE_ACTION,
      connAId,
    );
    dbMod.recordScheduleOwnership(
      DEVICE,
      'sched-live-drawer',
      {id: adminId, display_name: 'Del API Admin'},
      LIVE_DRAWER_ACTION,
      connAId,
    );

    // Every DEL_* chat is deleted up front; the tombstone is what the
    // guards must see. (deleteChatInDb needs no pre-existing rows.)
    const deletedAt = 1_700_001_500_000;
    for (const chatJid of [
      DEL_NOTE,
      DEL_NOTE_EDIT,
      DEL_NOTE_DELETE,
      DEL_DRAWER_SCHED,
      DEL_PAGE_SCHED,
      DEL_DRAWER_ACTION,
      DEL_PAGE_ACTION,
      DEL_CLAIM,
      DEL_ASSIGN,
      DEL_CLOSE,
      DEL_BULK_CLOSE,
      DEL_BULK_ASSIGN,
    ]) {
      dbMod.deleteChatInDb(DEVICE, chatJid, deletedAt, connAId, {userId: adminId, userName: 'Del API Admin'});
      assert.ok(dbMod.getDeletedChat(connAId, DEVICE, chatJid), `tombstone must exist for ${chatJid}`);
    }
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      httpServer?.close(() => resolve());
    });
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('POST note on a deleted chat → 404 CHAT_DELETED, nothing written', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_NOTE)}/notes?connection_id=${connAId}`,
      adminToken,
      'POST',
      {content: 'ghost note'},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(countNotes(DEL_NOTE), 0);
    assert.equal(countLifecycle(DEL_NOTE), 0);
  });

  it('PATCH note on a deleted chat → 404 CHAT_DELETED, nothing written', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_NOTE_EDIT)}/notes/${editNoteId}?connection_id=${connAId}`,
      adminToken,
      'PATCH',
      {content: 'edited ghost'},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(countNotes(DEL_NOTE_EDIT), 0);
    assert.equal(countLifecycle(DEL_NOTE_EDIT), 0);
  });

  it('DELETE note on a deleted chat → 404 CHAT_DELETED, nothing written', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_NOTE_DELETE)}/notes/${deleteNoteId}?connection_id=${connAId}`,
      adminToken,
      'DELETE',
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(countNotes(DEL_NOTE_DELETE), 0);
    assert.equal(countLifecycle(DEL_NOTE_DELETE), 0);
  });

  it('POST note on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(LIVE_NOTE)}/notes?connection_id=${connAId}`,
      adminToken,
      'POST',
      {content: 'live note'},
    );
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(countNotes(LIVE_NOTE), 1);
    assert.equal(countLifecycle(LIVE_NOTE, 'note_added'), 1);
  });

  it('POST drawer schedule on a deleted chat → 404 CHAT_DELETED, no gateway send, no lifecycle event', async () => {
    const sendsBefore = sendMessageCalls();
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_DRAWER_SCHED)}/schedules?connection_id=${connAId}`,
      adminToken,
      'POST',
      {message: 'ghost schedule', scheduled_at: futureIso()},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(sendMessageCalls(), sendsBefore, 'no schedule may be created on the gateway');
    assert.equal(countLifecycle(DEL_DRAWER_SCHED), 0);
  });

  it('POST page schedule on a deleted chat → 404 CHAT_DELETED, no gateway send, no lifecycle event', async () => {
    const sendsBefore = sendMessageCalls();
    const res = await api(
      `/api/devices/${DEVICE}/schedules?connection_id=${connAId}`,
      adminToken,
      'POST',
      {phone: '201000000035', message: 'ghost schedule', scheduled_at: futureIso()},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(sendMessageCalls(), sendsBefore, 'no schedule may be created on the gateway');
    assert.equal(countLifecycle(DEL_PAGE_SCHED), 0);
  });

  it('POST drawer schedule on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(LIVE_DRAWER_SCHED)}/schedules?connection_id=${connAId}`,
      adminToken,
      'POST',
      {message: 'live schedule', scheduled_at: futureIso()},
    );
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(countLifecycle(LIVE_DRAWER_SCHED, 'schedule_created'), 1);
  });

  it('POST page schedule on a live chat still works (control)', async () => {
    const res = await api(
      `/api/devices/${DEVICE}/schedules?connection_id=${connAId}`,
      adminToken,
      'POST',
      {phone: '201000000040', message: 'live schedule', scheduled_at: futureIso()},
    );
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(countLifecycle(LIVE_PAGE_SCHED, 'schedule_created'), 1);
  });

  it('POST drawer pause on a deleted chat → 404 CHAT_DELETED, no gateway action, no lifecycle event', async () => {
    const pausesBefore = pauseCalls();
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_DRAWER_ACTION)}/schedules/sched-del-drawer/pause?connection_id=${connAId}`,
      adminToken,
      'POST',
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(pauseCalls(), pausesBefore, 'no pause may reach the gateway');
    assert.equal(countLifecycle(DEL_DRAWER_ACTION), 0);
  });

  it('POST page pause on a deleted chat → 404 CHAT_DELETED, no gateway action, no lifecycle event', async () => {
    const pausesBefore = pauseCalls();
    const res = await api(
      `/api/devices/${DEVICE}/schedules/sched-del-page/pause?connection_id=${connAId}`,
      adminToken,
      'POST',
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(pauseCalls(), pausesBefore, 'no pause may reach the gateway');
    assert.equal(countLifecycle(DEL_PAGE_ACTION), 0);
  });

  it('POST drawer pause on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(LIVE_DRAWER_ACTION)}/schedules/sched-live-drawer/pause?connection_id=${connAId}`,
      adminToken,
      'POST',
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(countLifecycle(LIVE_DRAWER_ACTION, 'schedule_paused'), 1);
  });

  // Re-review round 4 — claim / assign / close (single + bulk) on a
  // deleted chat must 404 CHAT_DELETED from the service guard before
  // any write. The close path is the sharpest: without the guard it
  // queues a pending rating and the route sends the rating prompt
  // over the gateway, a live WhatsApp message that resurrects the
  // chat. Written RED before the fix.
  it('POST claim on a deleted chat → 404 CHAT_DELETED, nothing written', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_CLAIM)}/claim?connection_id=${connAId}`,
      adminToken,
      'POST',
      {},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(countAssignments(DEL_CLAIM), 0);
    assert.equal(countLifecycle(DEL_CLAIM), 0);
    assert.ok(dbMod.getDeletedChat(connAId, DEVICE, DEL_CLAIM), 'tombstone must survive');
  });

  it('POST assign on a deleted chat → 404 CHAT_DELETED, nothing written', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_ASSIGN)}/assign?connection_id=${connAId}`,
      adminToken,
      'POST',
      {assigned_user_id: agentId},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(countAssignments(DEL_ASSIGN), 0);
    assert.equal(countLifecycle(DEL_ASSIGN), 0);
  });

  it('POST close on a deleted chat → 404 CHAT_DELETED, no rating queued, no gateway send', async () => {
    const sendsBefore = sendMessageCalls();
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(DEL_CLOSE)}/close?connection_id=${connAId}`,
      adminToken,
      'POST',
      {reason: 'done'},
    );
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHAT_DELETED');
    assert.equal(countAssignments(DEL_CLOSE), 0);
    assert.equal(countLifecycle(DEL_CLOSE), 0);
    assert.equal(countRatings(DEL_CLOSE), 0, 'no pending rating row may be queued');
    assert.equal(countCached(DEL_CLOSE), 0, 'no rating prompt may be cached');
    assert.equal(sendMessageCalls(), sendsBefore, 'no rating prompt may reach the gateway');
  });

  it('POST bulk close on a deleted chat → failed CHAT_DELETED, nothing written, no gateway send', async () => {
    const sendsBefore = sendMessageCalls();
    const res = await api(
      `/api/unified/chats/bulk-lifecycle?connection_id=${connAId}`,
      adminToken,
      'POST',
      {
        items: [{device_id: DEVICE, chat_jid: DEL_BULK_CLOSE, connection_id: connAId}],
        action: 'close',
        reason: 'done',
      },
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {
      succeeded: unknown[];
      failed: Array<{device_id: string; chat_jid: string; code: string}>;
    };
    assert.equal(results.succeeded.length, 0);
    assert.equal(results.failed.length, 1);
    assert.equal(results.failed[0].code, 'CHAT_DELETED');
    assert.equal(countAssignments(DEL_BULK_CLOSE), 0);
    assert.equal(countLifecycle(DEL_BULK_CLOSE), 0);
    assert.equal(countRatings(DEL_BULK_CLOSE), 0);
    assert.equal(countCached(DEL_BULK_CLOSE), 0);
    assert.equal(sendMessageCalls(), sendsBefore, 'no rating prompt may reach the gateway');
  });

  it('POST bulk assign on a deleted chat → failed CHAT_DELETED, nothing written', async () => {
    const res = await api(
      `/api/unified/chats/bulk-lifecycle?connection_id=${connAId}`,
      adminToken,
      'POST',
      {
        items: [{device_id: DEVICE, chat_jid: DEL_BULK_ASSIGN, connection_id: connAId}],
        action: 'assign',
        assigned_user_id: agentId,
      },
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {
      succeeded: unknown[];
      failed: Array<{device_id: string; chat_jid: string; code: string}>;
    };
    assert.equal(results.succeeded.length, 0);
    assert.equal(results.failed.length, 1);
    assert.equal(results.failed[0].code, 'CHAT_DELETED');
    assert.equal(countAssignments(DEL_BULK_ASSIGN), 0);
    assert.equal(countLifecycle(DEL_BULK_ASSIGN), 0);
  });

  it('POST claim on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(LIVE_CLAIM)}/claim?connection_id=${connAId}`,
      adminToken,
      'POST',
      {},
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {assignment: {status: string; assigned_user_id: number}};
    assert.equal(results.assignment.status, 'open');
    assert.equal(results.assignment.assigned_user_id, adminId);
    assert.equal(countLifecycle(LIVE_CLAIM, 'claimed'), 1);
  });

  it('POST assign on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(LIVE_ASSIGN)}/assign?connection_id=${connAId}`,
      adminToken,
      'POST',
      {assigned_user_id: agentId},
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {assignment: {status: string; assigned_user_id: number}};
    assert.equal(results.assignment.status, 'open');
    assert.equal(results.assignment.assigned_user_id, agentId);
    assert.equal(countLifecycle(LIVE_ASSIGN, 'assigned'), 1);
  });

  it('POST close on a live chat still works and sends the rating prompt (control)', async () => {
    const sendsBefore = sendMessageCalls();
    const res = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(LIVE_CLOSE)}/close?connection_id=${connAId}`,
      adminToken,
      'POST',
      {reason: 'done'},
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {assignment: {status: string}};
    assert.equal(results.assignment.status, 'closed');
    assert.equal(countLifecycle(LIVE_CLOSE, 'closed'), 1);
    assert.equal(countRatings(LIVE_CLOSE), 1, 'the rating must be queued');
    assert.equal(sendMessageCalls(), sendsBefore + 1, 'the rating prompt must reach the gateway');
    assert.equal(countCached(LIVE_CLOSE), 1, 'the sent prompt must be cached');
  });

  it('POST bulk close on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/bulk-lifecycle?connection_id=${connAId}`,
      adminToken,
      'POST',
      {
        items: [{device_id: DEVICE, chat_jid: LIVE_BULK_CLOSE, connection_id: connAId}],
        action: 'close',
        reason: 'done',
      },
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {succeeded: unknown[]; failed: unknown[]};
    assert.equal(results.succeeded.length, 1);
    assert.equal(results.failed.length, 0);
    assert.equal(countAssignments(LIVE_BULK_CLOSE), 1);
    assert.equal(countLifecycle(LIVE_BULK_CLOSE, 'closed'), 1);
    assert.equal(countRatings(LIVE_BULK_CLOSE), 1);
  });

  it('POST bulk assign on a live chat still works (control)', async () => {
    const res = await api(
      `/api/unified/chats/bulk-lifecycle?connection_id=${connAId}`,
      adminToken,
      'POST',
      {
        items: [{device_id: DEVICE, chat_jid: LIVE_BULK_ASSIGN, connection_id: connAId}],
        action: 'assign',
        assigned_user_id: agentId,
      },
    );
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const results = res.json.results as {succeeded: unknown[]; failed: unknown[]};
    assert.equal(results.succeeded.length, 1);
    assert.equal(results.failed.length, 0);
    assert.equal(countAssignments(LIVE_BULK_ASSIGN), 1);
    assert.equal(countLifecycle(LIVE_BULK_ASSIGN, 'assigned'), 1);
  });
});
