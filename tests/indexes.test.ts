import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';

/**
 * Task 3.1 (D7) — missing indexes.
 *
 * - `listPendingCatchupChats` (server/db/messages-read-repo.ts) filters
 *   `needs_catchup = 1` with no index: every inbox poll scans the whole
 *   `chat_sync_state` table (+ temp B-tree for the ORDER BY).
 * - `getAccountRatingRows` (server/db/close-rating-repo.ts) filters by
 *   `device_id` + `status = 'rated'`, but `idx_close_rating_report`
 *   starts with `connection_id`, so the planner only manages a full
 *   index SCAN (`SCAN ... USING INDEX`), never a SEARCH.
 *
 * Both queries must use an index (SEARCH, no bare SCAN) and return the
 * same rows as a full scan would.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-indexes-'));
const dbPath = path.join(tmpDir, 'indexes.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CATCHUP_SQL = `SELECT connection_id,
            device_id,
            chat_jid,
            catchup_prev_ms AS prev_last_message_ms,
            last_message_ms AS new_last_message_ms
     FROM chat_sync_state
     WHERE needs_catchup = 1
     ORDER BY last_message_ms DESC
     LIMIT ?`;

const RATING_SUMMARY_SQL = `SELECT COUNT(score) AS count, AVG(score) AS average
     FROM chat_close_ratings
     WHERE (connection_id = ? OR (? = 1 AND connection_id = '')) AND device_id = ? AND status = 'rated'`;

const RATING_RECENT_SQL = `SELECT r.closed_event_id AS id,
            r.score,
            r.rated_at,
            r.chat_jid,
            r.rated_user_id AS user_id,
            COALESCE(u.display_name, NULLIF(r.rated_user_name, ''), '') AS user_name
     FROM chat_close_ratings r
     LEFT JOIN users u ON u.id = r.rated_user_id
     WHERE (r.connection_id = ? OR (? = 1 AND r.connection_id = '')) AND r.device_id = ? AND r.status = 'rated'
     ORDER BY r.rated_at DESC, r.closed_event_id DESC LIMIT 10`;

const RATING_BY_USER_SQL = `SELECT r.rated_user_id AS user_id,
            COALESCE(u.display_name, NULLIF(r.rated_user_name, ''), '') AS user_name,
            COUNT(r.score) AS count,
            AVG(r.score) AS average
     FROM chat_close_ratings r
     LEFT JOIN users u ON u.id = r.rated_user_id
     WHERE (r.connection_id = ? OR (? = 1 AND r.connection_id = '')) AND r.device_id = ? AND r.status = 'rated'
     GROUP BY r.rated_user_id, user_name
     ORDER BY count DESC, average DESC`;

function planLines(db: DatabaseSync, sql: string, ...params: Array<string | number>): string[] {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{detail: string}>;
  return rows.map((row) => row.detail);
}

function assertUsesIndex(plan: string[], tablePattern: RegExp, indexName: string): void {
  for (const line of plan) {
    // Any SCAN of the target table (by name or alias) means the index
    // is not serving the query — a full index scan is still a scan.
    if (line.startsWith('SCAN ') && tablePattern.test(line)) {
      assert.fail(`expected no SCAN of the target table, got plan: ${plan.join(' | ')}`);
    }
  }
  assert.ok(
    plan.some((line) => line.includes(`USING INDEX ${indexName}`)),
    `expected plan to use ${indexName}, got plan: ${plan.join(' | ')}`,
  );
}

describe('indexes (D7)', () => {
  let dbMod: typeof import('../server/db.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const db = dbMod.db;
    // One admin user for the rating JOINs.
    dbMod.createUser({username: 'admin', display_name: 'Admin', role: 'admin', password: 'test-password-123'});
    // The connection the seeded rows belong to (task 3.2 FK: rows without
    // a connection are refused at once).
    db.prepare(
      `INSERT INTO gowa_connections
         (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
       VALUES ('conn-a', 'A', 'http://127.0.0.1:3000', '', '', '', 1, 'connected', '', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    ).run();
    // 300 sync rows across 3 devices; 30 flagged needs_catchup.
    const insertSync = db.prepare(
      `INSERT INTO chat_sync_state
         (connection_id, device_id, chat_jid, last_message_time, last_message_ms,
          needs_catchup, catchup_prev_ms, updated_at)
       VALUES (?, ?, ?, '', ?, ?, 0, ?)`,
    );
    const now = Date.now();
    for (let i = 0; i < 300; i++) {
      const device = `d${i % 3}`;
      const flagged = i % 10 === 0 ? 1 : 0;
      insertSync.run('conn-a', device, `chat${i}@s.whatsapp.net`, 1_000_000 + i * 1000, flagged, now);
    }
    // 200 rating rows: 120 rated on d0 (the device under test), the rest
    // queued/pending or on other devices.
    const insertRating = db.prepare(
      `INSERT INTO chat_close_ratings
         (closed_event_id, connection_id, device_id, chat_jid, rated_user_id,
          rated_user_name, status, expires_at, score, rated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 200; i++) {
      const device = i < 120 ? 'd0' : `d${i % 3}`;
      const status = i % 4 === 0 ? 'queued' : 'rated';
      const score = status === 'rated' ? (i % 5) + 1 : null;
      insertRating.run(
        10_000 + i,
        'conn-a',
        device,
        `chat${i}@s.whatsapp.net`,
        1,
        '',
        status,
        now + 3_600_000,
        score,
        `2026-12-01T0${i % 10}:00:00.000Z`,
      );
    }
    // Planner statistics so EXPLAIN reflects a realistic table size.
    db.exec('ANALYZE');
  });

  after(() => {
    dbMod.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('listPendingCatchupChats uses an index, not a full scan', () => {
    const plan = planLines(dbMod.db, CATCHUP_SQL, 10);
    assertUsesIndex(plan, /\bchat_sync_state\b/, 'idx_chat_sync_state_needs_catchup');
  });

  it('listPendingCatchupChats returns the flagged chats in order', () => {
    const rows = dbMod.listPendingCatchupChats(10);
    assert.equal(rows.length, 10);
    assert.ok(rows.every((row) => row.chat_jid.startsWith('chat')));
    const times = rows.map((row) => row.new_last_message_ms);
    assert.deepEqual(times, [...times].sort((a, b) => b - a));
    // The newest flagged chat is chat290 (i = 290, flagged, highest ms).
    assert.equal(rows[0]?.chat_jid, 'chat290@s.whatsapp.net');
  });

  it('getAccountRatingRows summary uses an index, not a full scan', () => {
    const plan = planLines(dbMod.db, RATING_SUMMARY_SQL, 'conn-a', 1, 'd0');
    assertUsesIndex(plan, /\b(chat_close_ratings|r)\b/, 'idx_close_rating_device_status');
  });

  it('getAccountRatingRows recent/byUser use an index, not a full scan', () => {
    assertUsesIndex(planLines(dbMod.db, RATING_RECENT_SQL, 'conn-a', 1, 'd0'), /\b(chat_close_ratings|r)\b/, 'idx_close_rating_device_status');
    assertUsesIndex(planLines(dbMod.db, RATING_BY_USER_SQL, 'conn-a', 1, 'd0'), /\b(chat_close_ratings|r)\b/, 'idx_close_rating_device_status');
  });

  it('getAccountRatingRows returns the same rows as a full scan', () => {
    const {summary, recent, byUser} = dbMod.getAccountRatingRows('d0', 'conn-a');
    // 120 rows on d0 from i < 120 (90 rated) + 27 more on d0 from i >= 120
    // with i % 3 === 0 (20 rated) = 110 rated.
    assert.equal(summary.count, 110);
    assert.ok(summary.average !== null && summary.average > 1 && summary.average < 5);
    assert.equal(recent.length, 10);
    assert.equal(byUser.length, 1);
    assert.equal(byUser[0]?.count, 110);
    // Cross-check against a brute-force count (no index involved).
    const brute = dbMod.db.prepare(
      `SELECT COUNT(score) AS count FROM chat_close_ratings
       WHERE connection_id = 'conn-a' AND device_id = 'd0' AND status = 'rated'`,
    ).get() as {count: number};
    assert.equal(summary.count, brute.count);
  });
});
