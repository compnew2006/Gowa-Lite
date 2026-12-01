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
  let lifecycleRepoMod: typeof import('../server/db/lifecycle-repo.ts');
  let messagesMod: typeof import('../server/db/messages-repo.ts');
  let unifiedMod: typeof import('../server/services/unified-chats-service.ts');

  let agent: ReturnType<typeof dbMod.createUser>;
  let connId: string;

  before(async () => {
    process.env.GOWA_LITE_DB_PATH = unitDbPath;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    lifecycleMod = await import('../server/services/chat-lifecycle.ts');
    lifecycleRepoMod = await import('../server/db/lifecycle-repo.ts');
    messagesMod = await import('../server/db/messages-repo.ts');
    unifiedMod = await import('../server/services/unified-chats-service.ts');

    const roles = dbMod.listRoles();
    const agentRole = roles.find((r) => r.slug === 'agent')!;
    // Review fix (phase 3, item 2): the claim → close → reopen flow
    // runs on a real connection with FK enforcement ON, as in
    // production — the old whole-describe PRAGMA foreign_keys=OFF hid
    // ''-scoped writes. The agent's bare device pair stamps to this
    // single enabled connection.
    connId = dbMod.createGowaConnection({name: 'Reopen GW', url: 'http://127.0.0.1:9/reopen'}).id;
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
    lifecycleMod.claimChat(agent, 'dev-1', jid, {connectionId: connId});
    const closed = lifecycleMod.closeChat(agent, 'dev-1', jid, {reason: 'Resolved', connectionId: connId});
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
    ], {connectionId: connId});
    // Watermark already advanced past the cached messages (the 29 Nov live
    // scenario: needs_catchup = 0, so the old catchup path skipped reopen).
    messagesMod.syncChatWatermarks([
      {
        device_id: 'dev-1',
        chat_jid: jid,
        last_message_time: new Date(newestMs).toISOString(),
      },
    ], {connectionId: connId});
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
            connection_id: connId,
            connection_name: 'Reopen GW',
          },
        ],
        devices: [
          {
            device: {
              id: 'dev-1',
              display_name: 'Alpha Desk',
              phone_number: '1001',
              state: 'logged_in',
              created_at: '2026-01-01T00:00:00Z',
            },
            connectionId: connId,
            connectionName: 'Reopen GW',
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

    const payload = lifecycleMod.evaluateCachedCustomerMessageReopen('dev-1', jid, {connectionId: connId});
    assert.ok(payload, 'expected a reopen payload');
    assert.equal(payload.code, 'CHAT_LIFECYCLE_UPDATED');
    assert.equal(payload.result.assignment.status, 'pending');
    assert.equal(payload.result.event?.event_type, 'reopened_by_customer');
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'pending');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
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
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'pending');
  });

  it('(b) catchup leaves a closed chat closed when the newest customer message is older than closed_at', async () => {
    const jid = '966500010003@s.whatsapp.net';
    const {customerMs} = seedClosedChat(jid, {customerMsOffset: -60_000});

    const broadcasts = await runCatchup(jid, customerMs);
    assert.equal(broadcasts.length, 0);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'closed');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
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
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'closed');
  });

  it('a pending chat is untouched by the catchup reopen', async () => {
    const jid = '966500010005@s.whatsapp.net';
    lifecycleMod.claimChat(agent, 'dev-1', jid, {connectionId: connId});
    const released = lifecycleMod.releaseChat(agent, 'dev-1', jid, {connectionId: connId});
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
    ], {connectionId: connId});
    messagesMod.syncChatWatermarks([
      {
        device_id: 'dev-1',
        chat_jid: jid,
        last_message_time: new Date(customerMs).toISOString(),
      },
    ], {connectionId: connId});

    const broadcasts = await runCatchup(jid, customerMs);
    assert.equal(broadcasts.length, 0);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'pending');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
        .some((e) => e.event_type === 'reopened_by_customer'),
      false,
    );
  });

  it('helper returns null for a chat with no assignment row', () => {
    assert.equal(
      lifecycleMod.evaluateCachedCustomerMessageReopen('dev-1', '966500010099@s.whatsapp.net', {connectionId: connId}),
      null,
    );
  });

  function seedClosedChatWithPendingRating(
    jid: string,
    messages: Array<{id: string; content: string; offsetMs: number}>,
  ): {closedAtMs: number} {
    dbMod.setSetting('close_rating_enabled:dev-1', 'true');
    lifecycleMod.claimChat(agent, 'dev-1', jid, {connectionId: connId});
    const closed = lifecycleMod.closeChat(agent, 'dev-1', jid, {reason: 'Resolved', connectionId: connId});
    const closedAtMs = Date.parse(closed.assignment.closed_at ?? '');
    assert.ok(Number.isFinite(closedAtMs), 'closed_at must parse');
    assert.ok(closed.event, 'close must record an event');
    // Move the queued rating to 'pending' (prompt sent at close time), as
    // sendChatCloseRatingPrompt would after a successful gateway send.
    const claimed = dbMod.claimQueuedRating(closed.event.id, Date.now());
    assert.ok(claimed, 'queued rating must be claimable');
    dbMod.markRatingPromptSent(
      closed.event.id,
      'prompt-msg-1',
      closedAtMs,
      closedAtMs + 48 * 60 * 60 * 1000,
    );
    assert.equal(dbMod.hasPendingChatCloseRating(jid, 'dev-1', connId), true);
    messagesMod.upsertCachedMessages(
      'dev-1',
      jid,
      messages.map((m) => ({
        id: m.id,
        chat_jid: jid,
        sender_jid: jid,
        sender_display_name: 'Customer',
        content: m.content,
        timestamp: new Date(closedAtMs + m.offsetMs).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      })),
      {connectionId: connId},
    );
    messagesMod.syncChatWatermarks([
      {
        device_id: 'dev-1',
        chat_jid: jid,
        last_message_time: new Date(
          closedAtMs + Math.max(...messages.map((m) => m.offsetMs)),
        ).toISOString(),
      },
    ], {connectionId: connId});
    return {closedAtMs};
  }

  it('(gap2-i) helper: a close-rating reply "5" is recorded and does not reopen', () => {
    const jid = '966500010101@s.whatsapp.net';
    seedClosedChatWithPendingRating(jid, [{id: 'm-rate-1', content: '5', offsetMs: 60_000}]);

    const payload = lifecycleMod.evaluateCachedCustomerMessageReopen('dev-1', jid, {connectionId: connId});
    assert.equal(payload, null);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'closed');
    assert.equal(dbMod.hasRecordedRatingReply('dev-1', jid, 'm-rate-1', connId), true);
    assert.equal(dbMod.hasPendingChatCloseRating(jid, 'dev-1', connId), false);
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
        .some((e) => e.event_type === 'reopened_by_customer'),
      false,
    );
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
        .some((e) => e.event_type === 'rating_submitted'),
      true,
    );
  });

  it('(gap2-ii) helper: a rating plus a LATER ordinary message records the rating AND reopens', async () => {
    const jid = '966500010102@s.whatsapp.net';
    const {closedAtMs} = seedClosedChatWithPendingRating(jid, [
      {id: 'm-rate-1', content: '5', offsetMs: 60_000},
      {id: 'm-help-1', content: 'I still need help', offsetMs: 120_000},
    ]);

    const broadcasts = await runCatchup(jid, closedAtMs + 120_000);
    // Two broadcasts: the rating-updated event (as the reference catchup
    // path emits when a rating is recorded) plus the reopen event.
    assert.equal(broadcasts.length, 2);
    assert.equal(
      broadcasts.some((b) => b.code === 'CHAT_CLOSE_RATING_UPDATED'),
      true,
    );
    const reopen = broadcasts.find((b) => b.code === 'CHAT_LIFECYCLE_UPDATED') as {
      code: string;
      result: {assignment: {status: string}; event?: {event_type: string}};
    };
    assert.ok(reopen, 'expected a lifecycle reopen broadcast');
    assert.equal(reopen.result.assignment.status, 'pending');
    assert.equal(reopen.result.event?.event_type, 'reopened_by_customer');
    assert.equal(dbMod.hasRecordedRatingReply('dev-1', jid, 'm-rate-1', connId), true);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'pending');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
        .some((e) => e.event_type === 'rating_submitted'),
      true,
    );
  });

  it('(gap3) helper returns null for a group JID and a status-broadcast JID', () => {
    for (const jid of ['120363012345678@g.us', 'status@broadcast']) {
      messagesMod.upsertCachedMessages('dev-1', jid, [
        {
          id: 'm-cust-1',
          chat_jid: jid,
          sender_jid: jid,
          content: 'Hello again',
          timestamp: new Date(Date.now() + 60_000).toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ], {connectionId: connId});
      assert.equal(lifecycleMod.evaluateCachedCustomerMessageReopen('dev-1', jid, {connectionId: connId}), null);
    }
  });

  it('(gap3) an open chat is untouched by the catchup reopen', async () => {
    const jid = '966500010103@s.whatsapp.net';
    lifecycleMod.claimChat(agent, 'dev-1', jid, {connectionId: connId});
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'open');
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
    ], {connectionId: connId});
    messagesMod.syncChatWatermarks([
      {
        device_id: 'dev-1',
        chat_jid: jid,
        last_message_time: new Date(customerMs).toISOString(),
      },
    ], {connectionId: connId});

    const broadcasts = await runCatchup(jid, customerMs);
    assert.equal(broadcasts.length, 0);
    assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'open');
    assert.equal(
      lifecycleMod
        .listChatLifecycleEvents('dev-1', jid, undefined, connId)
        .some((e) => e.event_type === 'reopened_by_customer'),
      false,
    );
  });

  it('(gap1) scan returns only closed chats with a post-close cached customer message', () => {
    const postClose = '966500010104@s.whatsapp.net';
    seedClosedChat(postClose, {customerMsOffset: 60_000});
    const preClose = '966500010105@s.whatsapp.net';
    seedClosedChat(preClose, {customerMsOffset: -60_000});
    const openChat = '966500010106@s.whatsapp.net';
    lifecycleMod.claimChat(agent, 'dev-1', openChat, {connectionId: connId});
    messagesMod.upsertCachedMessages('dev-1', openChat, [
      {
        id: 'm-cust-1',
        chat_jid: openChat,
        sender_jid: openChat,
        content: 'Hello',
        timestamp: new Date(Date.now() + 60_000).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
    ], {connectionId: connId});

    const found = lifecycleRepoMod.listClosedChatsWithNewerCachedCustomerMessage([{connectionId: connId, deviceId: 'dev-1'}]);
    const foundJids = found.map((row) => row.chat_jid);
    // The gap2-i chat (closed, newest message is a rating reply) is a
    // legitimate scan candidate — the helper, not the scan, excludes ratings.
    assert.equal(foundJids.includes(postClose), true);
    assert.equal(foundJids.includes(preClose), false);
    assert.equal(foundJids.includes(openChat), false);
    assert.ok(
      found.find((row) => row.chat_jid === postClose)?.newest_customer_ms ?? 0 > 0,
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
  const mockChats = new Map<string, {last_message_time: string}>();
  const mockMessages = new Map<string, Array<Record<string, unknown>>>();
  const mockSends: Array<{phone: string; message: string}> = [];

  let adminToken = '';
  let saraToken = '';

  function setMockChat(jid: string, lastMessageIso: string): void {
    mockChats.set(jid, {last_message_time: lastMessageIso});
  }

  function setMockMessages(jid: string, messages: Array<Record<string, unknown>>): void {
    mockMessages.set(jid, messages);
  }

  function mockCustomerMessage(
    jid: string,
    id: string,
    content: string,
    timestampIso: string,
  ): Record<string, unknown> {
    return {
      id,
      chat_jid: jid,
      sender_jid: jid,
      sender_display_name: 'Customer',
      content,
      timestamp: timestampIso,
      is_from_me: false,
      media_type: '',
    };
  }

  async function openWs(token: string): Promise<{
    ws: WebSocket;
    collector: ReturnType<typeof createCollector>;
  }> {
    const ticketRes = await api('/api/auth/ws-ticket', {method: 'POST', token});
    assert.equal(ticketRes.status, 200);
    const ticket = (ticketRes.body?.results as {ticket: string}).ticket;
    const ws = new WebSocket(`${wsBaseUrl}?ticket=${encodeURIComponent(ticket)}`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return {ws, collector: createCollector(ws)};
  }

  async function closeChatAs(jid: string): Promise<{ratingPrompt?: string}> {
    const claimRes = await api(
      `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/claim`,
      {method: 'POST', token: saraToken},
    );
    assert.equal(claimRes.status, 200);
    const closeRes = await api(
      `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/close`,
      {method: 'POST', token: adminToken, body: JSON.stringify({reason: 'Resolved'})},
    );
    assert.equal(closeRes.status, 200);
    const results = (closeRes.body?.results ?? {}) as {rating_prompt?: string};
    return {ratingPrompt: results.rating_prompt};
  }

  async function lifecycleStatus(jid: string): Promise<{
    status: string;
    events: Array<{event_type: string}>;
  }> {
    const res = await api(
      `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/lifecycle`,
      {token: adminToken},
    );
    assert.equal(res.status, 200);
    const data = res.body?.results as {
      assignment: {status: string};
      events: Array<{event_type: string}>;
    };
    return {status: data.assignment.status, events: data.events};
  }

  async function assertNoReopenEvent(
    collector: ReturnType<typeof createCollector>,
    jid: string,
    waitMs = 700,
  ): Promise<void> {
    await new Promise((r) => setTimeout(r, waitMs));
    assert.equal(
      collector.messages.some(
        (m) =>
          m.code === 'CHAT_LIFECYCLE_UPDATED' &&
          (m.result as {chat_jid?: string})?.chat_jid === jid &&
          (m.result as {event?: {event_type: string}})?.event?.event_type ===
            'reopened_by_customer',
      ),
      false,
      `unexpected reopen event for ${jid}`,
    );
  }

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
      if (url.pathname === '/send/message' && req.method === 'POST') {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk;
        });
        req.on('end', () => {
          try {
            const body = JSON.parse(raw || '{}') as {phone?: unknown; message?: unknown};
            mockSends.push({
              phone: String(body.phone ?? ''),
              message: String(body.message ?? ''),
            });
          } catch {
            // ignore malformed send bodies
          }
          res.end(
            JSON.stringify({
              code: 'SUCCESS',
              message: 'ok',
              results: {message_id: `prompt-${mockSends.length}`},
            }),
          );
        });
        return;
      }
      if (url.pathname === '/chats' && req.method === 'GET') {
        const data = [...mockChats.entries()].map(([jid, entry]) => ({
          jid,
          name: 'Customer',
          last_message_time: entry.last_message_time,
          ephemeral_expiration: 0,
          created_at: '2026-11-29T00:00:00Z',
          updated_at: entry.last_message_time,
          archived: false,
        }));
        res.end(
          JSON.stringify({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              data,
              pagination: {limit: 50, offset: 0, total: data.length},
            },
          }),
        );
        return;
      }
      if (/^\/chat\/[^/]+\/messages$/.test(url.pathname) && req.method === 'GET') {
        const jid = decodeURIComponent(url.pathname.split('/')[2]);
        const data = mockMessages.get(jid) ?? [];
        res.end(
          JSON.stringify({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              data,
              pagination: {limit: 50, offset: 0, total: data.length},
              chat_info: {
                jid,
                name: 'Customer',
                last_message_time: mockChats.get(jid)?.last_message_time || '',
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
    adminToken = (setupRes.body?.results as {token: string}).token;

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
    saraToken = (saraLogin.body?.results as {token: string}).token;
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
    const reopenIso = new Date(Date.now() + 60_000).toISOString();
    setMockChat(reopenJid, reopenIso);
    setMockMessages(reopenJid, [
      mockCustomerMessage(reopenJid, 'm-reopen-1', 'I need help again', reopenIso),
    ]);

    const {ws, collector} = await openWs(adminToken);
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

  it('(gap1) agent inbox list load reopens a closed chat with a post-close cached customer message', async () => {
    const closedJid = '966505555551@s.whatsapp.net';
    const pendingJid = '966505555552@s.whatsapp.net';
    const customerIso = new Date(Date.now() + 60_000).toISOString();
    setMockChat(closedJid, customerIso);
    setMockChat(pendingJid, new Date().toISOString());
    setMockMessages(closedJid, [
      mockCustomerMessage(closedJid, 'm-gap1-1', 'I need help again', customerIso),
    ]);
    setMockMessages(pendingJid, []);

    await closeChatAs(closedJid);

    // Cache the post-close message through a history fetch (offset=1 skips
    // reopen evaluation) — the 29 Nov live scenario, minus the live event.
    // The closed chat never appears in the agent's paged inbox list, so the
    // reopen must come from the tab-independent scan, not the paged loop.
    const seedRes = await api(
      `/api/unified/chats/dev-alpha/${encodeURIComponent(closedJid)}/messages?limit=50&offset=1`,
      {token: adminToken},
    );
    assert.equal(seedRes.status, 200);
    assert.equal((await lifecycleStatus(closedJid)).status, 'closed');

    const {ws, collector} = await openWs(adminToken);
    try {
      const listRes = await api('/api/unified/chats', {token: saraToken});
      assert.equal(listRes.status, 200);
      const wsEvent = await collector.waitFor(
        (m) =>
          m.code === 'CHAT_LIFECYCLE_UPDATED' &&
          (m.result as {chat_jid?: string})?.chat_jid === closedJid,
      );
      assert.equal(
        (wsEvent.result as {assignment: {status: string}}).assignment.status,
        'pending',
      );
      assert.equal(
        (wsEvent.result as {event?: {event_type: string}}).event?.event_type,
        'reopened_by_customer',
      );
      const life = await lifecycleStatus(closedJid);
      assert.equal(life.status, 'pending');
      assert.equal(
        life.events.some((e) => e.event_type === 'reopened_by_customer'),
        true,
      );
    } finally {
      ws.close();
    }
  });

  it('(gap2-i) chat-open fetch records a close-rating reply and does not reopen', async () => {
    const enableRes = await api('/api/devices/dev-alpha/close-ratings', {
      method: 'PUT',
      token: adminToken,
      body: JSON.stringify({enabled: true}),
    });
    assert.equal(enableRes.status, 200);
    const jid = '966505555553@s.whatsapp.net';
    const closed = await closeChatAs(jid);
    assert.equal(closed.ratingPrompt, 'sent');
    const ratingIso = new Date(Date.now() + 60_000).toISOString();
    setMockChat(jid, ratingIso);
    setMockMessages(jid, [mockCustomerMessage(jid, 'm-rate-1', '5', ratingIso)]);

    const {ws, collector} = await openWs(adminToken);
    try {
      const fetchRes = await api(
        `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/messages?limit=50&offset=0`,
        {token: adminToken},
      );
      assert.equal(fetchRes.status, 200);
      await assertNoReopenEvent(collector, jid);
      const life = await lifecycleStatus(jid);
      assert.equal(life.status, 'closed');
      assert.equal(
        life.events.some((e) => e.event_type === 'reopened_by_customer'),
        false,
      );
      assert.equal(
        life.events.some((e) => e.event_type === 'rating_submitted'),
        true,
      );
      const ratingsRes = await api('/api/devices/dev-alpha/close-ratings', {token: adminToken});
      assert.equal(ratingsRes.status, 200);
      const report = ratingsRes.body?.results as {count: number; average: number};
      assert.equal(report.count, 1);
      assert.equal(report.average, 5);
    } finally {
      ws.close();
    }
  });

  it('(gap2-ii) chat-open fetch records the rating AND reopens on a later ordinary message', async () => {
    const jid = '966505555554@s.whatsapp.net';
    const closed = await closeChatAs(jid);
    assert.equal(closed.ratingPrompt, 'sent');
    const baseMs = Date.now();
    const ratingIso = new Date(baseMs + 60_000).toISOString();
    const helpIso = new Date(baseMs + 120_000).toISOString();
    setMockChat(jid, helpIso);
    setMockMessages(jid, [
      mockCustomerMessage(jid, 'm-rate-1', '5', ratingIso),
      mockCustomerMessage(jid, 'm-help-1', 'I still need help', helpIso),
    ]);

    const {ws, collector} = await openWs(adminToken);
    try {
      const fetchRes = await api(
        `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/messages?limit=50&offset=0`,
        {token: adminToken},
      );
      assert.equal(fetchRes.status, 200);
      const wsEvent = await collector.waitFor(
        (m) =>
          m.code === 'CHAT_LIFECYCLE_UPDATED' &&
          (m.result as {chat_jid?: string})?.chat_jid === jid,
      );
      assert.equal(
        (wsEvent.result as {assignment: {status: string}}).assignment.status,
        'pending',
      );
      assert.equal(
        (wsEvent.result as {event?: {event_type: string}}).event?.event_type,
        'reopened_by_customer',
      );
      const life = await lifecycleStatus(jid);
      assert.equal(life.status, 'pending');
      assert.equal(
        life.events.some((e) => e.event_type === 'rating_submitted'),
        true,
      );
      const ratingsRes = await api('/api/devices/dev-alpha/close-ratings', {token: adminToken});
      assert.equal(ratingsRes.status, 200);
      const report = ratingsRes.body?.results as {count: number; average: number};
      assert.equal(report.count, 2);
      assert.equal(report.average, 5);
    } finally {
      ws.close();
    }
    // Restore the pre-test state so later closes do not queue rating prompts.
    const disableRes = await api('/api/devices/dev-alpha/close-ratings', {
      method: 'PUT',
      token: adminToken,
      body: JSON.stringify({enabled: false}),
    });
    assert.equal(disableRes.status, 200);
  });

  it('(gap3) chat-open fetch does not evaluate reopen for a group JID', async () => {
    const jid = '120363099988877@g.us';
    const iso = new Date(Date.now() + 60_000).toISOString();
    setMockChat(jid, iso);
    setMockMessages(jid, [mockCustomerMessage(jid, 'm-group-1', 'Hello group', iso)]);
    const {ws, collector} = await openWs(adminToken);
    try {
      const res = await api(
        `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/messages?limit=50&offset=0`,
        {token: adminToken},
      );
      assert.equal(res.status, 200);
      await assertNoReopenEvent(collector, jid);
    } finally {
      ws.close();
    }
  });

  it('(gap3) chat-open fetch does not evaluate reopen for a status-broadcast JID', async () => {
    const jid = 'status@broadcast';
    const iso = new Date(Date.now() + 60_000).toISOString();
    setMockChat(jid, iso);
    setMockMessages(jid, [mockCustomerMessage(jid, 'm-status-1', 'Hello status', iso)]);
    const {ws, collector} = await openWs(adminToken);
    try {
      const res = await api(
        `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/messages?limit=50&offset=0`,
        {token: adminToken},
      );
      assert.equal(res.status, 200);
      await assertNoReopenEvent(collector, jid);
    } finally {
      ws.close();
    }
  });

  it('(gap3) chat-open fetch with offset/search/media-only does not evaluate reopen', async () => {
    const cases: Array<{label: string; query: string}> = [
      {label: 'offset=1', query: 'limit=50&offset=1'},
      {label: 'search', query: 'limit=50&offset=0&search=help'},
      {label: 'media_only', query: 'limit=50&offset=0&media_only=true'},
    ];
    const {ws, collector} = await openWs(adminToken);
    try {
      for (const [index, c] of cases.entries()) {
        const jid = `96650555556${index}@s.whatsapp.net`;
        const iso = new Date(Date.now() + 60_000).toISOString();
        setMockChat(jid, iso);
        setMockMessages(jid, [mockCustomerMessage(jid, 'm-x-1', 'I need help', iso)]);
        await closeChatAs(jid);
        const res = await api(
          `/api/unified/chats/dev-alpha/${encodeURIComponent(jid)}/messages?${c.query}`,
          {token: adminToken},
        );
        assert.equal(res.status, 200, c.label);
        await assertNoReopenEvent(collector, jid);
        assert.equal((await lifecycleStatus(jid)).status, 'closed', c.label);
      }
    } finally {
      ws.close();
    }
  });

  it('(d) webhook with an unresolvable device logs a warning and still answers 204', async () => {
    // Task 1.2 (S5): the legacy route verifies against the STORED secret
    // only — the env secret is never a fallback. Store the fixture
    // secret on the first connection first (a webhook-secret-only
    // PATCH never probes the gateway).
    const listRes = await api('/api/settings/gateways', {token: adminToken});
    assert.equal(listRes.status, 200, JSON.stringify(listRes.body));
    const connections = (listRes.body?.results as Array<{id: string}>) || [];
    assert.ok(connections.length >= 1, 'expected at least one gateway connection');
    const storeRes = await api(`/api/settings/gateways/${connections[0]!.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({webhook_secret: WEBHOOK_SECRET}),
    });
    assert.equal(storeRes.status, 200, JSON.stringify(storeRes.body));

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
