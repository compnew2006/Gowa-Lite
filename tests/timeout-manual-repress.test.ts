import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {
  forwardPressScope,
  getPressKey,
  mediaPressScope,
  releasePressKey,
  textPressScope,
} from '../src/features/chat/send-press-keys.ts';

/**
 * F-NEW-1 — the original R1 scenario (gateway timeout, then a manual
 * repress) still sent twice.
 *
 * The production path, end to end through the REAL client functions
 * against the REAL route and a hanging mock gateway:
 * - first press: the gateway never answers, the production deadline
 *   hits, and the client gets SEND_STATUS_UNKNOWN (HTTP 200) — never
 *   a 502 — with exactly one gateway call;
 * - second MANUAL press (the same draft, as the user re-presses after
 *   a timeout — the press key is retained per draft, not re-minted):
 *   the server replays the stored `unknown` without a second gateway
 *   call.
 *
 * Coverage choice: ONE file, three `it` blocks sharing one harness
 * (one mock gateway + one app server) — text, media, forward. A
 * separate file per kind would boot the same servers three times for
 * no extra signal; the per-kind assertions stay independent.
 *
 * Timing choice: the text send and the text forward use a LITERAL
 * hanging gateway with the production 15 s deadline. The media send
 * uses the 504 timeout signal instead of a literal hang: its
 * production deadline is 45 s, and the 504 exercises the identical
 * `timedOut` branch (`isGowaTimeoutError`) — a 45 s literal hang
 * would buy no extra signal.
 *
 * Only node/express/test modules are imported statically; server/client
 * modules are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH
 * is set. The press-key helper is pure (no DB, no imports with side
 * effects), so it is imported statically.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-timeout-repress-'));
const dbPath = path.join(tmpDir, 'timeout-repress.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT = '201000000001@s.whatsapp.net';
const TARGET_CHAT = '201000000002@s.whatsapp.net';
const DEVICE = 'd1';
const CONNECTION = 'conn-a';

type MockMode = 'ok' | 'hang' | '504';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('press keys (retained per draft)', () => {
  it('same draft twice reuses the key; a different draft mints a new one', () => {
    const scope = textPressScope(CONNECTION, DEVICE, CHAT, 'hello again', undefined);
    const first = getPressKey(scope);
    const second = getPressKey(scope);
    assert.equal(second, first, 'the manual repress must reuse the original press key');
    const other = getPressKey(textPressScope(CONNECTION, DEVICE, CHAT, 'different text', undefined));
    assert.notEqual(other, first, 'a different draft is a different send');
    const otherChat = getPressKey(textPressScope(CONNECTION, DEVICE, TARGET_CHAT, 'hello again', undefined));
    assert.notEqual(otherChat, first, 'the same text in another chat is a different send');
  });

  it('releasing after a confirmed send mints a fresh key for the same text', () => {
    const scope = textPressScope(CONNECTION, DEVICE, CHAT, 'send me twice', undefined);
    const first = getPressKey(scope);
    releasePressKey(scope);
    const second = getPressKey(scope);
    assert.notEqual(second, first, 'after a confirmed send the same text is a NEW send, not a replay');
  });

  it('media and forward scopes distinguish their drafts', () => {
    const file = {name: 'pic.png', size: 14, lastModified: 7};
    const mediaScope = mediaPressScope(CONNECTION, DEVICE, CHAT, file, 'look');
    const mediaKey = getPressKey(mediaScope);
    assert.equal(getPressKey(mediaScope), mediaKey);
    assert.notEqual(
      getPressKey(mediaPressScope(CONNECTION, DEVICE, CHAT, file, 'other caption')),
      mediaKey,
    );
    const forwardScope = forwardPressScope(DEVICE, CHAT, 'msg-1', DEVICE, TARGET_CHAT);
    const forwardKey = getPressKey(forwardScope);
    assert.equal(getPressKey(forwardScope), forwardKey);
    assert.notEqual(
      getPressKey(forwardPressScope(DEVICE, CHAT, 'msg-2', DEVICE, TARGET_CHAT)),
      forwardKey,
    );
  });
});

describe('timeout-then-manual-repress', () => {
  let dbMod: typeof import('../server/db.ts');
  let mockServer: Server;
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let sendUnifiedTextMessage: typeof import('../src/api/requests/chats.ts').sendUnifiedTextMessage;
  let sendUnifiedMediaMessage: typeof import('../src/api/requests/chats.ts').sendUnifiedMediaMessage;
  let forwardUnifiedMessage: typeof import('../src/api/requests/chats.ts').forwardUnifiedMessage;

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
    if (
      req.method === 'POST' &&
      (url.pathname === '/send/image' ||
        url.pathname === '/send/video' ||
        url.pathname === '/send/audio' ||
        url.pathname === '/send/file')
    ) {
      mediaCalls += 1;
      req.resume();
      req.on('end', () => {
        if (mode === 'hang') {
          hangingResponses.push(res);
          return; // Never answer.
        }
        if (mode === '504') {
          res.writeHead(504, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({code: 'GATEWAY_TIMEOUT', message: 'Gateway Timeout'}));
          return;
        }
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
    mockServer = createServer(mockHandler);
    const mockPort = await listen(mockServer);
    const mockUrl = `http://127.0.0.1:${mockPort}`;

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const messageRoutes = await import('../server/routes/inbox-messages.ts');
    const chatsApi = await import('../src/api/requests/chats.ts');
    sendUnifiedTextMessage = chatsApi.sendUnifiedTextMessage;
    sendUnifiedMediaMessage = chatsApi.sendUnifiedMediaMessage;
    forwardUnifiedMessage = chatsApi.forwardUnifiedMessage;
    const {http} = await import('../src/lib/http.ts');
    const {useAuthStore} = await import('../src/stores/auth.ts');

    const admin = dbMod.createUser({
      username: 'repressadmin',
      display_name: 'Timeout Repress Admin',
      role: 'admin',
      password: 'x'.repeat(12),
    });
    adminToken = dbMod.createSession(admin.id);

    const conn = dbMod.createGowaConnection({name: 'Gateway A', url: mockUrl});
    void conn;
    dbMod.setAccountAlias(DEVICE, 'Line A', dbMod.getFirstEnabledConnectionId()!);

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

    // Point the real client at the test server, with the admin token.
    http.defaults.baseURL = `${base}/api`;
    useAuthStore.setState({token: adminToken});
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

  it('text: hanging gateway then manual repress — first press is SEND_STATUS_UNKNOWN, second press sends nothing', async () => {
    mode = 'hang';
    const before = sendCalls;
    const scope = textPressScope(CONNECTION, DEVICE, CHAT, 'hangs then re-pressed', undefined);

    // First press, through the real client function: the production
    // 15 s deadline hits on a gateway that never answers.
    const first = await sendUnifiedTextMessage(DEVICE, CHAT, 'hangs then re-pressed', undefined, {
      idempotencyKey: getPressKey(scope),
    });
    assert.equal(first.status, 'unknown', 'the first timeout must resolve unknown, not throw');
    assert.equal(first.message_id, null);
    assert.equal(sendCalls - before, 1, 'the gateway must see exactly one send');

    // Second MANUAL press: the same draft, so the client reuses the
    // retained press key (getPressKey, not a fresh UUID) — the server
    // replays `unknown` without calling the gateway again. The raw
    // fetch also proves the envelope code is SEND_STATUS_UNKNOWN
    // (HTTP 200), not a 502.
    const second = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send`,
      'POST',
      {message: 'hangs then re-pressed', idempotency_key: getPressKey(scope)},
    );
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(second.json.code, 'SEND_STATUS_UNKNOWN');
    assert.equal((second.json.results as {status: string}).status, 'unknown');
    assert.equal(sendCalls - before, 1, 'the manual repress must not call the gateway again');
  });

  it('media: timed-out media then manual repress — first press is SEND_STATUS_UNKNOWN, second press sends nothing', async () => {
    mode = '504';
    const before = mediaCalls;
    const file = new File([Buffer.from('fake-png-bytes')], 'pic.png', {type: 'image/png'});
    const scope = mediaPressScope(CONNECTION, DEVICE, CHAT, file, 'look');
    const key = getPressKey(scope);

    const first = await sendUnifiedMediaMessage(DEVICE, CHAT, {file, caption: 'look', idempotencyKey: key});
    assert.equal(first.status, 'unknown', 'the first timeout must resolve unknown, not throw');
    assert.equal(first.message_id, null);
    assert.equal(mediaCalls - before, 1, 'the gateway must see exactly one media send');

    // Second MANUAL press: same file + caption, retained key.
    const form = new FormData();
    form.append('file', new File([Buffer.from('fake-png-bytes')], 'pic.png', {type: 'image/png'}));
    form.append('caption', 'look');
    form.append('idempotency_key', getPressKey(scope));
    const res = await fetch(
      `${base}/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/send-media`,
      {method: 'POST', headers: {Authorization: `Bearer ${adminToken}`}, body: form},
    );
    const json = (await res.json()) as Record<string, unknown>;
    assert.equal(res.status, 200, JSON.stringify(json));
    assert.equal(json.code, 'SEND_STATUS_UNKNOWN');
    assert.equal((json.results as {status: string}).status, 'unknown');
    assert.equal(mediaCalls - before, 1, 'the manual repress must not call the gateway again');
  });

  it('forward: hanging gateway then manual repress — first press is SEND_STATUS_UNKNOWN, second press sends nothing', async () => {
    mode = 'ok';
    const seeded = await sendUnifiedTextMessage(DEVICE, CHAT, 'forward me after hang', undefined, {
      idempotencyKey: getPressKey(textPressScope(CONNECTION, DEVICE, CHAT, 'forward me after hang', undefined)),
    });
    assert.ok(seeded.message_id);
    const messageId = seeded.message_id;

    mode = 'hang';
    const before = sendCalls;
    const scope = forwardPressScope(DEVICE, CHAT, messageId, DEVICE, TARGET_CHAT);

    const first = await forwardUnifiedMessage(DEVICE, CHAT, messageId, {
      target_device_id: DEVICE,
      target_jid: TARGET_CHAT,
      content: 'forward me after hang',
      idempotency_key: getPressKey(scope),
    });
    assert.equal(
      (first as {status?: string}).status,
      'unknown',
      'the first timeout must resolve unknown, not throw',
    );
    assert.equal(sendCalls - before, 1, 'the gateway must see exactly one forward send');

    // Second MANUAL press: same message + target, retained key.
    const second = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/messages/${encodeURIComponent(messageId)}/forward`,
      'POST',
      {target_device_id: DEVICE, target_jid: TARGET_CHAT, idempotency_key: getPressKey(scope)},
    );
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(second.json.code, 'SEND_STATUS_UNKNOWN');
    assert.equal((second.json.results as {status: string}).status, 'unknown');
    assert.equal(sendCalls - before, 1, 'the manual repress must not call the gateway again');
  });
});
