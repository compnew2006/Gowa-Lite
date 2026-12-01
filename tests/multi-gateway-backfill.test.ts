import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Stage 6 convergence (item 4) — the '' backfill migration.
 *
 * A generated DB: two connections (A first), one legacy '' row in every
 * one of the 23 device tables, one '' row that collides with a real A
 * row (same key), and one real B row that must be untouched.
 *
 * Expected: '' rows are stamped to the first connection; the colliding
 * '' row is dropped (the real row already holds that key); row counts
 * reconcile (after = before − dropped); a re-run is a no-op.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-backfill-'));
const dbPath = path.join(tmpDir, 'backfill.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT = '201000000001@s.whatsapp.net';
const CHAT2 = '201000000002@s.whatsapp.net';

const DEVICE_TABLES = [
  'cached_messages',
  'chat_sync_state',
  'chat_assignments',
  'chat_device_states',
  'user_chat_read_states',
  'user_device_access',
  'message_reaction_changes',
  'contact_avatars',
  'user_chat_preferences',
  'call_auto_reject_logs',
  'away_reply_log',
  'chat_list_items',
  'device_business_settings',
  'device_daily_reset_settings',
  'conversation_notes',
  'note_edit_history',
  'chat_lifecycle_events',
  'business_hour_windows',
  'pending_away_replies',
  'chat_close_ratings',
  'schedule_ownership',
  // Task 3.2 (D5): the idempotency table carries a connection_id and is
  // in the repo's DEVICE_TABLES.
  'sent_message_idempotency',
  // Task 3.3 (D6): the deletion tombstone is a device table too.
  'deleted_chats',
];

describe('multi-gateway-backfill', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrate: typeof import('../server/db/migrate-multi-gateway.ts');
  let connAId: string;
  let connBId: string;

  function countEmpty(table: string): number {
    return Number(
      (
        dbMod.db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE connection_id = ''`)
          .get() as {n: number}
      ).n,
    );
  }

  function countTotal(table: string): number {
    return Number(
      (dbMod.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n: number}).n,
    );
  }

  function seedLegacyRows(): void {
    // Task 3.2 (D5): the fresh schema now enforces the connection FK, so
    // legacy '' rows can only be seeded with enforcement off — exactly
    // how a real pre-FK database looks. Enforcement is restored before
    // the function returns.
    dbMod.db.exec('PRAGMA foreign_keys=OFF');
    try {
      seedLegacyRowsInner();
    } finally {
      dbMod.db.exec('PRAGMA foreign_keys=ON');
    }
  }

  function seedLegacyRowsInner(): void {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const run = (sql: string, ...params: Array<string | number | null>): void => {
      dbMod.db.prepare(sql).run(...params);
    };
    run(
      `INSERT INTO cached_messages
         (connection_id, device_id, chat_jid, id, seq, sender_jid, sender_display_name,
          content, timestamp, timestamp_ms, is_from_me, media_type, reactions_json,
          context_metadata, filename, url, file_length, is_revoked, is_unread_candidate,
          cached_at, updated_at, is_edited)
       VALUES ('', 'd1', ?, 'm-backfill-1', 1, '201000000099@s.whatsapp.net', 'Legacy',
          'legacy message', ?, ?, 0, '', '[]', '', '', '', 0, 0, 0, ?, ?, 0)`,
      CHAT,
      nowIso,
      nowMs,
      nowMs,
      nowMs,
    );
    run(
      `INSERT INTO chat_sync_state
         (connection_id, device_id, chat_jid, last_message_time, last_message_ms,
          needs_catchup, catchup_prev_ms, updated_at, has_messages)
       VALUES ('', 'd1', ?, ?, ?, 0, 0, ?, NULL)`,
      CHAT,
      nowIso,
      nowMs,
      nowMs,
    );
    run(
      `INSERT INTO chat_assignments
         (connection_id, device_id, chat_jid, status, assigned_user_id, assigned_at,
          claimed_at, closed_by_id, closed_at, close_reason, cached_title,
          last_activity_ms, updated_at)
       VALUES ('', 'd1', ?, 'pending', NULL, NULL, NULL, NULL, NULL, '', '', 0, ?)`,
      CHAT,
      nowMs,
    );
    // Collision: the same (device, chat) already has a real A row — the
    // '' row is shadowed and must be dropped, not stamped.
    run(
      `INSERT INTO chat_assignments
         (connection_id, device_id, chat_jid, status, assigned_user_id, assigned_at,
          claimed_at, closed_by_id, closed_at, close_reason, cached_title,
          last_activity_ms, updated_at)
       VALUES ('', 'd1', ?, 'pending', NULL, NULL, NULL, NULL, NULL, '', '', 0, ?)`,
      CHAT2,
      nowMs,
    );
    run(
      `INSERT INTO chat_assignments
         (connection_id, device_id, chat_jid, status, assigned_user_id, assigned_at,
          claimed_at, closed_by_id, closed_at, close_reason, cached_title,
          last_activity_ms, updated_at)
       VALUES (?, 'd1', ?, 'open', 1, ?, ?, NULL, NULL, '', '', ?, ?)`,
      connAId,
      CHAT2,
      nowIso,
      nowIso,
      nowMs,
      nowMs,
    );
    run(
      `INSERT INTO chat_device_states
         (connection_id, device_id, chat_jid, is_pinned, pinned_at_ms, archived_override,
          is_blocked, blocked_at_ms, cleared_before_ms, deleted_before_ms, updated_at)
       VALUES ('', 'd1', ?, 0, 0, NULL, 0, 0, 0, 0, ?)`,
      CHAT,
      nowMs,
    );
    run(
      `INSERT INTO user_chat_read_states
         (connection_id, user_id, device_id, chat_jid, last_read_seq, last_read_at,
          updated_at, manual_unread)
       VALUES ('', 1, 'd1', ?, 0, ?, ?, 0)`,
      CHAT,
      nowIso,
      nowMs,
    );
    run(`INSERT INTO user_device_access (connection_id, user_id, device_id) VALUES ('', 1, 'd1')`);
    run(
      `INSERT INTO message_reaction_changes
         (connection_id, device_id, chat_jid, message_id, actor, emoji, sender_jid,
          sender_display_name, is_from_me, timestamp_ms, received_at)
       VALUES ('', 'd1', ?, 'm-backfill-1', '201000000099@s.whatsapp.net', '👍',
          '201000000099@s.whatsapp.net', 'Legacy', 0, ?, ?)`,
      CHAT,
      nowMs,
      nowMs,
    );
    run(
      `INSERT INTO contact_avatars
         (connection_id, device_id, jid, avatar_url, image_blob, content_type, status, updated_at)
       VALUES ('', 'd1', ?, '', NULL, '', 'none', ?)`,
      CHAT,
      nowMs,
    );
    run(
      `INSERT INTO user_chat_preferences
         (connection_id, user_id, device_id, chat_jid, is_favourite, muted_until_ms, updated_at)
       VALUES ('', 1, 'd1', ?, 0, 0, ?)`,
      CHAT,
      nowMs,
    );
    run(
      `INSERT INTO call_auto_reject_logs
         (connection_id, device_id, call_id, caller_jid, caller_name, reject_status,
          reply_status, reply_message, created_at, created_at_ms)
       VALUES ('', 'd1', 'call-1', ?, '', 'pending', 'pending', '', ?, ?)`,
      CHAT,
      nowIso,
      nowMs,
    );
    run(
      `INSERT INTO away_reply_log (connection_id, device_id, jid, last_sent_at, last_variant_idx)
       VALUES ('', 'd1', ?, ?, -1)`,
      CHAT,
      nowMs,
    );
    const listInfo = dbMod.db
      .prepare(
        `INSERT INTO chat_lists (user_id, name, created_at, updated_at) VALUES (1, 'backfill-list', ?, ?)`,
      )
      .run(nowIso, nowIso);
    run(
      `INSERT INTO chat_list_items (connection_id, list_id, device_id, chat_jid, added_at)
       VALUES ('', ?, 'd1', ?, ?)`,
      Number(listInfo.lastInsertRowid),
      CHAT,
      nowMs,
    );
    run(
      `INSERT INTO device_business_settings
         (connection_id, device_id, enabled, utc_offset_min, away_messages,
          min_delay_min, max_delay_min, updated_at)
       VALUES ('', 'd1', 0, 180, '[]', 2, 5, ?)`,
      nowIso,
    );
    run(
      `INSERT INTO device_daily_reset_settings
         (connection_id, device_id, enabled, reset_hour, timezone, last_run_date,
          last_run_at, last_reset_count, updated_at)
       VALUES ('', 'd1', 0, 2, '', '', NULL, 0, ?)`,
      nowIso,
    );
    const noteInfo = dbMod.db
      .prepare(
        `INSERT INTO conversation_notes
           (connection_id, device_id, chat_jid, created_by_id, created_by_name,
            content, is_pinned, created_at, updated_at)
         VALUES ('', 'd1', ?, 1, 'Admin', 'legacy note', 0, ?, ?)`,
      )
      .run(CHAT, nowIso, nowIso);
    const noteId = Number(noteInfo.lastInsertRowid);
    run(
      `INSERT INTO note_edit_history
         (note_id, connection_id, device_id, chat_jid, edited_by_id, edited_by_name,
          previous_content, new_content, edited_at)
       VALUES (?, '', 'd1', ?, 1, 'Admin', 'old', 'legacy note', ?)`,
      noteId,
      CHAT,
      nowIso,
    );
    run(
      `INSERT INTO chat_lifecycle_events
         (connection_id, device_id, chat_jid, event_type, actor_user_id, actor_name,
          target_user_id, target_name, note, created_at, created_at_ms)
       VALUES ('', 'd1', ?, 'claim', 1, 'Admin', NULL, '', '', ?, ?)`,
      CHAT,
      nowIso,
      nowMs,
    );
    run(
      `INSERT INTO business_hour_windows (connection_id, device_id, days, start_time, end_time)
       VALUES ('', 'd1', '[1,2,3,4,5]', '09:00', '17:00')`,
    );
    run(
      `INSERT INTO pending_away_replies (connection_id, device_id, jid, scheduled_at, created_at)
       VALUES ('', 'd1', ?, ?, ?)`,
      CHAT,
      nowMs,
      nowMs,
    );
    run(
      `INSERT INTO chat_close_ratings
         (closed_event_id, connection_id, device_id, chat_jid, rated_user_id,
          rated_user_name, closed_by_user_id, status, expires_at, sent_at,
          prompt_message_id, reply_message_id, score, rated_at)
       VALUES (1001, '', 'd1', ?, NULL, '', NULL, 'pending', ?, NULL, NULL, NULL, NULL, NULL)`,
      CHAT,
      nowMs + 3600_000,
    );
    run(
      `INSERT INTO schedule_ownership
         (connection_id, schedule_id, device_id, created_by_user_id, created_by_name,
          chat_jid, created_at)
       VALUES ('', 'sched-backfill-1', 'd1', 1, 'Admin', ?, ?)`,
      CHAT,
      nowIso,
    );
    run(
      `INSERT INTO sent_message_idempotency
         (idempotency_key, user_id, device_id, chat_jid, connection_id, kind, status, created_at, updated_at, expires_at)
       VALUES ('backfill-key-1', 1, 'd1', ?, '', 'text', 'pending', ?, ?, ?)`,
      CHAT,
      nowMs,
      nowMs,
      nowMs + 86_400_000,
    );
    run(
      `INSERT INTO deleted_chats
         (connection_id, device_id, chat_jid, deleted_at_ms, deleted_by_user_id, deleted_by_name, created_at)
       VALUES ('', 'd1', ?, ?, NULL, '', ?)`,
      CHAT,
      nowMs,
      nowIso,
    );
    // A real B row: must survive untouched.
    run(
      `INSERT INTO conversation_notes
         (connection_id, device_id, chat_jid, created_by_id, created_by_name,
          content, is_pinned, created_at, updated_at)
       VALUES (?, 'd1', ?, 1, 'Admin', 'B note', 0, ?, ?)`,
      connBId,
      CHAT,
      nowIso,
      nowIso,
    );
  }

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrate = await import('../server/db/migrate-multi-gateway.ts');
    dbMod.createUser({
      username: 'backfilladmin',
      display_name: 'Backfill Admin',
      role: 'admin',
      password: 'password-123',
    });
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('backfill: no registry means skipped, no marker', () => {
    const result = migrate.backfillLegacyConnectionIds();
    assert.equal(result.status, 'skipped-no-connections');
    assert.equal(result.connectionId, null);
    assert.equal(dbMod.getSetting(migrate.BACKFILL_MARKER_KEY), null);
  });

  it('backfill: no legacy rows means nothing-to-backfill, no marker', () => {
    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: 'http://127.0.0.1:9/a'}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: 'http://127.0.0.1:9/b'}).id;
    const result = migrate.backfillLegacyConnectionIds();
    assert.equal(result.status, 'nothing-to-backfill');
    assert.equal(result.connectionId, connAId);
    assert.equal(dbMod.getSetting(migrate.BACKFILL_MARKER_KEY), null);
  });

  it('backfill: legacy rows are stamped to the first connection; collisions dropped; counts reconcile', () => {
    seedLegacyRows();
    const beforeTotals: Record<string, number> = {};
    const beforeEmpty: Record<string, number> = {};
    for (const table of DEVICE_TABLES) {
      beforeTotals[table] = countTotal(table);
      beforeEmpty[table] = countEmpty(table);
      assert.ok(beforeEmpty[table] >= 1, `${table} must have a legacy row`);
    }
    assert.equal(beforeEmpty.chat_assignments, 2, 'assignments carry the colliding pair');

    const result = migrate.backfillLegacyConnectionIds();
    assert.equal(result.status, 'backfilled');
    assert.equal(result.connectionId, connAId);
    assert.ok(result.backupPath, 'a backup must be written for a file DB');
    assert.ok(fs.existsSync(result.backupPath!), 'backup file must exist');
    assert.equal(fs.statSync(result.backupPath!).mode & 0o777, 0o600, 'backup must be mode 0600');

    for (const table of DEVICE_TABLES) {
      assert.equal(countEmpty(table), 0, `${table} must have zero '' rows left`);
      const dropped = result.dropped[table] ?? 0;
      assert.equal(
        countTotal(table),
        beforeTotals[table] - dropped,
        `${table} total must reconcile (before - dropped)`,
      );
      assert.equal(
        result.rows[table],
        beforeEmpty[table] - dropped,
        `${table} stamped must equal legacy rows minus dropped`,
      );
    }
    assert.deepEqual(
      Object.entries(result.dropped).filter(([, n]) => n > 0),
      [['chat_assignments', 1]],
      'only the colliding assignment row may be dropped',
    );

    // The colliding real A row survives; the B row is untouched.
    const surviving = dbMod.db
      .prepare(
        'SELECT connection_id, status FROM chat_assignments WHERE device_id = ? AND chat_jid = ?',
      )
      .all('d1', CHAT2) as Array<{connection_id: string; status: string}>;
    assert.deepEqual(
      surviving.map((r) => ({connection_id: r.connection_id, status: r.status})),
      [{connection_id: connAId, status: 'open'}],
    );
    const bNote = dbMod.db
      .prepare(
        'SELECT connection_id FROM conversation_notes WHERE content = ?',
      )
      .get('B note') as {connection_id: string} | undefined;
    assert.equal(bNote?.connection_id, connBId);
    const legacyNote = dbMod.db
      .prepare('SELECT connection_id FROM conversation_notes WHERE content = ?')
      .get('legacy note') as {connection_id: string} | undefined;
    assert.equal(legacyNote?.connection_id, connAId);

    // Marker is set: a re-run is a no-op.
    assert.ok(dbMod.getSetting(migrate.BACKFILL_MARKER_KEY), 'marker must be set');
    const totalsAfterFirst = Object.fromEntries(
      DEVICE_TABLES.map((t) => [t, countTotal(t)]),
    );
    const again = migrate.backfillLegacyConnectionIds();
    assert.equal(again.status, 'already-backfilled');
    for (const table of DEVICE_TABLES) {
      assert.equal(countTotal(table), totalsAfterFirst[table], `${table} must be unchanged`);
      assert.equal(countEmpty(table), 0, `${table} must stay clean`);
    }
  });
});
