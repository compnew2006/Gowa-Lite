import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Track D1: analytics aggregation against a temp DB (in-process).
 *
 * Follows tests/canned-responses-repo.test.ts: GOWA_LITE_DB_PATH is set
 * before the server/db.ts import so the schema is created against the temp
 * file. This file never spawns a server (each test file runs in its own
 * process).
 *
 * "Today" is fixed: Saturday 2026-11-28 15:00 Riyadh == 12:00 UTC.
 */

// Saturday 2026-11-28 15:00 Riyadh == 12:00 UTC.
const NOW_MS = Date.UTC(2026, 10, 28, 12, 0, 0);
const TODAY_1000Z = Date.UTC(2026, 10, 28, 10, 0, 0);
const TODAY_1030Z = Date.UTC(2026, 10, 28, 10, 30, 0);
const TODAY_1100Z = Date.UTC(2026, 10, 28, 11, 0, 0);
// Friday 2026-11-27 13:00 Riyadh — yesterday on the dashboard.
const YESTERDAY_1000Z = Date.UTC(2026, 10, 27, 10, 0, 0);

describe('analytics service', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-analytics-service-'));
  const dbPath = path.join(tmpDir, 'service.db');
  let dbMod: typeof import('../server/db.ts');
  let serviceMod: typeof import('../server/services/analytics-service.ts');

  before(async () => {
    process.env.GOWA_LITE_DB_PATH = dbPath;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    serviceMod = await import('../server/services/analytics-service.ts');
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('returns zeros and no agents on an empty database', () => {
    assert.deepEqual(serviceMod.getAnalyticsOverview(NOW_MS), {
      day: '2026-11-28',
      openChats: 0,
      waitingChats: 0,
      closedToday: 0,
      messagesReceivedToday: 0,
      messagesSentToday: 0,
    });
    assert.deepEqual(serviceMod.getAnalyticsAgents(NOW_MS), []);
  });

  describe('with fixture data', () => {
    let adminId = 0;
    let agent1Id = 0;
    let agent2Id = 0;

    before(() => {
      // Task 3.2 (D5): this fixture seeds rows without a connection_id
      // (the '' default) — the analytics counts are connection-agnostic,
      // so the rows are seeded with FK enforcement off, exactly how a
      // real pre-FK database looks. Enforcement is restored before the
      // function returns.
      dbMod.db.exec('PRAGMA foreign_keys=OFF');
      try {
        seedFixtureData();
      } finally {
        dbMod.db.exec('PRAGMA foreign_keys=ON');
      }
    });

    function seedFixtureData(): void {
      const db = dbMod.db;
      const agentRole = db
        .prepare("SELECT id FROM roles WHERE slug = 'agent'")
        .get() as {id: number};
      const adminRole = db
        .prepare("SELECT id FROM roles WHERE slug = 'admin'")
        .get() as {id: number};
      const insertUser = db.prepare(
        `INSERT INTO users (username, display_name, role, password_hash, is_active, created_at, role_id)
         VALUES (?, ?, ?, 'x', ?, '2026-11-28T00:00:00.000Z', ?)`,
      );
      adminId = Number(insertUser.run('admin', 'المسؤول', 'admin', 1, adminRole.id).lastInsertRowid);
      agent1Id = Number(
        insertUser.run('agent-ahmed', 'أحمد', 'agent', 1, agentRole.id).lastInsertRowid,
      );
      agent2Id = Number(
        insertUser.run('agent-sara', 'سارة', 'agent', 1, agentRole.id).lastInsertRowid,
      );
      // Inactive agent: must never appear in the agents table.
      insertUser.run('agent-old', 'قديم', 'agent', 0, agentRole.id);

      const insertAssignment = db.prepare(
        `INSERT INTO chat_assignments
           (device_id, chat_jid, status, assigned_user_id, cached_title, last_activity_ms, updated_at)
         VALUES ('dev-1', ?, ?, ?, '', 0, 0)`,
      );
      insertAssignment.run('a@s.whatsapp.net', 'open', agent1Id);
      insertAssignment.run('b@s.whatsapp.net', 'open', agent2Id);
      insertAssignment.run('c@s.whatsapp.net', 'open', null);
      insertAssignment.run('d@s.whatsapp.net', 'pending', null);
      insertAssignment.run('e@s.whatsapp.net', 'pending', agent1Id);
      insertAssignment.run('f@s.whatsapp.net', 'closed', agent1Id);

      const insertEvent = db.prepare(
        `INSERT INTO chat_lifecycle_events
           (device_id, chat_jid, event_type, actor_user_id, actor_name, created_at, created_at_ms)
         VALUES ('dev-1', ?, 'closed', ?, ?, '2026-11-28T10:00:00.000Z', ?)`,
      );
      insertEvent.run('f@s.whatsapp.net', agent1Id, 'أحمد', TODAY_1000Z);
      insertEvent.run('g@s.whatsapp.net', agent2Id, 'سارة', TODAY_1030Z);
      // Same chat closed twice today by the same agent: one chat, not two.
      insertEvent.run('f@s.whatsapp.net', agent1Id, 'أحمد', TODAY_1100Z);
      // Yesterday's close: not today.
      insertEvent.run('h@s.whatsapp.net', agent1Id, 'أحمد', YESTERDAY_1000Z);
      // System close (no actor): counts in the overview, not per-agent.
      insertEvent.run('i@s.whatsapp.net', null, '', TODAY_1000Z);

      const insertMessage = db.prepare(
        `INSERT INTO cached_messages
           (device_id, chat_jid, id, seq, sender_jid, content, timestamp_ms, is_from_me, is_revoked, cached_at, updated_at)
         VALUES ('dev-1', 'a@s.whatsapp.net', ?, ?, '', '', ?, ?, ?, 0, 0)`,
      );
      insertMessage.run('m1', 1, TODAY_1000Z, 0, 0);
      insertMessage.run('m2', 2, TODAY_1030Z, 0, 0);
      insertMessage.run('m3', 3, TODAY_1100Z, 0, 0);
      insertMessage.run('m4', 4, TODAY_1000Z, 1, 0);
      insertMessage.run('m5', 5, TODAY_1030Z, 1, 0);
      // Revoked message: no longer in the conversation, not counted.
      insertMessage.run('m6', 6, TODAY_1000Z, 0, 1);
      // Yesterday's traffic: not today.
      insertMessage.run('m7', 7, YESTERDAY_1000Z, 0, 0);
      insertMessage.run('m8', 8, YESTERDAY_1000Z, 0, 0);
      insertMessage.run('m9', 9, YESTERDAY_1000Z, 1, 0);
      insertMessage.run('m10', 10, YESTERDAY_1000Z, 1, 0);
      // No timestamp: never counted as today.
      insertMessage.run('m11', 11, 0, 0, 0);
    }

    it('counts open, waiting and closed-today chats from the right sources', () => {
      const overview = serviceMod.getAnalyticsOverview(NOW_MS);
      assert.equal(overview.day, '2026-11-28');
      // A, B, C are open (E is pending, F is closed).
      assert.equal(overview.openChats, 3);
      // Only D is pending with nobody assigned (E is pending but claimed).
      assert.equal(overview.waitingChats, 1);
      // F, G, I closed today (F twice = one chat; H was yesterday).
      assert.equal(overview.closedToday, 3);
    });

    it('counts only non-revoked messages inside the Riyadh day', () => {
      const overview = serviceMod.getAnalyticsOverview(NOW_MS);
      // m1–m3 received (m6 revoked, m7–m8 yesterday, m11 has no timestamp).
      assert.equal(overview.messagesReceivedToday, 3);
      // m4–m5 sent (m9–m10 yesterday).
      assert.equal(overview.messagesSentToday, 2);
    });

    it('lists one row per active non-admin user with assigned-now and closed-today', () => {
      const agents = serviceMod.getAnalyticsAgents(NOW_MS);
      // Admin and the inactive agent never appear.
      assert.equal(agents.length, 2);
      const ahmed = agents.find((row) => row.userId === agent1Id);
      const sara = agents.find((row) => row.userId === agent2Id);
      assert.ok(ahmed);
      assert.equal(ahmed.username, 'agent-ahmed');
      assert.equal(ahmed.displayName, 'أحمد');
      assert.equal(ahmed.assignedNow, 1);
      // F closed twice today = one chat.
      assert.equal(ahmed.closedToday, 1);
      assert.ok(sara);
      assert.equal(sara.username, 'agent-sara');
      assert.equal(sara.displayName, 'سارة');
      assert.equal(sara.assignedNow, 1);
      assert.equal(sara.closedToday, 1);
      void adminId;
    });
  });
});
