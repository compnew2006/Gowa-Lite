import type {DatabaseSync} from 'node:sqlite';

// Shared seeding for multi-gateway purge/migration tests: one row per
// device table for a (connection_id, device_id) pair, plus a counter.
//
// All foreign keys are satisfied: user rows must exist before calling
// (pass a real user id), the chat list is created here, and the note is
// created before its edit-history row. chat_close_ratings takes an
// explicit closed_event_id from a per-process counter because its PK is
// a global integer (two seeds must not collide).
//
// NOTE: this helper deliberately does NOT import any server module —
// test files set GOWA_LITE_DB_PATH at module top and import server
// modules dynamically in before(). A static server import here would
// open the default ./gowa-lite.db before the env assignment runs (that
// exact bug polluted the repo dev DB once). The 23 names below mirror
// DEVICE_TABLES in server/db/gateway-registry-repo.ts (the canonical
// list); keep them in sync.

// The 23 device tables (specs/binding.md) — mirror of DEVICE_TABLES.
const DEVICE_TABLES: ReadonlyArray<string> = [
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

let closeEventSeq = 910000;
let idempotencySeq = 1;
// Task 3.9 (D12): seq is globally UNIQUE — the seed must use a fresh
// value per call instead of the old hardcoded 1 (two connections
// seeded into one DB would collide).
let messageSeq = 1;

export interface SeedOptions {
  connectionId: string;
  deviceId?: string;
  chatJid?: string;
  userId: number;
}

export interface SeedResult {
  noteId: number;
  listId: number;
  closedEventId: number;
}

export function seedConnectionDeviceRows(db: DatabaseSync, opts: SeedOptions): SeedResult {
  const connectionId = opts.connectionId;
  const deviceId = opts.deviceId ?? 'd1';
  const chatJid = opts.chatJid ?? 'j1@s.whatsapp.net';
  const userId = opts.userId;
  const now = Date.now();
  const iso = new Date().toISOString();

  const listId = Number(
    db
      .prepare('INSERT INTO chat_lists (user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(userId, `seed-${connectionId}`, iso, iso).lastInsertRowid,
  );
  const noteId = Number(
    db
      .prepare(
        `INSERT INTO conversation_notes
           (connection_id, device_id, chat_jid, created_by_id, created_by_name, content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(connectionId, deviceId, chatJid, userId, 'Seeder', 'seed note', iso, iso).lastInsertRowid,
  );
  const closedEventId = closeEventSeq;
  closeEventSeq += 1;

  db.prepare(
    `INSERT INTO cached_messages
       (connection_id, device_id, chat_jid, id, seq, cached_at, updated_at)
     VALUES (?, ?, ?, 'm1', ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, messageSeq++, now, now);
  db.prepare(
    `INSERT INTO chat_sync_state (connection_id, device_id, chat_jid, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO chat_assignments (connection_id, device_id, chat_jid, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO chat_device_states (connection_id, device_id, chat_jid, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO user_chat_read_states
       (connection_id, user_id, device_id, chat_jid, last_read_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(connectionId, userId, deviceId, chatJid, iso, now);
  db.prepare(
    'INSERT INTO user_device_access (connection_id, user_id, device_id) VALUES (?, ?, ?)',
  ).run(connectionId, userId, deviceId);
  db.prepare(
    `INSERT INTO message_reaction_changes
       (connection_id, device_id, chat_jid, message_id, actor, emoji, sender_jid, is_from_me, timestamp_ms, received_at)
     VALUES (?, ?, ?, 'm1', 'actor@s.whatsapp.net', '👍', 'actor@s.whatsapp.net', 0, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now, now);
  db.prepare(
    `INSERT INTO contact_avatars (connection_id, device_id, jid, status, updated_at)
     VALUES (?, ?, ?, 'ok', ?)`,
  ).run(connectionId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO user_chat_preferences (connection_id, user_id, device_id, chat_jid, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(connectionId, userId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO call_auto_reject_logs
       (connection_id, device_id, call_id, caller_jid, reject_status, reply_status, created_at, created_at_ms)
     VALUES (?, ?, 'call-1', ?, 'pending', 'pending', ?, ?)`,
  ).run(connectionId, deviceId, chatJid, iso, now);
  db.prepare(
    `INSERT INTO away_reply_log (connection_id, device_id, jid, last_sent_at)
     VALUES (?, ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO chat_list_items (connection_id, list_id, device_id, chat_jid, added_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(connectionId, listId, deviceId, chatJid, now);
  db.prepare(
    'INSERT INTO device_business_settings (connection_id, device_id) VALUES (?, ?)',
  ).run(connectionId, deviceId);
  db.prepare(
    'INSERT INTO device_daily_reset_settings (connection_id, device_id) VALUES (?, ?)',
  ).run(connectionId, deviceId);
  db.prepare(
    `INSERT INTO note_edit_history
       (note_id, connection_id, device_id, chat_jid, edited_by_id, edited_by_name, previous_content, new_content, edited_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(noteId, connectionId, deviceId, chatJid, userId, 'Seeder', 'a', 'b', iso);
  db.prepare(
    `INSERT INTO chat_lifecycle_events
       (connection_id, device_id, chat_jid, event_type, created_at, created_at_ms)
     VALUES (?, ?, ?, 'claim', ?, ?)`,
  ).run(connectionId, deviceId, chatJid, iso, now);
  db.prepare(
    `INSERT INTO business_hour_windows (connection_id, device_id, start_time, end_time)
     VALUES (?, ?, '08:00', '17:00')`,
  ).run(connectionId, deviceId);
  db.prepare(
    `INSERT INTO pending_away_replies (connection_id, device_id, jid, scheduled_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now, now);
  db.prepare(
    `INSERT INTO chat_close_ratings
       (closed_event_id, connection_id, device_id, chat_jid, status, expires_at)
     VALUES (?, ?, ?, ?, 'queued', ?)`,
  ).run(closedEventId, connectionId, deviceId, chatJid, now);
  db.prepare(
    `INSERT INTO schedule_ownership
       (connection_id, schedule_id, device_id, created_by_user_id, created_at)
     VALUES (?, 'sched-1', ?, ?, ?)`,
  ).run(connectionId, deviceId, userId, iso);
  const idempotencyKey = `seed-${connectionId}-${deviceId}-${chatJid}-${idempotencySeq}`;
  idempotencySeq += 1;
  db.prepare(
    `INSERT INTO sent_message_idempotency
       (idempotency_key, user_id, device_id, chat_jid, connection_id, kind, status, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, 'text', 'sent', ?, ?, ?)`,
  ).run(idempotencyKey, userId, deviceId, chatJid, connectionId, now, now, now + 86_400_000);
  // Task 3.3 (D6): one tombstone row for the seeded chat.
  db.prepare(
    `INSERT INTO deleted_chats
       (connection_id, device_id, chat_jid, deleted_at_ms, deleted_by_user_id, deleted_by_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(connectionId, deviceId, chatJid, now, userId, 'Seeder', iso);

  return {noteId, listId, closedEventId};
}

export function countConnectionRows(db: DatabaseSync, connectionId: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of DEVICE_TABLES) {
    const row = db
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE connection_id = ?`)
      .get(connectionId) as {count: number};
    counts[table] = Number(row.count);
  }
  return counts;
}
