import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHmac} from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {WebSocket} from 'ws';
import {expandWsFrame} from './ws-frame-helpers.ts';
import type {GowaWsBridge} from '../server/ws-bridge.ts';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Failed to allocate port')));
      }
    });
  });
}

describe('Closed-chat reopen on already-cached customer message', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-closed-reopen-unit-'));
  const unitDbPath = path.join(tmpDir, 'unit.db');

  let dbMod: typeof import('../server/db.ts');
  let lifecycleMod: typeof import('../server/services/chat-lifecycle.ts');
  let messagesMod: typeof import('../server/db/messages-repo.ts');
  let unifiedMod: typeof import('../server/services/unified-chats-service.ts');

  let agent: ReturnType<typeof dbMod.createUser>;

  before(async () => {
    process.env.GOWA_LITE_DB_PATH = unitDbPath;
    dbMod = await import('../server/db.ts');
    lifecycleMod = await import('../server/services/chat-lifecycle.ts');
    messagesMod = await import('../server/db/messages-repo.ts');
    unifiedMod = await import('../server/services/unified-chats-service.ts');

    const roles = dbMod.listRoles();
    const agentRole = roles.find((r) => r.slug === 'agent')!;
    agent = dbMod.createUser({
      username: 'reopen_agent',
      display_name: 'Reopen Agent',
      role: 'agent',
      role_id: agentRole.id,
      allowed_device_ids: ['dev-1'],
      password: 'Password123',
    });
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function seedClosedChat(
    jid: string,
    opts: {customerMsOffset: number; includeFromMeNewer?: boolean},
  ): {closedAtMs: number; customerMs: number} {
    lifecycleMod.claimChat(agent, 'dev-1', jid);
    const closed = lifecycleMod.closeChat(agent, 'dev-1', jid, {reason: 'Resolved'});
    const closedAtMs = Date.parse(closed.assignment.closed_at ?? '');
    assert.ok(Number.isFinite(closedAtMs), 'closed_at must parse');
    const customerMs = closedAtMs + opts.customerMsOffset;
    const newestMs = opts.includeFromMeNewer ? closedAtMs + 120_000 : customerMs;
    messagesMod.upsertCachedMessages('dev-1', jid, [
      {
        id: 'm-cust-1',
        chat_jid: jid,
        sender_jid: jid,
        sender_display_name: 'Customer',
        content: 'Hello again',
        timestamp: new Date(customerMs).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
      ...(opts.includeFromMeNewer
        ? [
            {
              id: 'm-me-1',
              chat_jid: jid,
              sender_jid: 'me@s.whatsapp.net',
              sender_display_name: 'Me',
              content: 'Follow-up',
              timestamp: new Date(closedAtMs + 120_000).toISOString(),
              is_from_me: true,
              media_type: '',
              filename: '',
              url: '',
              file_length: 0,
            },
          ]
        : []),
    ]);
    // Watermark already advanced past the cached messages (the 29 Nov live
    // scenario: needs_catchup = 0, so the old catchup path skipped reopen).
    messagesMod.syncChatWatermarks([
      {
        device_id: 'dev-1',
        chat_jid: jid,
        last_message_time: new Date(newestMs).toISOString(),
      },
    ]);
    return {closedAtMs, customerMs};
  }

  function runCatchup(jid: string, lastMessageMs: number) {
    const broadcasts: Array<Record<string, unknown>> = [];
    const fakeWsBridge = {
      broadcast: (payload: unknown) => {
        broadcasts.push(payload as Record<string, unknown>);
      },
    } as unknown as GowaWsBridge;
    return unifiedMod
      .runInitialUnreadCatchup({
        pagedChats: [
          {
            jid,
            name: 'Customer',
            last_message_time: new Date(lastMessageMs).toISOString(),
            ephemeral_expiration: 0,
            created_at: '',
            updated_at: '',
            archived: false,
            device_id: 'dev-1',
            device_display_name: 'Alpha Desk',
            device_state: 'logged_in',
          },
        ],
        devices: [
          {
            id: 'dev-1',
            display_name: 'Alpha Desk',
            phone_number: '1001',
            state: 'logged_in',
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
        user: agent,
        wsBridge: fakeWsBridge,
      })
      .then(() => broadcasts);
  }

  it('helper reopens a closed chat from the newest cached customer message', () => {
    const jid = '966500010001@s.whatsapp.net';
    const {customerMs} = seedClosedChat(jid, {customerMsOffset: 60_000});
    assert.ok(customerMs > 0);

    const payload = lifecycleMod.evaluateCachedCustomerMessageReopen('dev-1', jid);
    assert.ok(payload, 'expected a reopen payload');
    assert.equal(payload.code, 'CHAT_LIFECYCLE_UPDATED');
    assert.equal(payload.result.assignment.status, 'pending');
    assert.equal(payload.result.event?.event_type, 'reopened_by_customer');
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid).status, 'pending');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid)
        .some((e) => e.event_type === 'reopened_by_customer'),
      true,
    );
  });

  it('(a) catchup reopens a closed chat whose cached customer message is newer than closed_at', async () => {
    const jid = '966500010002@s.whatsapp.net';
    const {customerMs} = seedClosedChat(jid, {customerMsOffset: 60_000});

    const broadcasts = await runCatchup(jid, customerMs);
    assert.equal(broadcasts.length, 1);
    const payload = broadcasts[0] as {
      code: string;
      result: {assignment: {status: string}; event?: {event_type: string}};
    };
    assert.equal(payload.code, 'CHAT_LIFECYCLE_UPDATED');
    assert.equal(payload.result.assignment.status, 'pending');
    assert.equal(payload.result.event?.event_type, 'reopened_by_customer');
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid).status, 'pending');
  });

  it('(b) catchup leaves a closed chat closed when the newest customer message is older than closed_at', async () => {
    const jid = '966500010003@s.whatsapp.net';
    const {customerMs} = seedClosedChat(jid, {customerMsOffset: -60_000});

    const broadcasts = await runCatchup(jid, customerMs);
    assert.equal(broadcasts.length, 0);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid).status, 'closed');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid)
        .some((e) => e.event_type === 'reopened_by_customer'),
      false,
    );
  });

  it('a newer from-me message does not reopen a closed chat', async () => {
    const jid = '966500010004@s.whatsapp.net';
    const {closedAtMs} = seedClosedChat(jid, {
      customerMsOffset: -60_000,
      includeFromMeNewer: true,
    });

    const broadcasts = await runCatchup(jid, closedAtMs + 120_000);
    assert.equal(broadcasts.length, 0);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid).status, 'closed');
  });

  it('a pending chat is untouched by the catchup reopen', async () => {
    const jid = '966500010005@s.whatsapp.net';
    lifecycleMod.claimChat(agent, 'dev-1', jid);
    const released = lifecycleMod.releaseChat(agent, 'dev-1', jid);
    assert.equal(released.assignment.status, 'pending');
    const customerMs = Date.now() + 60_000;
    messagesMod.upsertCachedMessages('dev-1', jid, [
      {
        id: 'm-cust-1',
        chat_jid: jid,
        sender_jid: jid,
        content: 'Hello',
        timestamp: new Date(customerMs).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
    ]);
    messagesMod.syncChatWatermarks([
      {
        device_id: 'dev-1',
        chat_jid: jid,
        last_message_time: new Date(customerMs).toISOString(),
      },
    ]);

    const broadcasts = await runCatchup(jid, customerMs);
    assert.equal(broadcasts.length, 0);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid).status, 'pending');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid)
        .some((e) => e.event_type === 'reopened_by_customer'),
      false,
    );
  });

  it('helper returns null for a chat with no assignment row', () => {
    assert.equal(
      lifecycleMod.evaluateCachedCustomerMessageReopen('dev-1', '966500010099@s.whatsapp.net'),
      null,
    );
  });
});

describe('Closed-chat reopen via chat-open fetch and webhook warning (HTTP)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-closed-reopen-int-'));
  const dbPath = path.join(tmpDir, 'int.db');
  const WEBHOOK_SECRET = 'test-webhook-secret-123';

  let mockGowaServer: http.Server;
  let mockGowaPort = 0;
  let appPort = 0;
  let baseUrl = '';
  let wsBaseUrl = '';
  let serverProc: ReturnType<typeof spawn> | null = null;
  let serverLogs = '';

  const reopenJid = '966505555555@s.whatsapp.net';
  let reopenMessageIso = '';

  const mockDevices = [
    {
      id: 'dev-alpha',
      display_name: 'Alpha Desk',
      phone_number: '1001',
      state: 'logged_in',
      created_at: '2026-01-01T00:00:00Z',
    },
  ];

  async function api(pathName: string, options: RequestInit & {token?: string} = {}) {
    const headers = new Headers(options.headers);
    if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${baseUrl}${pathName}`, {...options, headers});
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return {status: res.status, body: json};
  }

  function createCollector(ws: WebSocket) {
    const messages: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => {
      try {
        for (const parsed of expandWsFrame(JSON.parse(raw.toString('utf8')))) {
          messages.push(parsed);
        }
      } catch {
        // ignore non-json frames
      }
    });
    return {
      messages,
      waitFor(
        predicate: (msg: Record<string, unknown>) => boolean,
        timeoutMs = 5000,
      ): Promise<Record<string, unknown>> {
        const existing = messages.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            clearInterval(interval);
            reject(new Error('Timed out waiting for WS event'));
          }, timeoutMs);
          const interval = setInterval(() => {
            const found = messages.find(predicate);
            if (found) {
              clearTimeout(timer);
              clearInterval(interval);
              resolve(found);
            }
          }, 50);
        });
      },
    };
  }

  before(async () => {
    mockGowaServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/devices' && req.method === 'GET') {
        res.end(JSON.stringify({code: 'SUCCESS', message: 'ok', results: mockDevices}));
        return;
      }
      if (/^\/devices\/[^/]+\/status$/.test(url.pathname)) {
        const devId = decodeURIComponent(url.pathname.split('/')[2]);
        res.end(
          JSON.stringify({
            code: 'SUCCESS',
            message: 'ok',
            results: {device_id: devId, is_connected: true, is_logged_in: true},
          }),
        );
        return;
      }
      if (url.pathname === '/chats' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              data: [
                {
                  jid: reopenJid,
                  name: 'Reopen Customer',
                  last_message_time: reopenMessageIso || '2026-11-29T19:00:59Z',
                  ephemeral_expiration: 0,
                  created_at: '2026-11-29T00:00:00Z',
                  updated_at: '2026-11-29T19:00:59Z',
                  archived: false,
                },
              ],
              pagination: {limit: 50, offset: 0, total: 1},
            },
          }),
        );
        return;
      }
      if (/^\/chat\/[^/]+\/messages$/.test(url.pathname) && req.method === 'GET') {
        const jid = decodeURIComponent(url.pathname.split('/')[2]);
        const data =
          jid === reopenJid && reopenMessageIso
            ? [
                {
                  id: 'm-reopen-1',
                  chat_jid: reopenJid,
                  sender_jid: reopenJid,
                  sender_display_name: 'Reopen Customer',
                  content: 'I need help again',
                  timestamp: reopenMessageIso,
                  is_from_me: false,
                  media_type: '',
                },
              ]
            : [];
        res.end(
          JSON.stringify({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              data,
              pagination: {limit: 50, offset: 0, total: data.length},
              chat_info: {
                jid: reopenJid,
                name: 'Reopen Customer',
                last_message_time: reopenMessageIso || '',
              },
            },
          }),
        );
        return;
      }
      res.end(JSON.stringify({code: 'SUCCESS', message: 'ok', results: []}));
    });

    await new Promise<void>((resolve) => {
      mockGowaServer.listen(0, '127.0.0.1', () => {
        const addr = mockGowaServer.address() as net.AddressInfo;
        mockGowaPort = addr.port;
        resolve();
      });
    });

    appPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${appPort}`;
    wsBaseUrl = `ws://127.0.0.1:${appPort}/ws`;

    serverProc = spawn('node', ['--import', 'tsx', 'server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(appPort),
        GOWA_LITE_DB_PATH: dbPath,
        GOWA_WEBHOOK_SECRET: WEBHOOK_SECRET,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stdout?.on('data', (chunk) => {
      serverLogs += chunk.toString();
    });
    serverProc.stderr?.on('data', (chunk) => {
      serverLogs += chunk.toString();
    });

    const startedAt = Date.now();
    let healthy = false;
    while (Date.now() - startedAt < 15000) {
      try {
        const res = await fetch(`${baseUrl}/api/auth/status`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(healthy, true, `Server failed to start:\n${serverLogs}`);
  });

  after(async () => {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (serverProc && serverProc.exitCode === null) serverProc.kill('SIGKILL');
          resolve();
        }, 1000);
        serverProc!.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    mockGowaServer?.closeAllConnections?.();
    await new Promise<void>((resolve) => mockGowaServer.close(() => resolve()));
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('(c) opening a closed chat with a post-close customer message reopens it', async () => {
    const setupRes = await api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        display_name: 'Admin User',
        username: 'admin',
        password: 'Password123',
        gowa_url: `http://127.0.0.1:${mockGowaPort}`,
      }),
    });
    assert.equal(setupRes.status, 201);
    const adminToken = (setupRes.body?.results as {token: string}).token;

    const rolesRes = await api('/api/roles', {token: adminToken});
    const roles = (rolesRes.body?.results as Array<{id: number; slug: string}>) || [];
    const agentRoleId = roles.find((r) => r.slug === 'agent')!.id;
    await api('/api/users', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        display_name: 'Sara Alpha',
        username: 'sara',
        password: 'Password123',
        role_id: agentRoleId,
        allowed_device_ids: ['dev-alpha'],
      }),
    });
    const saraLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({username: 'sara', password: 'Password123'}),
    });
    const saraToken = (saraLogin.body?.results as {token: string}).token;

    const claimRes = await api(
      `/api/unified/chats/dev-alpha/${encodeURIComponent(reopenJid)}/claim`,
      {method: 'POST', token: saraToken},
    );
    assert.equal(claimRes.status, 200);
    const closeRes = await api(
      `/api/unified/chats/dev-alpha/${encodeURIComponent(reopenJid)}/close`,
      {method: 'POST', token: adminToken, body: JSON.stringify({reason: 'Resolved'})},
    );
    assert.equal(closeRes.status, 200);

    // The customer message arrives after the close (mock returns it on fetch).
    reopenMessageIso = new Date(Date.now() + 60_000).toISOString();

    const ticketRes = await api('/api/auth/ws-ticket', {method: 'POST', token: adminToken});
    assert.equal(ticketRes.status, 200);
    const ticket = (ticketRes.body?.results as {ticket: string}).ticket;
    const ws = new WebSocket(`${wsBaseUrl}?ticket=${encodeURIComponent(ticket)}`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const collector = createCollector(ws);
    try {
      const fetchRes = await api(
        `/api/unified/chats/dev-alpha/${encodeURIComponent(reopenJid)}/messages?limit=50&offset=0`,
        {token: adminToken},
      );
      assert.equal(fetchRes.status, 200);
      const fetched = (fetchRes.body?.results as {data: Array<{id: string}>}).data;
      assert.equal(
        fetched.some((m) => m.id === 'm-reopen-1'),
        true,
      );

      const wsEvent = await collector.waitFor(
        (m) =>
          m.code === 'CHAT_LIFECYCLE_UPDATED' &&
          (m.result as {chat_jid?: string})?.chat_jid === reopenJid,
      );
      assert.equal(
        (wsEvent.result as {assignment: {status: string}}).assignment.status,
        'pending',
      );
      assert.equal(
        (wsEvent.result as {event?: {event_type: string}}).event?.event_type,
        'reopened_by_customer',
      );

      const lifeRes = await api(
        `/api/unified/chats/dev-alpha/${encodeURIComponent(reopenJid)}/lifecycle`,
        {token: adminToken},
      );
      assert.equal(lifeRes.status, 200);
      const lifeData = lifeRes.body?.results as {
        assignment: {status: string};
        events: Array<{event_type: string}>;
      };
      assert.equal(lifeData.assignment.status, 'pending');
      assert.equal(
        lifeData.events.some((e) => e.event_type === 'reopened_by_customer'),
        true,
      );
    } finally {
      ws.close();
    }
  });

  it('(d) webhook with an unresolvable device logs a warning and still answers 204', async () => {
    const rawBody = JSON.stringify({
      event: 'message',
      device_id: 'unknown-device-xyz',
      session_id: 'unknown-session-xyz',
      payload: {
        id: 'm-webhook-1',
        chat_jid: '966500009999@s.whatsapp.net',
        sender_jid: '966500009999@s.whatsapp.net',
        content: 'hello',
        timestamp: new Date().toISOString(),
        is_from_me: false,
      },
    });
    const signature = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex')}`;
    const res = await fetch(`${baseUrl}/api/webhooks/gowa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': signature,
      },
      body: rawBody,
    });
    assert.equal(res.status, 204);

    await new Promise((r) => setTimeout(r, 500));
    assert.equal(serverLogs.includes('[gowa-webhook] no device matched event'), true);
    assert.equal(serverLogs.includes(WEBHOOK_SECRET), false);
  });
});
