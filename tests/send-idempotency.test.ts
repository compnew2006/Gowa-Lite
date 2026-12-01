import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import type {IncomingMessage, ServerResponse} from 'node:http';
import type {PublicUser} from '../server/db.ts';

/**
 * Task 0.4 (R1) — send idempotency.
 *
 * - The same idempotency key twice sends once: the second call returns
 *   the stored result without a second gateway call.
 * - A key the client never sent gets a fresh server-side key per
 *   request (no dedup across key-less retries — the key is what dedups).
 * - A timed-out send leaves the key 'unknown': a retry with the same
 *   key does NOT resend and returns the unknown result ("verify",
 *   not a false success).
 * - A failed (gateway-rejected) send stays retryable: the same key
 *   re-attempts the gateway call.
 * - Two concurrent sends with the same key: one sends, the other gets
 *   409 (the first is still in flight).
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-send-idempotency-'));
const dbPath = path.join(tmpDir, 'idempotency.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT = '201000000001@s.whatsapp.net';
const DEVICE = 'd1';
const KEY_A = '11111111-1111-4111-8111-111111111111';
const KEY_B = '22222222-2222-4222-8222-222222222222';
const KEY_C = '33333333-3333-4333-8333-333333333333';
const KEY_D = '44444444-4444-4444-8444-444444444444';
const KEY_E = '55555555-5555-4555-8555-555555555555';
const KEY_F = '66666666-6666-4666-8666-666666666666';

type MockMode = 'ok' | 'hang' | 'fail' | 'slow' | '504';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('send-idempotency', () => {
  let dbMod: typeof import('../server/db.ts');
  let sendMod: typeof import('../server/services/inbox-message-send.ts');
  let mockServer: Server;
  let mockUrl: string;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let adminUser: PublicUser;
  let connId: string;

  let mode: MockMode = 'ok';
  let sendCalls = 0;
  let mediaCalls = 0;
  let messageSeq = 0;
  const hangingResponses: ServerResponse[] = [];

  function mockHandler(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === `/devices/${DEVICE}/status`) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', results: {is_logged_in: true, id: DEVICE}}));
      return;
    }
    // Media asset backing a forwarded media message (fallback URL).
    if (req.method === 'GET' && url.pathname === '/asset.png') {
      const bytes = Buffer.from('fake-png-bytes');
      res.writeHead(200, {'Content-Type': 'image/png', 'Content-Length': bytes.length});
      res.end(bytes);
      return;
    }
    if (
      req.method === 'POST' &&
      (url.pathname === '/send/image' ||
        url.pathname === '/send/video' ||
        url.pathname === '/send/audio' ||
        url.pathname === '/send/file')
    ) {
      mediaCalls += 1;
      // Drain the multipart body, then answer.
      req.resume();
      req.on('end', () => {
        messageSeq += 1;
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(
          JSON.stringify({code: 'SUCCESS', results: {message_id: `media-${messageSeq}`, status: 'sent'}}),
        );
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/send/message') {
      sendCalls += 1;
      if (mode === '504') {
        res.writeHead(504, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({code: 'GATEWAY_TIMEOUT', message: 'Gateway Timeout'}));
        return;
      }
      if (mode === 'hang') {
        hangingResponses.push(res);
        return; // Never answer: the caller must time out.
      }
      if (mode === 'fail') {
        res.writeHead(500, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({code: 'GATEWAY_ERROR', message: 'boom'}));
        return;
      }
      if (mode === 'slow') {
        setTimeout(() => {
          messageSeq += 1;
          res.writeHead(200, {'Content-Type': 'application/json'});
          res.end(
            JSON.stringify({code: 'SUCCESS', results: {message_id: `msg-${messageSeq}`, status: 'sent'}}),
          );
        }, 300);
        return;
      }
      messageSeq += 1;
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(
        JSON.stringify({code: 'SUCCESS', results: {message_id: `msg-${messageSeq}`, status: 'sent'}}),
      );
      return;
    }
    res.writeHead(404, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no mock route'}));
  }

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

  function rowForKey(key: string): {status: string; result_json: string | null} | undefined {
    return dbMod.db
      .prepare('SELECT status, result_json FROM sent_message_idempotency WHERE idempotency_key = ?')
      .get(key) as {status: string; result_json: string | null} | undefined;
  }

  before(async () => {
    mockServer = createServer(mockHandler);
    const mockPort = await listen(mockServer);
    mockUrl = `http://127.0.0.1:${mockPort}`;

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    sendMod = await import('../server/services/inbox-message-send.ts');
    const messageRoutes = await import('../server/routes/inbox-messages.ts');

    const admin = dbMod.createUser({
      username: 'idemadmin',
      display_name: 'Idempotency Admin',
      role: 'admin',
      password: 'x'.repeat(12),
    });
    adminUser = dbMod.getUserById(admin.id)!;
    adminToken = dbMod.createSession(admin.id);

    connId = dbMod.createGowaConnection({name: 'Gateway A', url: mockUrl}).id;
    dbMod.setAccountAlias(DEVICE, 'Line A', connId);

    const app = express();
    app.use(express.json());
    const router = express.Router();
    messageRoutes.registerInboxMessageRoutes(
      router,
      {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
    );
    app.use(router);
    httpServer = createServer(app);
    const port = await listen(httpServer);
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    for (const res of hangingResponses) {
      try {
        res.destroy();
      } catch {
        // Already closed.
      }
    }
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('same-key-twice-sends-once: the second call replays the stored result without a gateway call', async () => {
    mode = 'ok';
    const before = sendCalls;
    const first = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'hello once', idempotency_key: KEY_A},
      adminToken,
    );
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const firstResults = first.json.results as {message_id: string; status: string};
    assert.equal(firstResults.status, 'sent');
    assert.ok(firstResults.message_id);

    const second = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'hello once', idempotency_key: KEY_A},
      adminToken,
    );
    assert.equal(second.status, 200, JSON.stringify(second.json));
    const secondResults = second.json.results as {message_id: string; status: string};
    assert.equal(secondResults.message_id, firstResults.message_id);
    assert.equal(secondResults.status, 'sent');
    assert.equal(sendCalls - before, 1, 'the gateway must see exactly one send');
    assert.equal(rowForKey(KEY_A)?.status, 'sent');
  });

  it('retry-without-key-sends-again: no key means no dedup', async () => {
    mode = 'ok';
    const before = sendCalls;
    const first = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'no key one'},
      adminToken,
    );
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const second = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'no key one'},
      adminToken,
    );
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(sendCalls - before, 2, 'two key-less sends are two gateway calls');
  });

  it('timeout-then-retry-does-not-resend: a timed-out send stays unknown and is never resent', async () => {
    mode = 'hang';
    const before = sendCalls;
    // The production timeout is 15 s; timeoutMs injects the same code
    // path with a short deadline so the test does not wait 15 s.
    // F-NEW-1 — the timed-out call RETURNS `unknown` now (it used to
    // throw): the route answers SEND_STATUS_UNKNOWN (HTTP 200), not a
    // 502, so the client shows "verify in the chat" instead of a
    // generic error that invited a fresh-key repress.
    const first = await sendMod.sendTextMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT,
      message: 'hangs once',
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      idempotencyKey: KEY_B,
      timeoutMs: 150,
    });
    assert.equal(first?.status, 'unknown');
    assert.equal(first?.message_id, null);
    assert.equal(rowForKey(KEY_B)?.status, 'unknown');
    assert.equal(sendCalls - before, 1);

    const replay = await sendMod.sendTextMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT,
      message: 'hangs once',
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      idempotencyKey: KEY_B,
      timeoutMs: 150,
    });
    assert.equal(replay?.status, 'unknown');
    assert.equal(sendCalls - before, 1, 'the retry must not call the gateway again');

    // The route reports the unknown replay as SEND_STATUS_UNKNOWN, not
    // a false success.
    const viaRoute = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'hangs once', idempotency_key: KEY_B},
      adminToken,
    );
    assert.equal(viaRoute.status, 200, JSON.stringify(viaRoute.json));
    assert.equal(viaRoute.json.code, 'SEND_STATUS_UNKNOWN');
    assert.equal((viaRoute.json.results as {status: string}).status, 'unknown');
    assert.equal(sendCalls - before, 1, 'the route retry must not call the gateway again');
  });

  it('failed-send-can-retry: a gateway-rejected send re-attempts under the same key', async () => {
    mode = 'fail';
    const before = sendCalls;
    const failed = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'fails first', idempotency_key: KEY_C},
      adminToken,
    );
    assert.equal(failed.status, 502, JSON.stringify(failed.json));
    assert.equal(rowForKey(KEY_C)?.status, 'failed');

    mode = 'ok';
    const retried = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'fails first', idempotency_key: KEY_C},
      adminToken,
    );
    assert.equal(retried.status, 200, JSON.stringify(retried.json));
    assert.equal((retried.json.results as {status: string}).status, 'sent');
    assert.equal(sendCalls - before, 2, 'the failed key re-attempts the gateway once');
    assert.equal(rowForKey(KEY_C)?.status, 'sent');
  });

  it('concurrent-same-key: one sends, the other gets 409, gateway sees one call', async () => {
    mode = 'slow';
    const before = sendCalls;
    const stub = {broadcast: () => {}, getDeviceOwnJid: () => ''} as never;
    const params = {
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT,
      message: 'racing send',
      wsBridge: stub,
      idempotencyKey: KEY_D,
      timeoutMs: 5_000,
    };
    const [a, b] = await Promise.allSettled([
      sendMod.sendTextMessage(params),
      sendMod.sendTextMessage(params),
    ]);
    const fulfilled = [a, b].filter((r) => r.status === 'fulfilled');
    const rejected = [a, b].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    const err = (rejected[0] as PromiseRejectedResult).reason as {status?: number; code?: string};
    assert.equal(err.status, 409);
    assert.equal(err.code, 'SEND_ALREADY_IN_PROGRESS');
    assert.equal(sendCalls - before, 1, 'the gateway must see exactly one send');
    assert.equal(rowForKey(KEY_D)?.status, 'sent');
  });

  it('timeout-504-then-retry-does-not-resend: a simulated 504 is a timeout (unknown), never a rejection', async () => {
    mode = '504';
    const before = sendCalls;
    // A 504 through the Cloudflare tunnel is the realistic timeout:
    // the dedicated timeout signal (not a message match) must mark it
    // unknown, and the retry must not resend. F-NEW-1 — the call
    // RETURNS `unknown` now instead of throwing GOWA_UNREACHABLE.
    const first = await sendMod.sendTextMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT,
      message: '504 once',
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      idempotencyKey: '77777777-7777-4777-8777-777777777777',
      timeoutMs: 5_000,
    });
    assert.equal(first?.status, 'unknown');
    assert.equal(first?.message_id, null);
    assert.equal(rowForKey('77777777-7777-4777-8777-777777777777')?.status, 'unknown');
    assert.equal(sendCalls - before, 1);

    const replay = await sendMod.sendTextMessage({
      user: adminUser,
      deviceId: DEVICE,
      chatJid: CHAT,
      message: '504 once',
      wsBridge: {broadcast: () => {}, getDeviceOwnJid: () => ''} as never,
      idempotencyKey: '77777777-7777-4777-8777-777777777777',
      timeoutMs: 5_000,
    });
    assert.equal(replay?.status, 'unknown');
    assert.equal(sendCalls - before, 1, 'the 504 retry must not call the gateway again');
  });

  it('media-same-key-twice-sends-once: a double media press dedups under one key', async () => {
    mode = 'ok';
    const key = '88888888-8888-4888-8888-888888888888';
    const before = mediaCalls;
    const sendOnce = async () => {
      const form = new FormData();
      form.append('file', new File([Buffer.from('fake-png-bytes')], 'pic.png', {type: 'image/png'}));
      form.append('caption', 'look');
      form.append('idempotency_key', key);
      const res = await fetch(
        `${base}/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send-media`,
        {method: 'POST', headers: {Authorization: `Bearer ${adminToken}`}, body: form},
      );
      const json = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 200, JSON.stringify(json));
      return json;
    };
    const first = await sendOnce();
    const firstId = (first.results as {message_id: string}).message_id;
    assert.ok(firstId);
    const second = await sendOnce();
    assert.equal((second.results as {message_id: string}).message_id, firstId);
    assert.equal(mediaCalls - before, 1, 'the gateway must see exactly one media send');
  });

  it('forward-media-same-key-twice-sends-once: a double media forward dedups under one key', async () => {
    mode = 'ok';
    // Seed a cached media message whose file is fetchable from the mock
    // gateway (fallback URL, not an mmg link).
    const seeded = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'seed', idempotency_key: '99999999-9999-4999-8999-999999999999'},
      adminToken,
    );
    assert.equal(seeded.status, 200, JSON.stringify(seeded.json));
    const messageId = (seeded.json.results as {message_id: string}).message_id;
    dbMod.upsertCachedMessages(DEVICE, CHAT, [
      {
        id: messageId,
        chat_jid: CHAT,
        sender_jid: 'me',
        content: 'photo',
        timestamp: new Date().toISOString(),
        is_from_me: true,
        media_type: 'image',
        filename: 'pic.png',
        url: `${mockUrl}/asset.png`,
        file_length: 14,
      },
    ], {connectionId: connId});

    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const before = mediaCalls;
    const target = '201000000002@s.whatsapp.net';
    const forwardOnce = async () =>
      api(
        `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/messages/${encodeURIComponent(messageId)}/forward`,
        'POST',
        {target_device_id: DEVICE, target_jid: target, idempotency_key: key},
        adminToken,
      );
    const first = await forwardOnce();
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.ok((first.json.results as {message_id?: string}).message_id);
    const second = await forwardOnce();
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(
      (second.json.results as {message_id?: string}).message_id,
      (first.json.results as {message_id?: string}).message_id,
    );
    assert.equal(mediaCalls - before, 1, 'the gateway must see exactly one media forward');
  });

  it('same-key-across-connections-conflicts: replaying a key on another connection is a 409, not the other send', async () => {
    const repo = await import('../server/db/idempotency-repo.ts');
    const connB = dbMod.createGowaConnection({name: 'Gateway B', url: mockUrl}).id;
    const key = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const metaA = {userId: adminUser.id, deviceId: DEVICE, chatJid: CHAT, connectionId: connId, kind: 'text' as const};
    assert.equal(repo.claimIdempotencyKey(key, metaA).outcome, 'claimed');
    repo.completeIdempotencyKey(key, 'sent', {message_id: 'msg-x', status: 'sent'});
    const cross = repo.claimIdempotencyKey(key, {...metaA, connectionId: connB});
    assert.equal(cross.outcome, 'conflict');
  });

  it('forward-text-same-key-twice-sends-once: the forward path dedups too', async () => {
    mode = 'ok';
    // Seed a source message to forward: send one first, then forward it.
    const sent = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'forward me', idempotency_key: KEY_E},
      adminToken,
    );
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const messageId = (sent.json.results as {message_id: string}).message_id;

    const before = sendCalls;
    const target = '201000000002@s.whatsapp.net';
    const first = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/messages/${encodeURIComponent(messageId)}/forward`,
      'POST',
      {target_device_id: DEVICE, target_jid: target, idempotency_key: KEY_F},
      adminToken,
    );
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const firstResults = first.json.results as {message_id: string; status: string};
    assert.ok(firstResults.message_id);

    const second = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/messages/${encodeURIComponent(messageId)}/forward`,
      'POST',
      {target_device_id: DEVICE, target_jid: target, idempotency_key: KEY_F},
      adminToken,
    );
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal((second.json.results as {message_id: string}).message_id, firstResults.message_id);
    assert.equal(sendCalls - before, 1, 'the gateway must see exactly one forward send');
  });
});
