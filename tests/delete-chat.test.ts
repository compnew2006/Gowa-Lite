import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {DEFAULT_AWAY_MESSAGE} from '../shared/business-hours.ts';
import type {PublicUser} from '../server/db.ts';

/**
 * Task 3.3 (D6, decision ز) — deleting a chat deletes everything it
 * owns, in one transaction, plus a tombstone row.
 *
 * Before this task `deleteChatInDb` deleted 8 tables and KEPT the
 * notes, edit history, ratings, reply logs, pending replies and
 * call-reject logs — so a deleted chat's artifacts lingered and
 * re-attached when the chat came back. Now the delete covers all of
 * them, and a `deleted_chats` tombstone row records (connection,
 * device, chat, deletion time, who deleted).
 *
 * The tombstone also guards the inbound path: a late WS event (a
 * message whose timestamp is at or before the deletion time — a
 * delayed delivery, a replay, a catch-up) is dropped instead of
 * resurrecting the chat. A genuinely NEW message (after the deletion)
 * legitimately brings the chat back — but as an empty shell: the old
 * note, rating and pending reply do NOT come back with it.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-delete-chat-'));
const dbPath = path.join(tmpDir, 'delete-chat.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
// Hermetic guard (phase3-is-from-me-relay pattern): set — never
// delete — so dotenv in server/db/connection.ts cannot fill GOWA_URL
// from a live .env and the bridge below can never reconcile against a
// real gateway (it is built with disableReconcile: true as well).
process.env.GOWA_URL = '';
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE = 'd1';
const CHAT1 = '201000000001@s.whatsapp.net';
const CHAT2 = '201000000002@s.whatsapp.net';
const CHAT3 = '201000000003@s.whatsapp.net';
const CHAT4 = '201000000004@s.whatsapp.net';
const CHAT5 = '201000000005@s.whatsapp.net';
const CHAT6 = '201000000006@s.whatsapp.net';
const CHAT7 = '201000000007@s.whatsapp.net';
const CHAT8 = '201000000008@s.whatsapp.net';
const CHAT9 = '201000000009@s.whatsapp.net';
const CHAT10 = '201000000010@s.whatsapp.net';
const CHAT11 = '201000000011@s.whatsapp.net';
const CHAT12 = '201000000012@s.whatsapp.net';
const CHAT13 = '201000000013@s.whatsapp.net';
const CHAT14 = '201000000014@s.whatsapp.net';
const CHAT15 = '201000000015@s.whatsapp.net';
const CHAT16 = '201000000016@s.whatsapp.net';
const CHAT17 = '201000000017@s.whatsapp.net';
const CHAT18 = '201000000018@s.whatsapp.net';
const CHAT19 = '201000000019@s.whatsapp.net';
const CONN_A = 'conn-a-00000000-0000-4000-8000-000000000001';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

// Mock-gateway snapshots for the fetch test (fix 2): one pre-deletion
// snapshot per chat, served at GET /chat/:jid/messages.
interface MockChatSnapshot {
  lastMessageMs: number;
  messages: Array<Record<string, unknown>>;
}
const mockChats = new Map<string, MockChatSnapshot>();
// Self-revoke gateway calls (POST /message/:id/revoke), recorded so
// the tests can prove the revoke reached the gateway even when the
// local recording is dropped.
const revokeCalls: Array<string> = [];
// Gateway calls for the call-auto-reject tests (fix 2): the /call/reject
// must still fire for a deleted chat (live call, device policy still
// applies) while the /send/message reply must not.
const callRejectCalls: Array<string> = [];
const sendMessageCalls: Array<string> = [];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function mockHandler(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const deviceStatusMatch = /^\/devices\/([^/]+)\/status$/.exec(url.pathname);
  if (req.method === 'GET' && deviceStatusMatch) {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(
      JSON.stringify({
        code: 'SUCCESS',
        message: 'ok',
        results: {device_id: decodeURIComponent(deviceStatusMatch[1]), is_connected: true, is_logged_in: true},
      }),
    );
    return;
  }
  const revokeMatch = /^\/message\/([^/]+)\/revoke$/.exec(url.pathname);
  if (req.method === 'POST' && revokeMatch) {
    // Drain the body before answering so the keep-alive socket stays usable.
    void (async () => {
      for await (const _chunk of req) {
        // consume
      }
      revokeCalls.push(decodeURIComponent(revokeMatch[1]));
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', message: 'ok', results: {}}));
    })();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/call/reject') {
    void (async () => {
      let body = '';
      for await (const chunk of req) body += chunk;
      callRejectCalls.push(body);
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', message: 'ok', results: {}}));
    })();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/send/message') {
    void (async () => {
      let body = '';
      for await (const chunk of req) body += chunk;
      sendMessageCalls.push(body);
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', message: 'ok', results: {message_id: 'm-mock-reply-1'}}));
    })();
    return;
  }
  const match = /^\/chat\/([^/]+)\/messages$/.exec(url.pathname);
  if (req.method === 'GET' && match) {
    const jid = decodeURIComponent(match[1]);
    const snap = mockChats.get(jid);
    if (!snap) {
      res.writeHead(404, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no mock chat'}));
      return;
    }
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(
      JSON.stringify({
        code: 'SUCCESS',
        message: 'ok',
        results: {
          data: snap.messages,
          pagination: {limit: 40, offset: 0, total: snap.messages.length},
          chat_info: {
            jid,
            name: 'عميل',
            last_message_time: new Date(snap.lastMessageMs).toISOString(),
            ephemeral_expiration: 0,
            created_at: '',
            updated_at: '',
            archived: false,
          },
        },
      }),
    );
    return;
  }
  res.writeHead(404, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no mock route'}));
}

// Every table that holds rows owned by one chat.
const CHAT_TABLES = [
  'cached_messages',
  'message_reaction_changes',
  'chat_assignments',
  'chat_lifecycle_events',
  'chat_sync_state',
  'user_chat_read_states',
  'user_chat_preferences',
  'chat_list_items',
  'conversation_notes',
  'note_edit_history',
  'chat_close_ratings',
  'away_reply_log',
  'pending_away_replies',
  'call_auto_reject_logs',
] as const;

describe('delete chat (D6, decision ز)', () => {
  let dbMod: typeof import('../server/db.ts');
  let syncMod: typeof import('../server/services/chat-sync.ts');
  let reactionsMod: typeof import('../server/services/message-reactions.ts');
  let fetchMod: typeof import('../server/services/inbox-message-fetch.ts');
  let sendMod: typeof import('../server/services/inbox-message-send.ts');
  let businessHoursMod: typeof import('../server/services/business-hours-service.ts');
  let callRejectMod: typeof import('../server/services/call-auto-reject.ts');
  let bridge: import('../server/ws-bridge.ts').GowaWsBridge;
  let bridgeServer: Server;
  let mockServer: Server;
  let mockUrl: string;
  let adminUser: PublicUser;
  let adminId = 0;
  let agentId = 0;
  // Task 3.9 (D12): seq is globally UNIQUE — the seed reads MAX(seq)+1
  // from the DB instead of a separate counter. Upserts allocate the
  // same way (nextMessageSeq), so a counter interleaved with them
  // collides the moment an upsert lands between two seeds (a revoked
  // stub does exactly that).

  function countChatRows(table: string, chatJid: string): number {
    const where =
      table === 'away_reply_log' || table === 'pending_away_replies'
        ? 'connection_id = ? AND device_id = ? AND jid = ?'
        : table === 'call_auto_reject_logs'
          ? 'connection_id = ? AND device_id = ? AND caller_jid = ?'
          : 'connection_id = ? AND device_id = ? AND chat_jid = ?';
    return Number(
      (
        dbMod.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(CONN_A, DEVICE, chatJid) as {
          n: number;
        }
      ).n,
    );
  }

  function seedChat(chatJid: string, nowMs: number): {noteId: number} {
    const db = dbMod.db;
    const nowIso = new Date(nowMs).toISOString();
    const seedSeq = Number(
      (db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM cached_messages').get() as {m: number}).m,
    ) + 1;
    db.prepare(
      `INSERT INTO cached_messages
         (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
       VALUES (?, ?, ?, 'm-old-' || ?, ?, ?, ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowMs, seedSeq, nowMs, nowMs);
    db.prepare(
      `INSERT INTO message_reaction_changes
         (connection_id, device_id, chat_jid, message_id, actor, emoji, sender_jid, is_from_me, timestamp_ms, received_at)
       VALUES (?, ?, ?, 'm-old-' || ?, 'actor@s.whatsapp.net', '👍', 'actor@s.whatsapp.net', 0, ?, ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowMs, nowMs, nowMs);
    db.prepare(
      `INSERT INTO chat_assignments (connection_id, device_id, chat_jid, status, updated_at)
       VALUES (?, ?, ?, 'open', ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowMs);
    db.prepare(
      `INSERT INTO chat_lifecycle_events
         (connection_id, device_id, chat_jid, event_type, created_at, created_at_ms)
       VALUES (?, ?, ?, 'claim', ?, ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowIso, nowMs);
    db.prepare(
      `INSERT INTO chat_sync_state (connection_id, device_id, chat_jid, last_message_ms, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowMs, nowMs);
    db.prepare(
      `INSERT INTO user_chat_read_states
         (connection_id, user_id, device_id, chat_jid, last_read_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(CONN_A, adminId, DEVICE, chatJid, nowIso, nowMs);
    db.prepare(
      `INSERT INTO user_chat_preferences (connection_id, user_id, device_id, chat_jid, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(CONN_A, adminId, DEVICE, chatJid, nowMs);
    const listId = Number(
      db
        .prepare('INSERT INTO chat_lists (user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(adminId, `delete-list-${nowMs}`, nowIso, nowIso).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO chat_list_items (connection_id, list_id, device_id, chat_jid, added_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(CONN_A, listId, DEVICE, chatJid, nowMs);
    const noteId = Number(
      db
        .prepare(
          `INSERT INTO conversation_notes
             (connection_id, device_id, chat_jid, created_by_id, created_by_name, content, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(CONN_A, DEVICE, chatJid, adminId, 'Admin', 'keep this note', nowIso, nowIso).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO note_edit_history
         (note_id, connection_id, device_id, chat_jid, edited_by_id, edited_by_name, previous_content, new_content, edited_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(noteId, CONN_A, DEVICE, chatJid, adminId, 'Admin', 'a', 'b', nowIso);
    db.prepare(
      `INSERT INTO chat_close_ratings
         (closed_event_id, connection_id, device_id, chat_jid, status, expires_at)
       VALUES (?, ?, ?, ?, 'queued', ?)`,
    ).run(nowMs, CONN_A, DEVICE, chatJid, nowMs + 3_600_000);
    db.prepare(
      `INSERT INTO away_reply_log (connection_id, device_id, jid, last_sent_at)
       VALUES (?, ?, ?, ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowMs);
    db.prepare(
      `INSERT INTO pending_away_replies (connection_id, device_id, jid, scheduled_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(CONN_A, DEVICE, chatJid, nowMs + 60_000, nowMs);
    db.prepare(
      `INSERT INTO call_auto_reject_logs
         (connection_id, device_id, call_id, caller_jid, reject_status, reply_status, created_at, created_at_ms)
       VALUES (?, ?, 'call-' || ?, ?, 'pending', 'pending', ?, ?)`,
    ).run(CONN_A, DEVICE, nowMs, chatJid, nowIso, nowMs);
    return {noteId};
  }

  before(async () => {
    mockServer = createServer(mockHandler);
    mockUrl = `http://127.0.0.1:${await listen(mockServer)}`;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    syncMod = await import('../server/services/chat-sync.ts');
    reactionsMod = await import('../server/services/message-reactions.ts');
    fetchMod = await import('../server/services/inbox-message-fetch.ts');
    sendMod = await import('../server/services/inbox-message-send.ts');
    businessHoursMod = await import('../server/services/business-hours-service.ts');
    callRejectMod = await import('../server/services/call-auto-reject.ts');
    const wsBridgeMod = await import('../server/ws-bridge.ts');
    // The real distributor (fix 1): the bridge wires onUpstreamEvent
    // exactly like server.ts — handleUpstreamGowaEvent persists the
    // message and its return decides `consumed` for the away-reply
    // hook. disableReconcile keeps it hermetic (no /devices fetch).
    bridgeServer = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    await listen(bridgeServer);
    bridge = new wsBridgeMod.GowaWsBridge(bridgeServer, {
      disableReconcile: true,
      onUpstreamEvent: (deviceId, event) => {
        let consumed = false;
        syncMod.handleUpstreamGowaEvent(
          deviceId,
          event,
          (payload) => {
            bridge.broadcast(payload);
          },
          () => {
            consumed = true;
          },
          bridge.getDeviceOwnJid(deviceId, event.connection_id),
        );
        return consumed;
      },
    });
    dbMod.db
      .prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, 'A', ?, '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      )
      .run(CONN_A, mockUrl);
    adminId = dbMod.createUser({
      username: 'delete-admin',
      display_name: 'Admin',
      role: 'admin',
      password: 'test-password-123',
    }).id;
    agentId = dbMod.createUser({
      username: 'delete-agent',
      display_name: 'Agent',
      role: 'agent',
      password: 'test-password-123',
    }).id;
    adminUser = dbMod.getUserById(adminId)!;
    // The device stays known on CONN_A through the alias even after a
    // chat's rows are deleted — otherwise the fetch test's routing
    // resolution would 404 instead of reaching the gateway.
    dbMod.setAccountAlias(DEVICE, 'Line A', CONN_A);
    // Fix 2: auto-reject enabled on the (CONN_A, d1) pair, so a call
    // offer reaches the tombstone guard instead of stopping at the
    // disabled check.
    callRejectMod.updateCallAutoRejectSettings(DEVICE, {enabled: true}, CONN_A);
    // Seed the device's own JID so is_from_me derivation and the
    // internal-JIDs set resolve. This must run AFTER the CONN_A row
    // exists: assigning upstreamDevices creates the default sub-relay
    // for resolveDefaultConnectionId(), and before the row exists that
    // is '' — so relayScopedEvent with an explicit CONN_A would find
    // no sub-relay and silently drop the event.
    bridge.upstreamDevices = [
      {id: DEVICE, jid: '201000000000@s.whatsapp.net', state: 'logged_in', created_at: '2026-12-01T00:00:00.000Z'},
    ];
  });

  after(async () => {
    bridge?.shutdown();
    if (bridgeServer) await new Promise<void>((resolve) => bridgeServer.close(() => resolve()));
    if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    dbMod.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('deletes everything the chat owns and writes a tombstone', () => {
    const nowMs = 1_700_000_000_000;
    seedChat(CHAT1, nowMs - 60_000);
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT1), 1, `${table} must have the seeded row`);
    }
    const result = dbMod.deleteChatInDb(DEVICE, CHAT1, nowMs, CONN_A, {
      userId: adminId,
      userName: 'Admin',
    });
    assert.equal(result.deletedBeforeMs, nowMs);
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT1), 0, `${table} must be empty after the delete`);
    }
    // The device-state marker is kept (the list filters rely on it).
    const state = dbMod.getChatDeviceState(DEVICE, CHAT1, CONN_A);
    assert.ok(state);
    assert.equal(state.deleted_before_ms, nowMs);
    const tombstone = dbMod.getDeletedChat(CONN_A, DEVICE, CHAT1);
    assert.ok(tombstone, 'a tombstone row must exist');
    assert.equal(tombstone.deleted_at_ms, nowMs);
    assert.equal(tombstone.deleted_by_user_id, adminId);
    assert.equal(tombstone.deleted_by_name, 'Admin');
  });

  it('a failed delete rolls back everything', () => {
    const nowMs = 1_700_000_100_000;
    seedChat(CHAT2, nowMs - 60_000);
    // Injected fault: any DELETE on the ratings table raises, mid-way
    // through the delete. The whole delete must roll back, not leave
    // the chat half-deleted.
    dbMod.db.exec(`
      CREATE TRIGGER trg_delete_chat_fail
      BEFORE DELETE ON chat_close_ratings
      BEGIN SELECT RAISE(ABORT, 'injected delete failure'); END;
    `);
    try {
      assert.throws(
        () =>
          dbMod.deleteChatInDb(DEVICE, CHAT2, nowMs, CONN_A, {userId: adminId, userName: 'Admin'}),
        /injected delete failure/,
      );
      for (const table of CHAT_TABLES) {
        assert.equal(countChatRows(table, CHAT2), 1, `${table} must be intact after the rollback`);
      }
      assert.equal(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT2), undefined);
    } finally {
      dbMod.db.exec('DROP TRIGGER IF EXISTS trg_delete_chat_fail');
    }
    // With the fault gone the same delete succeeds.
    dbMod.deleteChatInDb(DEVICE, CHAT2, nowMs, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT2), 0, `${table} must be empty after the retry`);
    }
  });

  it('a late WS event does not resurrect the chat; a new message does — without the old artifacts', () => {
    const deletedAt = 1_700_000_200_000;
    seedChat(CHAT3, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT3, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT3), 0, `${table} must be empty after the delete`);
    }

    const event = (id: string, timestampMs: number, content: string) => ({
      code: 'MESSAGE_RECEIVED',
      message: '',
      result: {
        id,
        chat_jid: CHAT3,
        sender_jid: '201000000099@s.whatsapp.net',
        content,
        timestamp: new Date(timestampMs).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });

    // Late event: the message predates the deletion — a delayed
    // delivery / replay / catch-up. It must be dropped entirely.
    syncMod.handleUpstreamGowaEvent(DEVICE, event('m-late', deletedAt - 1_000, 'late hello'));
    assert.equal(dbMod.getCachedMessage(DEVICE, CHAT3, 'm-late', CONN_A), null);
    assert.equal(countChatRows('chat_sync_state', CHAT3), 0);
    assert.equal(countChatRows('conversation_notes', CHAT3), 0);
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT3), 'the tombstone must survive the late event');

    // Genuinely new message: the chat legitimately comes back — but as
    // an empty shell, without the note, rating or pending reply.
    syncMod.handleUpstreamGowaEvent(DEVICE, event('m-new', deletedAt + 60_000, 'new hello'));
    const back = dbMod.getCachedMessage(DEVICE, CHAT3, 'm-new', CONN_A);
    assert.ok(back, 'the new message must be cached');
    assert.equal(back.content, 'new hello');
    assert.equal(countChatRows('conversation_notes', CHAT3), 0);
    assert.equal(countChatRows('note_edit_history', CHAT3), 0);
    assert.equal(countChatRows('chat_close_ratings', CHAT3), 0);
    assert.equal(countChatRows('pending_away_replies', CHAT3), 0);
    assert.equal(countChatRows('away_reply_log', CHAT3), 0);
    assert.equal(countChatRows('call_auto_reject_logs', CHAT3), 0);
  });

  it('a late MESSAGE_EDITED does not resurrect the chat; a new edit after re-creation does apply', () => {
    const deletedAt = 1_700_000_500_000;
    seedChat(CHAT5, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT5, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT5), 0, `${table} must be empty after the delete`);
    }

    const editEvent = (messageId: string, timestampMs: number, content: string) => ({
      code: 'MESSAGE_EDITED',
      message: '',
      result: {
        original_message_id: messageId,
        chat_id: CHAT5,
        from: '201000000099@s.whatsapp.net',
        sender_display_name: 'عميل',
        content,
        timestamp: new Date(timestampMs).toISOString(),
        is_from_me: false,
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });

    // Late edit: the edit predates the deletion — it must be dropped
    // before the upsert (no cached message) and before the lifecycle
    // event (no 'message_edited' row).
    syncMod.handleUpstreamGowaEvent(DEVICE, editEvent('m-late-edit', deletedAt - 1_000, 'نص معدّل متأخر'));
    assert.equal(dbMod.getCachedMessage(DEVICE, CHAT5, 'm-late-edit', CONN_A), null);
    assert.equal(countChatRows('cached_messages', CHAT5), 0);
    assert.equal(countChatRows('chat_lifecycle_events', CHAT5), 0);
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT5), 'the tombstone must survive the late edit');

    // Genuinely new message brings the chat back, then a genuinely new
    // edit of it applies — the guard must not block post-deletion edits.
    syncMod.handleUpstreamGowaEvent(DEVICE, {
      code: 'MESSAGE_RECEIVED',
      message: '',
      result: {
        id: 'm-new-5',
        chat_jid: CHAT5,
        sender_jid: '201000000099@s.whatsapp.net',
        content: 'النص الأصلي',
        timestamp: new Date(deletedAt + 60_000).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });
    assert.ok(dbMod.getCachedMessage(DEVICE, CHAT5, 'm-new-5', CONN_A), 'the new message must be cached');
    syncMod.handleUpstreamGowaEvent(DEVICE, editEvent('m-new-5', deletedAt + 120_000, 'النص المعدّل'));
    const edited = dbMod.getCachedMessage(DEVICE, CHAT5, 'm-new-5', CONN_A);
    assert.ok(edited, 'the edited message must still be cached');
    assert.equal(edited.content, 'النص المعدّل');
    assert.equal(countChatRows('chat_lifecycle_events', CHAT5), 1, 'the new edit must record one lifecycle event');
  });

  it('a late MESSAGE_REVOKED does not resurrect the chat with a revoked stub', () => {
    const deletedAt = 1_700_000_600_000;
    seedChat(CHAT6, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT6, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT6), 0, `${table} must be empty after the delete`);
    }

    // Late revoke: the revoke predates the deletion. The UPDATE hits no
    // row, so without the guard the fallback upsert would recreate the
    // message as a revoked stub.
    syncMod.handleUpstreamGowaEvent(DEVICE, {
      code: 'MESSAGE_REVOKED',
      message: '',
      result: {
        revoked_message_id: 'm-late-revoked',
        chat_jid: CHAT6,
        sender_jid: '201000000099@s.whatsapp.net',
        timestamp: new Date(deletedAt - 1_000).toISOString(),
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });
    assert.equal(dbMod.getCachedMessage(DEVICE, CHAT6, 'm-late-revoked', CONN_A), null);
    assert.equal(countChatRows('cached_messages', CHAT6), 0);
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT6), 'the tombstone must survive the late revoke');
  });

  it('a timestamp-less MESSAGE_REVOKED does not resurrect the chat', () => {
    const deletedAt = 1_700_000_800_000;
    seedChat(CHAT8, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT8, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT8), 0, `${table} must be empty after the delete`);
    }

    // No timestamp / revoked_at anywhere in the payload: the gateway
    // sometimes delivers a revoke without one. An unparseable timestamp
    // cannot prove the revoke is newer than the deletion, so it is
    // treated as late — it must NOT be stamped "now" past the guard
    // (that always passes, and the fallback upsert then recreates the
    // chat as a revoked stub).
    syncMod.handleUpstreamGowaEvent(DEVICE, {
      code: 'MESSAGE_REVOKED',
      message: '',
      result: {
        revoked_message_id: 'm-no-timestamp-revoked',
        chat_jid: CHAT8,
        sender_jid: '201000000099@s.whatsapp.net',
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });
    assert.equal(dbMod.getCachedMessage(DEVICE, CHAT8, 'm-no-timestamp-revoked', CONN_A), null);
    assert.equal(countChatRows('cached_messages', CHAT8), 0);
    assert.equal(countChatRows('chat_sync_state', CHAT8), 0);
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT8), 'the tombstone must survive the timestamp-less revoke');
  });

  it('markCachedMessageRevoked without revokedAt does not resurrect the chat', () => {
    const deletedAt = 1_700_000_850_000;
    seedChat(CHAT10, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT10, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT10), 0, `${table} must be empty after the delete`);
    }

    // The self-revoke API path passes no revokedAt at all — the repo
    // default must not be applied before the tombstone guard, or the
    // same "now" stamp resurrects the chat from here too.
    dbMod.markCachedMessageRevoked(DEVICE, 'm-ghost', {
      chatJid: CHAT10,
      revokedBy: 'me',
      connectionId: CONN_A,
    });
    assert.equal(countChatRows('cached_messages', CHAT10), 0);
    assert.equal(countChatRows('chat_sync_state', CHAT10), 0);
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT10), 'the tombstone must survive the timestamp-less revoke');
  });

  it('a timestamp-less self-revoke still revokes a live chat (now fills in after the guard)', () => {
    const seedMs = 1_700_000_950_000;
    seedChat(CHAT9, seedMs);
    const beforeMs = Date.now();
    dbMod.markCachedMessageRevoked(DEVICE, `m-old-${seedMs}`, {
      chatJid: CHAT9,
      revokedBy: 'me',
      connectionId: CONN_A,
    });
    const msg = dbMod.getCachedMessage(DEVICE, CHAT9, `m-old-${seedMs}`, CONN_A);
    assert.ok(msg, 'the live message must still be cached');
    assert.equal(msg.is_revoked, true, 'the live message must be marked revoked');
    assert.ok(msg.revoked_at, 'the revoke must carry a timestamp');
    const revokedMs = Date.parse(msg.revoked_at);
    assert.ok(
      Number.isFinite(revokedMs) && revokedMs >= beforeMs - 1_000 && revokedMs <= Date.now() + 1_000,
      `revoked_at must default to now after the guard (got ${msg.revoked_at})`,
    );
  });

  it('a self-revoke via the API on a deleted chat writes nothing (no lifecycle event)', async () => {
    const deletedAt = 1_700_001_000_000;
    seedChat(CHAT13, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT13, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT13), 0, `${table} must be empty after the delete`);
    }

    // The tombstone guard in markCachedMessageRevoked already drops
    // the cache write, but revokeMessage still recorded a
    // 'message_revoked' lifecycle event after it — one row in
    // chat_lifecycle_events, breaking the "tables stay zero" invariant
    // after a delete. The self-revoke happens "now" by definition,
    // i.e. after the deletion, so the bare tombstone is enough to drop it.
    await sendMod.revokeMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT13,
      messageId: 'm-ghost-13',
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      connectionId: CONN_A,
    });
    assert.ok(revokeCalls.includes('m-ghost-13'), 'the gateway revoke must still have been called');
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT13), 0, `${table} must stay empty after the self-revoke`);
    }
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT13), 'the tombstone must survive the self-revoke');
  });

  it('a self-revoke via the API on a live chat still records the lifecycle event and revokes the message', async () => {
    const seedMs = 1_700_001_100_000;
    seedChat(CHAT14, seedMs);
    await sendMod.revokeMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT14,
      messageId: `m-old-${seedMs}`,
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      connectionId: CONN_A,
    });
    assert.ok(revokeCalls.includes(`m-old-${seedMs}`), 'the gateway revoke must have been called');
    const msg = dbMod.getCachedMessage(DEVICE, CHAT14, `m-old-${seedMs}`, CONN_A);
    assert.ok(msg, 'the live message must still be cached');
    assert.equal(msg.is_revoked, true, 'the live message must be marked revoked');
    const revokedEvents = dbMod.db
      .prepare(
        `SELECT COUNT(*) AS n FROM chat_lifecycle_events
         WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND event_type = 'message_revoked'`,
      )
      .get(CONN_A, DEVICE, CHAT14) as {n: number};
    assert.equal(Number(revokedEvents.n), 1, 'the live revoke must record one message_revoked event');
  });

  it('opening a deleted chat does not recreate chat_sync_state (fetch)', async () => {
    const deletedAt = 1_700_000_900_000;
    seedChat(CHAT11, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT11, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT11), 0, `${table} must be empty after the delete`);
    }

    // The gateway still serves the pre-deletion snapshot (liveTotal 1,
    // last_message_time before the deletion) — a stale tab refetching
    // the chat, or a direct fetch by JID. The merge filters the stale
    // messages, but presence must not recreate the sync row.
    const preDeleteMs = deletedAt - 1_000;
    mockChats.set(CHAT11, {
      lastMessageMs: preDeleteMs,
      messages: [
        {
          id: 'm-pre-delete-fetch',
          chat_jid: CHAT11,
          sender_jid: '201000000099@s.whatsapp.net',
          sender_display_name: 'عميل',
          content: 'قبل الحذف',
          timestamp: new Date(preDeleteMs).toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
          reactions: [],
        },
      ],
    });
    const result = await fetchMod.fetchChatMessages({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT11,
      limit: 40,
      offset: 0,
      search: '',
      mediaOnly: false,
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      connectionId: CONN_A,
    });
    assert.deepEqual(result.data, [], 'the pre-deletion snapshot must merge to nothing');
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT11), 0, `${table} must stay empty after opening the deleted chat`);
    }
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT11), 'the tombstone must survive the open');

    // Control: opening a live chat still records presence.
    const liveMs = deletedAt + 60_000;
    mockChats.set(CHAT12, {
      lastMessageMs: liveMs,
      messages: [
        {
          id: 'm-live-fetch',
          chat_jid: CHAT12,
          sender_jid: '201000000099@s.whatsapp.net',
          sender_display_name: 'عميل',
          content: 'مرحبا',
          timestamp: new Date(liveMs).toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
          reactions: [],
        },
      ],
    });
    const liveResult = await fetchMod.fetchChatMessages({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT12,
      limit: 40,
      offset: 0,
      search: '',
      mediaOnly: false,
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      connectionId: CONN_A,
    });
    assert.equal((liveResult.data as Array<unknown>).length, 1, 'the live message must be returned');
    const syncRow = dbMod.db
      .prepare(
        'SELECT has_messages AS h FROM chat_sync_state WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
      )
      .get(CONN_A, DEVICE, CHAT12) as {h: number} | undefined;
    assert.ok(syncRow, 'a live chat must get a sync row');
    assert.equal(syncRow.h, 1, 'the live chat must be marked as having messages');
  });

  it('a late MESSAGE_REACTION does not resurrect the chat', () => {
    const deletedAt = 1_700_000_700_000;
    seedChat(CHAT7, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT7, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT7), 0, `${table} must be empty after the delete`);
    }

    // Late reaction: its timestamp predates the deletion — it must be
    // dropped before anything is written to message_reaction_changes.
    const dropped = reactionsMod.recordMessageReaction(
      DEVICE,
      CHAT7,
      'm-late-reaction',
      {
        emoji: '👍',
        sender_jid: 'actor@s.whatsapp.net',
        is_from_me: false,
        timestamp: new Date(deletedAt - 1_000).toISOString(),
      },
      CONN_A,
    );
    assert.equal(dropped, null, 'a late reaction must be dropped');
    assert.equal(countChatRows('message_reaction_changes', CHAT7), 0);
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT7), 'the tombstone must survive the late reaction');

    // A genuinely new reaction (after the deletion) is recorded.
    const kept = reactionsMod.recordMessageReaction(
      DEVICE,
      CHAT7,
      'm-new-reaction',
      {
        emoji: '❤️',
        sender_jid: 'actor@s.whatsapp.net',
        is_from_me: false,
        timestamp: new Date(deletedAt + 60_000).toISOString(),
      },
      CONN_A,
    );
    assert.ok(kept, 'a new reaction must be recorded');
    assert.equal(countChatRows('message_reaction_changes', CHAT7), 1);
  });

  it('deleting twice updates the tombstone instead of failing', () => {
    const first = 1_700_000_300_000;
    const second = 1_700_000_400_000;
    seedChat(CHAT4, first - 60_000);
    dbMod.deleteChatInDb(DEVICE, CHAT4, first, CONN_A, {userId: adminId, userName: 'Admin'});
    dbMod.deleteChatInDb(DEVICE, CHAT4, second, CONN_A, {userId: agentId, userName: 'Agent'});
    const tombstone = dbMod.getDeletedChat(CONN_A, DEVICE, CHAT4);
    assert.ok(tombstone);
    assert.equal(tombstone.deleted_at_ms, second);
    assert.equal(tombstone.deleted_by_user_id, agentId);
    assert.equal(tombstone.deleted_by_name, 'Agent');
  });

  // -- Fix 1 (re-review round 3): a late inbound message must not
  // schedule an away reply for a deleted chat. The message itself is
  // already dropped by handleUpstreamGowaEvent, but the relay treats
  // that `null` as "not consumed" and the away-reply hook then writes
  // pending_away_replies + away_reply_log for the deleted chat — and
  // the timer would later send into cached_messages. The hook must
  // see the event timestamp and drop late events before any write.
  // The relay path below is the real distributor (GowaWsBridge with
  // the server.ts onUpstreamEvent wiring), not the hook alone.
  function enableAwayReplyOutsideHours(): void {
    // Real "now" (Date.now, used by the relay hook) must be outside
    // hours: a single 1-minute window on *tomorrow's* Riyadh day can
    // never contain now.
    const local = new Date(Date.now() + 180 * 60_000);
    const tomorrowDay = (local.getUTCDay() + 1) % 7;
    dbMod.upsertBusinessHoursSettings(
      DEVICE,
      {
        enabled: true,
        utc_offset_min: 180,
        away_messages: [DEFAULT_AWAY_MESSAGE],
        min_delay_min: 2,
        max_delay_min: 5,
        windows: [{days: [tomorrowDay], start_time: '00:00', end_time: '00:01'}],
      },
      CONN_A,
    );
  }

  function relayInboundMessage(chatJid: string, id: string, timestampMs: number): void {
    bridge.relayScopedEvent(
      DEVICE,
      {
        code: 'MESSAGE_RECEIVED',
        message: '',
        result: {
          id,
          chat_jid: chatJid,
          sender_jid: '201000000099@s.whatsapp.net',
          content: 'مرحبا',
          timestamp: new Date(timestampMs).toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
        device_id: DEVICE,
        connection_id: CONN_A,
      } as never,
      CONN_A,
    );
  }

  function clearAwayReplyState(chatJid: string): void {
    for (const row of dbMod.listPendingAwayReplies()) {
      if (row.jid === chatJid) dbMod.deletePendingAwayReply(row.id);
    }
    businessHoursMod.shutdownBusinessHoursTimers();
    dbMod.db
      .prepare('DELETE FROM away_reply_log WHERE connection_id = ? AND device_id = ? AND jid = ?')
      .run(CONN_A, DEVICE, chatJid);
  }

  it('a late inbound message via the relay schedules no away reply for a deleted chat', async () => {
    const deletedAt = 1_700_001_200_000;
    seedChat(CHAT15, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT15, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT15), 0, `${table} must be empty after the delete`);
    }
    enableAwayReplyOutsideHours();
    try {
      relayInboundMessage(CHAT15, 'm-late-away', deletedAt - 1_000);
      await sleep(200);
      assert.equal(countChatRows('cached_messages', CHAT15), 0, 'the late message must stay dropped');
      assert.equal(countChatRows('pending_away_replies', CHAT15), 0, 'no pending away reply may be claimed');
      assert.equal(countChatRows('away_reply_log', CHAT15), 0, 'no away-reply log row may be written');
      assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT15), 'the tombstone must survive the late message');
    } finally {
      clearAwayReplyState(CHAT15);
    }
  });

  it('a genuinely new message after the deletion still schedules the away reply (by design)', async () => {
    const deletedAt = 1_700_001_300_000;
    seedChat(CHAT16, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT16, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    enableAwayReplyOutsideHours();
    try {
      relayInboundMessage(CHAT16, 'm-new-away', deletedAt + 60_000);
      await sleep(200);
      assert.ok(
        dbMod.getCachedMessage(DEVICE, CHAT16, 'm-new-away', CONN_A),
        'the new message must be cached',
      );
      assert.equal(countChatRows('pending_away_replies', CHAT16), 1, 'the new message must schedule one reply');
      assert.equal(countChatRows('away_reply_log', CHAT16), 1, 'the new message must reserve the cooldown');
    } finally {
      clearAwayReplyState(CHAT16);
    }
  });

  it('the away reply still schedules for a live chat (second control)', async () => {
    enableAwayReplyOutsideHours();
    try {
      relayInboundMessage(CHAT19, 'm-live-away', Date.now());
      await sleep(200);
      assert.equal(countChatRows('pending_away_replies', CHAT19), 1, 'a live chat must schedule one reply');
      assert.equal(countChatRows('away_reply_log', CHAT19), 1, 'a live chat must reserve the cooldown');
    } finally {
      clearAwayReplyState(CHAT19);
    }
  });

  // -- Fix 2 (re-review round 3): an incoming call offer from a deleted
  // chat must not write anything locally. Call offers are dispatched
  // before any tombstone check, and handleIncomingCallOffer inserts
  // the pending log row first — then the gateway reject, the reply
  // message (cached) and the completed log follow. Design decision
  // (coordinator): the gateway /call/reject STILL fires — the call is
  // live now and the device's auto-reject policy still applies; only
  // the local recording is dropped (log row, reply message, broadcast).
  it('an incoming call offer from a deleted chat writes nothing locally but still rejects on the gateway', async () => {
    const deletedAt = 1_700_001_400_000;
    seedChat(CHAT17, deletedAt - 3_600_000);
    dbMod.deleteChatInDb(DEVICE, CHAT17, deletedAt, CONN_A, {userId: adminId, userName: 'Admin'});
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT17), 0, `${table} must be empty after the delete`);
    }
    const rejectsBefore = callRejectCalls.length;
    const sendsBefore = sendMessageCalls.length;
    syncMod.handleUpstreamGowaEvent(DEVICE, {
      code: 'CALL.OFFER',
      message: '',
      result: {
        call_id: 'call-deleted-17',
        caller_jid: CHAT17,
        sender_jid: CHAT17,
        is_from_me: false,
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });
    await sleep(200);
    for (const table of CHAT_TABLES) {
      assert.equal(countChatRows(table, CHAT17), 0, `${table} must stay empty after the call offer`);
    }
    assert.ok(dbMod.getDeletedChat(CONN_A, DEVICE, CHAT17), 'the tombstone must survive the call offer');
    assert.equal(callRejectCalls.length, rejectsBefore + 1, 'the gateway /call/reject must still fire');
    assert.equal(sendMessageCalls.length, sendsBefore, 'no reply message may be sent for a deleted chat');
  });

  it('an incoming call offer on a live chat is still rejected and recorded (control)', async () => {
    const rejectsBefore = callRejectCalls.length;
    const sendsBefore = sendMessageCalls.length;
    syncMod.handleUpstreamGowaEvent(DEVICE, {
      code: 'CALL.OFFER',
      message: '',
      result: {
        call_id: 'call-live-18',
        caller_jid: CHAT18,
        sender_jid: CHAT18,
        is_from_me: false,
      },
      device_id: DEVICE,
      connection_id: CONN_A,
    });
    await sleep(200);
    assert.equal(callRejectCalls.length, rejectsBefore + 1, 'the gateway /call/reject must fire');
    assert.equal(sendMessageCalls.length, sendsBefore + 1, 'the reply message must be sent');
    assert.equal(countChatRows('call_auto_reject_logs', CHAT18), 1, 'the rejection must be logged');
    assert.equal(countChatRows('cached_messages', CHAT18), 1, 'the reply must be cached');
  });
});
