import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import type {IncomingMessage, ServerResponse} from 'node:http';
import type {PublicUser} from '../server/db.ts';

/**
 * Task 3.7 (D8) — send and inbound cache steps are one transaction.
 *
 * Before this task the gateway call succeeded and then the cache steps
 * ran as separate transactions: if the read-mark failed after the
 * message was cached (or the watermark failed after the inbound
 * message was cached), the database kept a half-applied trace — a
 * sent message with no read mark, an inbound message with no
 * watermark. Now the cache steps after a successful gateway send
 * (upsert + read-mark) and the inbound steps (upsert + watermark +
 * lifecycle) each run in ONE immediate transaction: a failure
 * anywhere rolls back the rest. The gateway call itself stays
 * OUTSIDE the transaction — a network effect cannot be rolled back —
 * and a retry with the same idempotency key replays the gateway
 * result and re-runs the cache steps, healing the trace.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-send-atomicity-'));
const dbPath = path.join(tmpDir, 'atomicity.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE = 'd1';
const CHAT = '201000000001@s.whatsapp.net';
const CHAT2 = '201000000002@s.whatsapp.net';
const CHAT3 = '201000000003@s.whatsapp.net';
const KEY_TEXT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KEY_MEDIA = 'bbbbbbbb-2222-4222-8222-222222222222';
const KEY_FWD = 'cccccccc-3333-4333-8333-333333333333';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('send atomicity (D8)', () => {
  let dbMod: typeof import('../server/db.ts');
  let sendMod: typeof import('../server/services/inbox-message-send.ts');
  let syncMod: typeof import('../server/services/chat-sync.ts');
  let mockServer: Server;
  let mockUrl: string;
  let adminUser: PublicUser;
  let connId: string;
  let sendCalls = 0;
  let mediaCalls = 0;

  const wsBridge = {broadcast: () => {}} as never;

  function mockHandler(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === `/devices/${DEVICE}/status`) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', results: {is_logged_in: true, id: DEVICE}}));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/send/message') {
      sendCalls += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(
          JSON.stringify({code: 'SUCCESS', results: {message_id: `msg-${sendCalls}`, status: 'sent'}}),
        );
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/send/image') {
      mediaCalls += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(
          JSON.stringify({code: 'SUCCESS', results: {message_id: `media-${mediaCalls}`, status: 'sent'}}),
        );
      });
      return;
    }
    res.writeHead(404, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no mock route'}));
  }

  before(async () => {
    mockServer = createServer(mockHandler);
    mockUrl = `http://127.0.0.1:${await listen(mockServer)}`;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    sendMod = await import('../server/services/inbox-message-send.ts');
    syncMod = await import('../server/services/chat-sync.ts');
    // Connection first: createUser stamps bare device pairs to the first
    // enabled connection, and the FK (task 3.2) refuses '' pairs.
    connId = dbMod.createGowaConnection({name: 'Atomic GW', url: mockUrl}).id;
    const admin = dbMod.createUser({
      username: 'atomic_admin',
      display_name: 'Atomic Admin',
      role: 'admin',
      password: 'password-123',
      allowed_device_ids: [DEVICE],
    });
    adminUser = dbMod.getUserById(admin.id)!;
    dbMod.setAccountAlias(DEVICE, 'Line A', connId);
  });

  after(async () => {
    if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function cachedMessage(chatJid: string, id: string): unknown {
    return dbMod.getCachedMessage(DEVICE, chatJid, id, connId);
  }

  function readMark(chatJid: string): {last_read_seq: number} | undefined {
    return dbMod.db
      .prepare(
        'SELECT last_read_seq FROM user_chat_read_states WHERE connection_id = ? AND user_id = ? AND device_id = ? AND chat_jid = ?',
      )
      .get(connId, adminUser.id, DEVICE, chatJid) as {last_read_seq: number} | undefined;
  }

  function installMarkFailure(chatJid: string): void {
    dbMod.db.exec(`
      CREATE TRIGGER trg_fail_mark_insert
      BEFORE INSERT ON user_chat_read_states
      WHEN NEW.chat_jid = '${chatJid}'
      BEGIN SELECT RAISE(ABORT, 'injected mark failure'); END;
    `);
  }

  function dropMarkFailure(): void {
    dbMod.db.exec('DROP TRIGGER IF EXISTS trg_fail_mark_insert');
  }

  it('a failing read-mark rolls back the cached text message; a retry heals it', async () => {
    installMarkFailure(CHAT);
    try {
      await assert.rejects(
        sendMod.sendTextMessage({
          user: adminUser,
          deviceId: DEVICE,
          chatJid: CHAT,
          message: 'hello atomic',
          wsBridge,
          connectionId: connId,
          idempotencyKey: KEY_TEXT,
        }),
        /injected mark failure/,
      );
    } finally {
      dropMarkFailure();
    }
    // The gateway sent msg-1, but the cache trace must be gone entirely.
    assert.equal(cachedMessage(CHAT, 'msg-1'), null, 'no sent message without a cache trace');
    assert.equal(readMark(CHAT), undefined, 'no read mark without a message');
    // Retry with the SAME key: the gateway is NOT called again (replay),
    // and the cache steps re-run — the trace heals.
    const callsBefore = sendCalls;
    const replayed = await sendMod.sendTextMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT,
      message: 'hello atomic',
      wsBridge,
      connectionId: connId,
      idempotencyKey: KEY_TEXT,
    });
    assert.equal(replayed.message_id, 'msg-1');
    assert.equal(sendCalls, callsBefore, 'a replay must not re-send');
    assert.ok(cachedMessage(CHAT, 'msg-1'), 'the retry must cache the message');
    assert.ok(readMark(CHAT), 'the retry must mark the chat read');
  });

  it('a failing read-mark rolls back the cached media message', async () => {
    installMarkFailure(CHAT2);
    try {
      await assert.rejects(
        sendMod.sendMediaMessage({
          user: adminUser,
          deviceId: DEVICE,
          chatJid: CHAT2,
          fileBuffer: Buffer.from('fake-jpeg-bytes'),
          rawFilename: 'photo.jpg',
          rawMimeType: 'image/jpeg',
          caption: 'a photo',
          wsBridge,
          connectionId: connId,
          idempotencyKey: KEY_MEDIA,
        }),
        /injected mark failure/,
      );
    } finally {
      dropMarkFailure();
    }
    assert.equal(cachedMessage(CHAT2, 'media-1'), null, 'no sent media without a cache trace');
    assert.equal(readMark(CHAT2), undefined, 'no read mark without a message');
  });

  it('a failing read-mark rolls back the forwarded message', async () => {
    // Seed the source message to forward.
    dbMod.upsertCachedMessages(
      DEVICE,
      CHAT,
      [
        {
          id: 'src-1',
          chat_jid: CHAT,
          sender_jid: CHAT,
          content: 'to forward',
          timestamp: new Date().toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ],
      {connectionId: connId},
    );
    installMarkFailure(CHAT2);
    try {
      await assert.rejects(
        sendMod.forwardMessage({
          user: adminUser,
          sourceDeviceId: DEVICE,
          sourceChatJid: CHAT,
          messageId: 'src-1',
          body: {target_device_id: DEVICE, target_jid: CHAT2},
          wsBridge,
          sourceConnectionId: connId,
          targetConnectionId: connId,
          idempotencyKey: KEY_FWD,
        }),
        /injected mark failure/,
      );
    } finally {
      dropMarkFailure();
    }
    assert.equal(cachedMessage(CHAT2, 'msg-2'), null, 'no forwarded message without a cache trace');
    assert.equal(readMark(CHAT2), undefined, 'no read mark without a message');
  });

  it('a failing watermark rolls back the inbound message, its sync row and its lifecycle', () => {
    // Abort ONLY the watermark upsert: the cache upsert writes
    // last_message_ms = 0, the watermark writes the real timestamp.
    // Both the INSERT and the UPDATE path must fail (the cache upsert
    // creates the row first, so the watermark takes the UPDATE path).
    for (const event of ['INSERT', 'UPDATE'] as const) {
      dbMod.db.exec(`
        CREATE TRIGGER trg_fail_watermark_${event.toLowerCase()}
        BEFORE ${event} ON chat_sync_state
        WHEN NEW.chat_jid = '${CHAT3}' AND NEW.last_message_ms > 0
        BEGIN SELECT RAISE(ABORT, 'injected watermark failure'); END;
      `);
    }
    try {
      assert.throws(
        () =>
          syncMod.handleUpstreamGowaEvent(DEVICE, {
            code: 'MESSAGE_RECEIVED',
            message: '',
            result: {
              id: 'in-1',
              chat_jid: CHAT3,
              sender_jid: CHAT3,
              content: 'hello inbound',
              timestamp: new Date().toISOString(),
              is_from_me: false,
              media_type: '',
              filename: '',
              url: '',
              file_length: 0,
            },
            device_id: DEVICE,
            connection_id: connId,
          }),
        /injected watermark failure/,
      );
    } finally {
      dbMod.db.exec('DROP TRIGGER IF EXISTS trg_fail_watermark_insert');
      dbMod.db.exec('DROP TRIGGER IF EXISTS trg_fail_watermark_update');
    }
    assert.equal(cachedMessage(CHAT3, 'in-1'), null, 'no inbound message without a watermark');
    const syncRow = dbMod.db
      .prepare('SELECT COUNT(*) AS n FROM chat_sync_state WHERE connection_id = ? AND device_id = ? AND chat_jid = ?')
      .get(connId, DEVICE, CHAT3) as {n: number};
    assert.equal(Number(syncRow.n), 0, 'no sync row without the watermark');
    const assignRow = dbMod.db
      .prepare('SELECT COUNT(*) AS n FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?')
      .get(connId, DEVICE, CHAT3) as {n: number};
    assert.equal(Number(assignRow.n), 0, 'no lifecycle change without the watermark');
  });
});
