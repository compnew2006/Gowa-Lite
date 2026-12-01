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
 * Review fix 1 — client-side idempotency: one UUID per send press.
 *
 * The client (`sendUnifiedTextMessage`) sends the press's key as
 * `idempotency_key`; a double press with the SAME key must reach the
 * gateway exactly once. This test drives the real client request
 * function against the real route + a mock gateway (axios baseURL and
 * the auth token are pointed at the test servers).
 *
 * Only node/test modules are imported statically; server/client modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-client-double-press-'));
const dbPath = path.join(tmpDir, 'client-press.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT = '201000000001@s.whatsapp.net';
const DEVICE = 'd1';
const PRESS_KEY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('client-double-press', () => {
  let dbMod: typeof import('../server/db.ts');
  let mockServer: Server;
  let httpServer: Server;
  let adminToken: string;
  let sendUnifiedTextMessage: typeof import('../src/api/requests/chats.ts').sendUnifiedTextMessage;

  let sendCalls = 0;
  let messageSeq = 0;

  function mockHandler(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === `/devices/${DEVICE}/status`) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', results: {is_logged_in: true, id: DEVICE}}));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/send/message') {
      sendCalls += 1;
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

  before(async () => {
    mockServer = createServer(mockHandler);
    const mockPort = await listen(mockServer);
    const mockUrl = `http://127.0.0.1:${mockPort}`;

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const messageRoutes = await import('../server/routes/inbox-messages.ts');
    const chatsApi = await import('../src/api/requests/chats.ts');
    sendUnifiedTextMessage = chatsApi.sendUnifiedTextMessage;
    const {http} = await import('../src/lib/http.ts');
    const {useAuthStore} = await import('../src/stores/auth.ts');

    const admin = dbMod.createUser({
      username: 'pressadmin',
      display_name: 'Double Press Admin',
      role: 'admin',
      password: 'x'.repeat(12),
    });
    const adminUser = dbMod.getUserById(admin.id)! as PublicUser;
    adminToken = dbMod.createSession(admin.id);
    void adminUser;

    dbMod.createGowaConnection({name: 'Gateway A', url: mockUrl});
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

    // Point the real client at the test server, with the admin token.
    http.defaults.baseURL = `http://127.0.0.1:${port}/api`;
    useAuthStore.setState({token: adminToken});
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('double-press-one-key-sends-once: two client sends with one press key hit the gateway once', async () => {
    const before = sendCalls;
    const first = await sendUnifiedTextMessage(DEVICE, CHAT, 'double press', undefined, {
      idempotencyKey: PRESS_KEY,
    });
    assert.ok(first.message_id);
    const second = await sendUnifiedTextMessage(DEVICE, CHAT, 'double press', undefined, {
      idempotencyKey: PRESS_KEY,
    });
    assert.equal(second.message_id, first.message_id);
    assert.equal(sendCalls - before, 1, 'the gateway must see exactly one send for one press');
  });
});
