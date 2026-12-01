import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Phase 1.6 — multi-gateway collision tests (composite identity).
 *
 * Scenario: device `d1` exists on TWO gateways (A and B) with the same
 * chat `j1@s.whatsapp.net`. Every family below writes the same
 * (device, chat[, id]) on both connections and asserts the two rows
 * stay apart. Before phase 1 the message test failed with
 * `expected 2 stored messages, got 1` (the second write overwrote the
 * first on the bare `device_id` key); after phase 1 all families pass.
 *
 * The mock-pair check (0.1) runs first: gateway B answers /devices with
 * its own identity and also lists `d1`.
 */
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-multi-collision-'));
const dbPath = path.join(tmpDir, 'collision.db');
process.env.GOWA_LITE_DB_PATH = dbPath;

const deviceId = 'd1';
const chatJid = 'j1@s.whatsapp.net';
const connA = 'conn-a';
const connB = 'conn-b';

describe('multi-gateway collision (phase 1.6 — composite identity)', () => {
  let dbMod: typeof import('../server/db.ts');
  let lifecycleRepoMod: typeof import('../server/db/lifecycle-repo.ts');
  let pair: MockGowaPair;

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    lifecycleRepoMod = await import('../server/db/lifecycle-repo.ts');
    pair = await startMockGowaPair();
    // Task 3.2 (D5): the tests below write repo rows under the literal
    // ids 'conn-a'/'conn-b' — the FK on connection_id refuses ids with
    // no gowa_connections row. Register both ids as real connections
    // (with the mock gateways' URLs) so every assertion stays verbatim.
    const nowIso = new Date().toISOString();
    for (const [id, url] of [
      [connA, pair.a.baseUrl],
      [connB, pair.b.baseUrl],
    ] as const) {
      dbMod.db
        .prepare(
          `INSERT INTO gowa_connections (id, name, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(id, `Gateway ${id === connA ? 'A' : 'B'}`, url, nowIso, nowIso);
    }
  });

  after(async () => {
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('mock gateways A and B both list device d1 with different identities', async () => {
    for (const gateway of [pair.a, pair.b]) {
      const res = await fetch(gateway.baseUrl + '/devices');
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        results: Array<{id: string; jid: string}>;
      };
      const d1 = body.results.find((d) => d.id === 'd1');
      assert.ok(d1, `${gateway.name} must list d1`);
    }
    const jidA = pair.a.devices.find((d) => d.id === 'd1')!.jid;
    const jidB = pair.b.devices.find((d) => d.id === 'd1')!.jid;
    assert.notEqual(jidA, jidB, 'the two d1 devices must have different JIDs');
    const infoA = (await (await fetch(pair.a.baseUrl + '/app/info')).json()) as {
      results: {version: string};
    };
    const infoB = (await (await fetch(pair.b.baseUrl + '/app/info')).json()) as {
      results: {version: string};
    };
    assert.notEqual(infoA.results.version, infoB.results.version);
  });

  it('messages: keeps two different messages with the same (device, chat, id) apart', () => {
    const stamp = new Date().toISOString();
    const payload = (content: string) => ({
      id: 'm1',
      chat_jid: chatJid,
      sender_jid: '201000000101@s.whatsapp.net',
      content,
      timestamp: stamp,
      is_from_me: false,
      media_type: '',
      filename: '',
      url: '',
      file_length: 0,
    });
    dbMod.upsertCachedMessages(deviceId, chatJid, [payload('رسالة من البوابة A')], {connectionId: connA});
    dbMod.upsertCachedMessages(deviceId, chatJid, [payload('رسالة من البوابة B')], {connectionId: connB});

    const rows = dbMod.queryAll<{connection_id: string; content: string}>(
      'SELECT connection_id, content FROM cached_messages WHERE device_id = ? AND chat_jid = ? AND id = ?',
      deviceId,
      chatJid,
      'm1',
    );
    // Two distinct messages (one per gateway) must coexist.
    assert.equal(rows.length, 2, `expected 2 stored messages, got ${rows.length}`);
    const byConnection = new Map(rows.map((r) => [r.connection_id, r.content]));
    assert.equal(byConnection.get(connA), 'رسالة من البوابة A');
    assert.equal(byConnection.get(connB), 'رسالة من البوابة B');
  });

  it('avatars: the same contact keeps a different avatar per connection', () => {
    dbMod.upsertCachedAvatar({
      deviceId, jid: chatJid, avatarUrl: 'https://a.example/avatar.jpg',
      imageBlob: null, contentType: '', status: 'ok', connectionId: connA,
    });
    dbMod.upsertCachedAvatar({
      deviceId, jid: chatJid, avatarUrl: 'https://b.example/avatar.jpg',
      imageBlob: null, contentType: '', status: 'ok', connectionId: connB,
    });
    assert.equal(dbMod.getCachedAvatar(deviceId, chatJid, connA)?.avatar_url, 'https://a.example/avatar.jpg');
    assert.equal(dbMod.getCachedAvatar(deviceId, chatJid, connB)?.avatar_url, 'https://b.example/avatar.jpg');
  });

  it('close ratings: two pending ratings for the same chat coexist (no UNIQUE violation)', () => {
    const now = Date.now();
    const farFuture = now + 24 * 60 * 60 * 1000;
    const closedAt = new Date().toISOString();
    for (const [conn, closedEventId] of [[connA, 9001], [connB, 9002]] as const) {
      lifecycleRepoMod.upsertChatAssignmentRow({
        deviceId, chatJid, connectionId: conn, status: 'closed',
        assignedUserId: null, assignedAt: null, claimedAt: null,
        closedById: null, closedAt, closeReason: 'done',
        cachedTitle: '', lastActivityMs: now, updatedAt: now,
      });
      dbMod.insertQueuedRating(deviceId, chatJid, closedEventId, farFuture, undefined, conn);
    }
    // Promoting both to 'pending' is what the old partial UNIQUE index
    // (device_id, chat_jid) WHERE status = 'pending' used to reject.
    assert.equal(dbMod.claimQueuedRating(9001, now)?.connection_id, connA);
    assert.equal(dbMod.claimQueuedRating(9002, now)?.connection_id, connB);
    dbMod.markRatingPromptSent(9001, 'prompt-a', now, farFuture);
    dbMod.markRatingPromptSent(9002, 'prompt-b', now, farFuture);
    const pending = dbMod.queryAll<{connection_id: string}>(
      "SELECT connection_id FROM chat_close_ratings WHERE device_id = ? AND chat_jid = ? AND status = 'pending'",
      deviceId, chatJid,
    );
    assert.deepEqual(pending.map((r) => r.connection_id).sort(), [connA, connB]);
  });

  it('preferences: mute and favourite are independent per connection', () => {
    const agentRole = dbMod.listRoles().find((r) => r.slug === 'agent')!;
    const user = dbMod.createUser({
      username: 'collision_u1', display_name: 'Collision User 1',
      role: 'agent', role_id: agentRole.id, allowed_device_ids: [],
      password: ['collision', 'test', 'pw'].join('-'),
    });
    const now = Date.now();
    dbMod.setUserChatMute(user.id, deviceId, chatJid, 'always', now, connA);
    dbMod.setUserChatMute(user.id, deviceId, chatJid, '8h', now, connB);
    // Two distinct scoped mute keys — the same chat muted differently.
    assert.deepEqual(
      dbMod.getUserMutedChatKeys(user.id).sort(),
      [`${connA}::${deviceId}::${chatJid}`, `${connB}::${deviceId}::${chatJid}`],
    );
    dbMod.setUserChatFavourite(user.id, deviceId, chatJid, true, now, connA);
    dbMod.setUserChatFavourite(user.id, deviceId, chatJid, false, now, connB);
    const favs = dbMod.queryAll<{connection_id: string; is_favourite: number}>(
      'SELECT connection_id, is_favourite FROM user_chat_preferences WHERE user_id = ? AND device_id = ? AND chat_jid = ?',
      user.id, deviceId, chatJid,
    );
    const byConnection = new Map(favs.map((r) => [r.connection_id, r.is_favourite]));
    assert.equal(byConnection.get(connA), 1);
    assert.equal(byConnection.get(connB), 0);
  });

  it('business hours: the same device keeps different windows per connection', () => {
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true, utc_offset_min: 180, away_messages: ['خارج أوقات العمل — A'],
      min_delay_min: 1, max_delay_min: 5,
      windows: [{days: [6], start_time: '08:00', end_time: '15:00'}],
    }, connA);
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: false, utc_offset_min: 60, away_messages: ['خارج أوقات العمل — B'],
      min_delay_min: 2, max_delay_min: 9,
      windows: [{days: [0], start_time: '09:00', end_time: '12:00'}],
    }, connB);
    const settingsA = dbMod.getBusinessHoursSettings(deviceId, connA);
    const settingsB = dbMod.getBusinessHoursSettings(deviceId, connB);
    assert.equal(settingsA.enabled, true);
    assert.deepEqual(settingsA.away_messages, ['خارج أوقات العمل — A']);
    assert.equal(settingsA.windows[0]?.start_time, '08:00');
    assert.equal(settingsB.enabled, false);
    assert.deepEqual(settingsB.away_messages, ['خارج أوقات العمل — B']);
    assert.equal(settingsB.windows[0]?.start_time, '09:00');
  });

  it('call logs: the same call_id is recorded once per connection', () => {
    const now = Date.now();
    const createdAt = new Date().toISOString();
    const details = {callId: 'c1', callerJid: '201000000001@s.whatsapp.net', callerName: 'Caller'};
    assert.equal(dbMod.beginCallRejection(deviceId, details, createdAt, now, connA), true);
    assert.equal(dbMod.beginCallRejection(deviceId, details, createdAt, now, connB), true);
    assert.equal(dbMod.listRecentCallRejections(deviceId, connA).length, 1);
    assert.equal(dbMod.listRecentCallRejections(deviceId, connB).length, 1);
    assert.equal(dbMod.listRecentCallRejections(deviceId, connA)[0]?.call_id, 'c1');
  });

  it('lifecycle: the same chat keeps an independent timeline per connection', () => {
    lifecycleRepoMod.insertChatLifecycleEventRow({
      deviceId, chatJid, connectionId: connA,
      eventType: 'claimed', actorUserId: null, actorName: 'A',
    });
    lifecycleRepoMod.insertChatLifecycleEventRow({
      deviceId, chatJid, connectionId: connB,
      eventType: 'closed', actorUserId: null, actorName: 'B',
    });
    const eventsA = lifecycleRepoMod.listChatLifecycleEventRows(deviceId, chatJid, 100, connA);
    const eventsB = lifecycleRepoMod.listChatLifecycleEventRows(deviceId, chatJid, 100, connB);
    assert.equal(eventsA.length, 1);
    assert.equal(eventsA[0]?.event_type, 'claimed');
    assert.equal(eventsB.length, 1);
    assert.equal(eventsB[0]?.event_type, 'closed');
  });
});
