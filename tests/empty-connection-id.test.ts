import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 0.3 (X1, X2) — closing the '' family.
 *
 * - List assignment via the route stamps the resolved real connection
 *   (no '' rows from UI paths).
 * - Schedule ownership is keyed by (connection_id, schedule_id): two
 *   schedules with the same id on two connections have independent
 *   owners; deleting one owner's row never touches the other.
 * - A '' row that appears AFTER the backfill marker was set is still
 *   migrated on the next run (the marker must count '' first).
 * - The scoped-read '' fallback applies to the first connection only
 *   (pre-migration rows belong to it); other connections never see
 *   '' rows as their own.
 *
 * Only node/express/test modules are imported statically; server modules
 * are imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 * (A static server import — e.g. scoped-read — would open the default
 * ./gowa-lite.db before the env assignment runs; that exact bug
 * polluted the worktree dev DB once. scoped-read is imported
 * dynamically below for that reason.)
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-empty-conn-'));
const dbPath = path.join(tmpDir, 'empty-conn.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT = '201000000001@s.whatsapp.net';
const DEVICE = 'd1';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('empty-connection-id', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrate: typeof import('../server/db/migrate-multi-gateway.ts');
  let ownership: typeof import('../server/services/schedule-ownership.ts');
  let scopedRead: typeof import('../server/db/scoped-read.ts');
  let httpServer: Server;
  let base: string;
  let adminToken: string;
  let adminId: number;
  let user1Id: number;
  let user2Id: number;
  let connAId: string;
  let connBId: string;
  let listId: number;

  function countEmpty(table: string): number {
    return Number(
      (
        dbMod.db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE connection_id = ''`)
          .get() as {n: number}
      ).n,
    );
  }

  function insertLegacyMessageRow(id: string): void {
    // Task 3.2 (D5): the fresh schema enforces the connection FK, so a
    // legacy '' row can only be seeded with enforcement off — exactly how
    // a real pre-FK database looks.
    dbMod.db.exec('PRAGMA foreign_keys=OFF');
    try {
      insertLegacyMessageRowInner(id);
    } finally {
      dbMod.db.exec('PRAGMA foreign_keys=ON');
    }
  }

  // Task 3.9 (D12): seq is globally UNIQUE — each legacy row needs a
  // fresh value instead of the old hardcoded 1.
  let legacySeq = 0;

  function insertLegacyMessageRowInner(id: string): void {
    const nowMs = Date.now();
    const nowIso = new Date().toISOString();
    dbMod.db
      .prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, sender_jid, sender_display_name,
            content, timestamp, timestamp_ms, is_from_me, media_type, reactions_json,
            context_metadata, filename, url, file_length, is_revoked, is_unread_candidate,
            cached_at, updated_at, is_edited)
         VALUES ('', ?, ?, ?, ?, '201000000099@s.whatsapp.net', 'Legacy',
            'legacy message', ?, ?, 0, '', '[]', '', '', '', 0, 0, 0, ?, ?, 0)`,
      )
      .run(DEVICE, CHAT, id, ++legacySeq, nowIso, nowMs, nowMs, nowMs);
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

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrate = await import('../server/db/migrate-multi-gateway.ts');
    ownership = await import('../server/services/schedule-ownership.ts');
    scopedRead = await import('../server/db/scoped-read.ts');
    const listRoutes = await import('../server/routes/inbox-lists.ts');

    const admin = dbMod.createUser({
      username: 'emptyconnadmin',
      display_name: 'Empty Conn Admin',
      role: 'admin',
      password: 'x'.repeat(12),
    });
    adminId = admin.id;
    user1Id = dbMod.createUser({
      username: 'emptyconnagent1',
      display_name: 'Agent One',
      role: 'agent',
      password: 'x'.repeat(12),
    }).id;
    user2Id = dbMod.createUser({
      username: 'emptyconnagent2',
      display_name: 'Agent Two',
      role: 'agent',
      password: 'x'.repeat(12),
    }).id;
    adminToken = dbMod.createSession(adminId);

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: 'http://127.0.0.1:9/a'}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: 'http://127.0.0.1:9/b'}).id;

    // Device d1 is known on connection A only.
    dbMod.db
      .prepare('INSERT INTO user_device_access (connection_id, user_id, device_id) VALUES (?, ?, ?)')
      .run(connAId, adminId, DEVICE);
    listId = dbMod.createChatListForUser(adminId, 'empty-conn-list').id;

    const app = express();
    app.use(express.json());
    const router = express.Router();
    listRoutes.registerInboxListRoutes(router);
    app.use(router);
    httpServer = createServer(app);
    const port = await listen(httpServer);
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('no-new-empty-writes-via-ui-paths: list assignment via the route stamps the resolved connection', async () => {
    const {status, json} = await api(
      `/api/unified/chats/${DEVICE}/${encodeURIComponent(CHAT)}/lists`,
      'PUT',
      {list_ids: [listId]},
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    const rows = dbMod.db
      .prepare('SELECT connection_id, list_id FROM chat_list_items WHERE device_id = ? AND chat_jid = ?')
      .all(DEVICE, CHAT) as Array<{connection_id: string; list_id: number}>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.connection_id, connAId);
    assert.equal(countEmpty('chat_list_items'), 0);
  });

  it('record-created-schedule-ownership-stamps-connection: a new schedule is owned under its connection', async () => {
    const scheduleId = await ownership.recordCreatedScheduleOwnership(
      DEVICE,
      {phone: CHAT, message: 'hello', scheduled_at: '2026-12-02T10:00:00.000Z'},
      {schedule_id: 'sched-owned-a'},
      {id: adminId, display_name: 'Empty Conn Admin'},
      connAId,
    );
    assert.equal(scheduleId, 'sched-owned-a');
    const row = dbMod.db
      .prepare('SELECT connection_id FROM schedule_ownership WHERE schedule_id = ?')
      .get('sched-owned-a') as {connection_id: string} | undefined;
    assert.equal(row?.connection_id, connAId);
    assert.equal(countEmpty('schedule_ownership'), 0);
  });

  it('same-schedule-id-on-two-connections: owners are independent per connection', () => {
    dbMod.recordScheduleOwnership(DEVICE, 'sched-9', {id: user1Id, display_name: 'Agent One'}, CHAT, connAId);
    dbMod.recordScheduleOwnership(DEVICE, 'sched-9', {id: user2Id, display_name: 'Agent Two'}, CHAT, connBId);
    const user1 = dbMod.getUserById(user1Id)!;
    const user2 = dbMod.getUserById(user2Id)!;
    assert.equal(ownership.canManageSchedule(user1, DEVICE, 'sched-9', connAId), true);
    assert.equal(ownership.canManageSchedule(user1, DEVICE, 'sched-9', connBId), false);
    assert.equal(ownership.canManageSchedule(user2, DEVICE, 'sched-9', connBId), true);
    assert.equal(ownership.canManageSchedule(user2, DEVICE, 'sched-9', connAId), false);

    // Deleting B's owner must not touch A's row.
    dbMod.deleteScheduleOwnership('sched-9', connBId);
    const remaining = dbMod.db
      .prepare('SELECT connection_id FROM schedule_ownership WHERE schedule_id = ?')
      .all('sched-9') as Array<{connection_id: string}>;
    assert.deepEqual(
      remaining.map((r) => r.connection_id),
      [connAId],
    );
  });

  it('new-empty-row-migrates-on-next-boot: the backfill marker counts empty rows first', () => {
    insertLegacyMessageRow('m-empty-1');
    const first = migrate.backfillLegacyConnectionIds();
    assert.equal(first.status, 'backfilled');
    assert.equal(first.connectionId, connAId);
    assert.equal(countEmpty('cached_messages'), 0);
    assert.ok(dbMod.getSetting(migrate.BACKFILL_MARKER_KEY), 'marker must be set');

    // A '' row arrives AFTER the backfill (e.g. a restore from a
    // pre-migration backup): the next run must migrate it, not answer
    // 'already-backfilled'.
    insertLegacyMessageRow('m-empty-2');
    assert.equal(countEmpty('cached_messages'), 1);
    const second = migrate.backfillLegacyConnectionIds();
    assert.equal(second.status, 'backfilled');
    assert.equal(countEmpty('cached_messages'), 0);
    const row = dbMod.db
      .prepare('SELECT connection_id FROM cached_messages WHERE id = ?')
      .get('m-empty-2') as {connection_id: string} | undefined;
    assert.equal(row?.connection_id, connAId);
  });

  it('scoped-read-fallback-only-for-first-connection: empty rows are the first connection’s, never another’s', () => {
    const {scopedChatTripleParams, scopedDevicePairParams} = scopedRead;
    const forB = scopedChatTripleParams([{connection_id: connBId, device_id: DEVICE, chat_jid: CHAT}]);
    assert.ok(forB, 'params must be built for B');
    assert.ok(!forB.params.includes(''), 'no empty fallback triple for connection B');
    const forA = scopedChatTripleParams([{connection_id: connAId, device_id: DEVICE, chat_jid: CHAT}]);
    assert.ok(forA, 'params must be built for A');
    assert.ok(forA.params.includes(''), 'first connection keeps the legacy empty fallback');

    const pairsB = scopedDevicePairParams([{connectionId: connBId, deviceId: DEVICE}]);
    assert.ok(pairsB, 'pair params must be built for B');
    assert.ok(!pairsB.params.includes(''), 'no empty fallback pair for connection B');
    const pairsA = scopedDevicePairParams([{connectionId: connAId, deviceId: DEVICE}]);
    assert.ok(pairsA, 'pair params must be built for A');
    assert.ok(pairsA.params.includes(''), 'first connection keeps the legacy empty fallback');
  });

  it('scoped-read-fallback-pinned-to-legacy-owner: disabling the legacy connection never moves the fallback', () => {
    // Review fix 7 (follow-up): the migration marker names connection
    // B as the legacy owner, while A is still first-enabled-now. The
    // '' fallback must follow the MARKER (B), not the first-enabled
    // connection (A) — otherwise disabling the legacy connection would
    // leak its rows onto another gateway.
    dbMod.db
      .prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('multi_gateway_migrated_v1', ?, datetime('now'))")
      .run(JSON.stringify({connection_id: connBId, migrated_at: new Date().toISOString()}));
    assert.equal(scopedRead.legacyOwnerConnectionId(), connBId);

    const {scopedChatTripleParams} = scopedRead;
    const forA = scopedChatTripleParams([{connection_id: connAId, device_id: DEVICE, chat_jid: CHAT}]);
    assert.ok(forA, 'params must be built for A');
    assert.ok(!forA.params.includes(''), 'first-enabled A must NOT keep the fallback once the owner is pinned to B');
    const forB = scopedChatTripleParams([{connection_id: connBId, device_id: DEVICE, chat_jid: CHAT}]);
    assert.ok(forB, 'params must be built for B');
    assert.ok(forB.params.includes(''), 'the pinned legacy owner B keeps the fallback');
  });
});
