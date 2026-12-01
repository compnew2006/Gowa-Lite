import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 3.6 (D10) — the inbox loads in a constant number of queries,
 * not one per chat.
 *
 * Before this task `syncChatWatermarks` ran two SELECTs per chat and
 * the enrich reopen loop ran an assignment read (plus a message read
 * per scope) per chat. Now both are batched: one sync-rows fetch +
 * one grouped MAX query for the watermarks, and one assignment fetch
 * + one scoped messages fetch for the whole reopen set. The query
 * counter in `server/db/connection.ts` (disabled by default, enabled
 * by this test) proves the count is constant as the chat set grows.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-n-plus-one-'));
const dbPath = path.join(tmpDir, 'n-plus-one.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEV = 'dev-1';

describe('inbox N+1 (D10)', () => {
  let dbMod: typeof import('../server/db.ts');
  let lifecycleMod: typeof import('../server/services/chat-lifecycle.ts');
  let incomingMod: typeof import('../server/services/chat-lifecycle-incoming.ts');
  let messagesMod: typeof import('../server/db/messages-repo.ts');
  let readMod: typeof import('../server/db/messages-read-repo.ts');
  let connId: string;
  let agent: ReturnType<typeof import('../server/db.ts').createUser>;

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    lifecycleMod = await import('../server/services/chat-lifecycle.ts');
    incomingMod = await import('../server/services/chat-lifecycle-incoming.ts');
    messagesMod = await import('../server/db/messages-repo.ts');
    readMod = await import('../server/db/messages-read-repo.ts');
    connId = dbMod.createGowaConnection({name: 'N1 GW', url: 'http://127.0.0.1:9/n1'}).id;
    const agentRole = dbMod.listRoles().find((r) => r.slug === 'agent')!;
    agent = dbMod.createUser({
      username: 'n1_agent',
      display_name: 'N1 Agent',
      role: 'agent',
      role_id: agentRole.id,
      allowed_device_ids: [DEV],
      password: 'password-123',
    });
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function jid(n: number): string {
    return `9665000100${String(n).padStart(2, '0')}@s.whatsapp.net`;
  }

  function seedWatermarkChat(n: number, lastMs: number): void {
    const chatJid = jid(n);
    messagesMod.upsertCachedMessages(
      DEV,
      chatJid,
      [
        {
          id: `m-${n}-1`,
          chat_jid: chatJid,
          sender_jid: chatJid,
          content: 'hi',
          timestamp: new Date(lastMs).toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ],
      {connectionId: connId},
    );
    // A sync row already at the latest time: the watermark call must
    // not write anything, so only the batched reads are counted.
    readMod.syncChatWatermarks(
      [{device_id: DEV, chat_jid: chatJid, last_message_time: new Date(lastMs).toISOString()}],
      {connectionId: connId},
    );
  }

  function seedOpenChat(n: number): void {
    lifecycleMod.claimChat(agent, DEV, jid(n), {connectionId: connId});
  }

  it('syncChatWatermarks runs a constant number of queries as chats grow', () => {
    const nowMs = Date.now();
    for (let n = 1; n <= 20; n += 1) seedWatermarkChat(n, nowMs - 60_000);
    const chats = Array.from({length: 20}, (_, i) => ({
      device_id: DEV,
      chat_jid: jid(i + 1),
      last_message_time: new Date(nowMs - 60_000).toISOString(),
    }));
    dbMod.enableQueryCounting();
    try {
      readMod.syncChatWatermarks(chats.slice(0, 5), {connectionId: connId});
      const five = dbMod.getQueryExecutionCount();
      dbMod.resetQueryExecutionCount();
      readMod.syncChatWatermarks(chats, {connectionId: connId});
      const twenty = dbMod.getQueryExecutionCount();
      assert.equal(twenty, five, `5 chats took ${five} queries, 20 chats took ${twenty}`);
      assert.ok(five <= 5, `expected a handful of batched queries, got ${five}`);
    } finally {
      dbMod.disableQueryCounting();
    }
  });

  it('syncChatWatermarks still flags chats that need catchup', () => {
    const nowMs = Date.now();
    // A chat whose sync row lags its latest message, with nothing cached.
    const lagJid = jid(90);
    lifecycleMod.claimChat(agent, DEV, lagJid, {connectionId: connId});
    readMod.syncChatWatermarks(
      [{device_id: DEV, chat_jid: lagJid, last_message_time: new Date(nowMs - 600_000).toISOString()}],
      {connectionId: connId},
    );
    const pending = readMod.syncChatWatermarks(
      [{device_id: DEV, chat_jid: lagJid, last_message_time: new Date(nowMs).toISOString()}],
      {connectionId: connId},
    );
    assert.ok(
      pending.some((p) => p.chat_jid === lagJid),
      `lagging chat must be pending catchup: ${JSON.stringify(pending)}`,
    );
    // A brand-new recent chat (no sync row) with nothing cached yet.
    const newJid = jid(91);
    const pendingNew = readMod.syncChatWatermarks(
      [{device_id: DEV, chat_jid: newJid, last_message_time: new Date(nowMs).toISOString()}],
      {connectionId: connId},
    );
    assert.ok(
      pendingNew.some((p) => p.chat_jid === newJid),
      'a recent new chat with nothing cached must be pending catchup',
    );
  });

  it('the reopen check runs a constant number of queries as chats grow', () => {
    for (let n = 31; n <= 50; n += 1) seedOpenChat(n);
    const chats = Array.from({length: 20}, (_, i) => ({
      device_id: DEV,
      chat_jid: jid(31 + i),
      connectionId: connId,
    }));
    dbMod.enableQueryCounting();
    try {
      incomingMod.evaluateCachedCustomerMessageReopens(chats.slice(0, 5), {});
      const five = dbMod.getQueryExecutionCount();
      dbMod.resetQueryExecutionCount();
      incomingMod.evaluateCachedCustomerMessageReopens(chats, {});
      const twenty = dbMod.getQueryExecutionCount();
      assert.equal(twenty, five, `5 chats took ${five} queries, 20 chats took ${twenty}`);
      assert.ok(five <= 3, `expected a batched assignment read, got ${five} queries`);
    } finally {
      dbMod.disableQueryCounting();
    }
  });

  it('listCachedCustomerMessagesSinceMany caps at 50 PER SCOPE, not per chat (review fix, item 5)', () => {
    const chatJid = jid(71);
    const floorMs = Date.now() - 600_000;
    const seedScope = (connectionId: string, baseMs: number, prefix: string) => {
      const batch = Array.from({length: 60}, (_, i) => ({
        id: `${prefix}-${i}`,
        chat_jid: chatJid,
        sender_jid: chatJid,
        content: `message ${i}`,
        timestamp: new Date(baseMs + i * 1000).toISOString(),
        is_from_me: false,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      }));
      messagesMod.upsertCachedMessages(DEV, chatJid, batch, {connectionId});
    };
    // A chat split between the legacy '' scope and the sealed scope:
    // 60 messages after the floor in each. The per-scope call caps
    // each at 50, so the batched call must return 100, not 50.
    // The legacy '' scope is seeded with enforcement off (seed only);
    // the call under test runs with FK=ON, as in production.
    dbMod.db.exec('PRAGMA foreign_keys = OFF');
    try {
      seedScope('', floorMs + 1000, 'legacy');
    } finally {
      dbMod.db.exec('PRAGMA foreign_keys = ON');
    }
    seedScope(connId, floorMs + 61_000, 'sealed');

    const splitRows = readMod.listCachedCustomerMessagesSinceMany([
      {connectionId: '', deviceId: DEV, chatJid, sinceMs: floorMs, scopeOrder: 0, chatOrder: 0},
      {connectionId: connId, deviceId: DEV, chatJid, sinceMs: floorMs, scopeOrder: 1, chatOrder: 0},
    ]);
    assert.equal(splitRows.length, 100);
    assert.equal(splitRows.filter((r) => r.scope_order === 0).length, 50);
    assert.equal(splitRows.filter((r) => r.scope_order === 1).length, 50);

    // The same chat listed twice (two scope orders over the SAME
    // connection — e.g. the batched reopen input holding one chat
    // under two scope hints): each target still gets its own 50-cap.
    // Without scope_order in the PARTITION BY, the two targets share
    // one window and the chat returns 50 rows in total.
    const sameConnRows = readMod.listCachedCustomerMessagesSinceMany([
      {connectionId: connId, deviceId: DEV, chatJid, sinceMs: floorMs, scopeOrder: 0, chatOrder: 1},
      {connectionId: connId, deviceId: DEV, chatJid, sinceMs: floorMs, scopeOrder: 1, chatOrder: 2},
    ]);
    assert.equal(sameConnRows.length, 100);
    assert.equal(sameConnRows.filter((r) => r.scope_order === 0).length, 50);
    assert.equal(sameConnRows.filter((r) => r.scope_order === 1).length, 50);
  });

  it('the batched reopen agrees with the per-chat reopen', () => {
    const nowMs = Date.now();
    const outcomes = new Map<string, string>();
    // Three scenarios, seeded identically twice: once for the per-chat
    // path, once for the batched path.
    const scenarios: Array<{suffix: number; kind: 'reopen' | 'stale' | 'rating'}> = [
      {suffix: 61, kind: 'reopen'},
      {suffix: 62, kind: 'stale'},
      {suffix: 63, kind: 'rating'},
    ];
    for (const mode of ['single', 'batch'] as const) {
      for (const {suffix, kind} of scenarios) {
        const n = mode === 'single' ? suffix : suffix + 10;
        const chatJid = jid(n);
        const closedAt = nowMs - 300_000;
        if (kind === 'rating') {
          dbMod.setSetting(`close_rating_enabled:${DEV}`, 'true');
        }
        // Claim + close 5 minutes ago.
        lifecycleMod.claimChat(agent, DEV, chatJid, {connectionId: connId});
        lifecycleMod.closeChat(agent, DEV, chatJid, {
          reason: 'Resolved',
          connectionId: connId,
        });
        // Backdate the close so messages land after it.
        dbMod.db
          .prepare('UPDATE chat_assignments SET closed_at = ? WHERE connection_id = ? AND device_id = ? AND chat_jid = ?')
          .run(new Date(closedAt).toISOString(), connId, DEV, chatJid);
        if (kind === 'rating') {
          const events = lifecycleMod.listChatLifecycleEvents(DEV, chatJid, 100, connId);
          const closeEvent = events.find((e) => e.event_type === 'closed')!;
          const claimed = dbMod.claimQueuedRating(closeEvent.id, nowMs);
          assert.ok(claimed, 'queued rating must be claimable');
          dbMod.markRatingPromptSent(closeEvent.id, 'prompt-msg-1', closedAt, closedAt + 48 * 60 * 60 * 1000);
        }
        const msgMs = kind === 'stale' ? closedAt - 60_000 : closedAt + 60_000;
        messagesMod.upsertCachedMessages(
          DEV,
          chatJid,
          [
            {
              id: `m-${n}-new`,
              chat_jid: chatJid,
              sender_jid: chatJid,
              content: kind === 'rating' ? '5' : 'Hello again',
              timestamp: new Date(msgMs).toISOString(),
              is_from_me: false,
              media_type: '',
              filename: '',
              url: '',
              file_length: 0,
            },
          ],
          {connectionId: connId},
        );
        const payload =
          mode === 'single'
            ? incomingMod.evaluateCachedCustomerMessageReopen(DEV, chatJid, {connectionId: connId})
            : incomingMod.evaluateCachedCustomerMessageReopens(
                [{device_id: DEV, chat_jid: chatJid, connectionId: connId}],
                {},
              )[0] ?? null;
        outcomes.set(`${mode}:${kind}`, payload ? 'reopened' : 'stayed-closed');
        const status = lifecycleMod.getChatLifecycleState(DEV, chatJid, connId).status;
        outcomes.set(`${mode}:${kind}:status`, status);
      }
    }
    for (const {kind} of scenarios) {
      assert.equal(
        outcomes.get(`batch:${kind}`),
        outcomes.get(`single:${kind}`),
        `batched vs per-chat must agree on ${kind}`,
      );
      assert.equal(
        outcomes.get(`batch:${kind}:status`),
        outcomes.get(`single:${kind}:status`),
        `status must agree on ${kind}`,
      );
    }
    assert.equal(outcomes.get('single:reopen'), 'reopened');
    assert.equal(outcomes.get('single:stale'), 'stayed-closed');
    assert.equal(outcomes.get('single:rating'), 'stayed-closed');
  });
});
