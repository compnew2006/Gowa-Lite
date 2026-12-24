import {SYSTEM_ROLE_DEFINITIONS} from '../rbac.ts';
import {deduplicateBusinessHourWindows} from './business-hours-repo.ts';
import {db, queryAll, queryOne, withImmediateTransaction} from './connection.ts';

/**
 * Task 3.4 (D9) — the schema bootstrap is explicit and atomic.
 *
 * Everything below (DDL, guarded ALTERs, the ratings backfill UPDATE,
 * seedAndMigrateRbac) used to run at IMPORT time, so merely importing
 * `server/db.ts` mutated the database and a failing schema crashed the
 * import instead of producing a formatted boot error. Now the import is
 * side-effect free: call `bootstrapSchema()` once, from `startServer()`
 * (or from a test's before()), and the whole bootstrap runs inside ONE
 * immediate transaction. The PRAGMAs stay outside the transaction —
 * SQLite cannot change journal_mode while a transaction is active.
 * On failure the error names the bootstrap; the caller decides whether
 * to block startup (server.ts does).
 */
const CHATS_CREATE_BACKFILL_MARKER = 'chats_create_permission_backfill_v1';

export function seedAndMigrateRbac(): void {
  const sp = 'gowa_rbac_seed';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const selectBySlug = db.prepare('SELECT id FROM roles WHERE slug = ?');
    const insertRole = db.prepare(
      `INSERT INTO roles (slug, name, description, is_system, is_default)
       VALUES (?, ?, ?, 1, 0)`,
    );
    const updateSystemRole = db.prepare(
      `UPDATE roles
       SET description = ?, is_system = 1
       WHERE id = ?`,
    );
    const clearRolePerms = db.prepare('DELETE FROM role_permissions WHERE role_id = ?');
    const insertRolePerm = db.prepare(
      'INSERT OR IGNORE INTO role_permissions (role_id, permission_key) VALUES (?, ?)',
    );

    const roleIdsBySlug = new Map<string, number>();

    for (const def of SYSTEM_ROLE_DEFINITIONS) {
      let existing = selectBySlug.get(def.slug) as {id: number} | undefined;
      if (!existing) {
        const info = insertRole.run(def.slug, def.name, def.description);
        existing = {id: Number(info.lastInsertRowid)};
      } else {
        updateSystemRole.run(def.description, existing.id);
      }
      roleIdsBySlug.set(def.slug, existing.id);
      clearRolePerms.run(existing.id);
      for (const permKey of def.permissions) {
        insertRolePerm.run(existing.id, permKey);
      }
    }

    const defaultRow = queryOne<{count: number}>(
      'SELECT COUNT(*) AS count FROM roles WHERE is_default = 1',
    );
    if ((defaultRow?.count ?? 0) === 0) {
      const agentId = roleIdsBySlug.get('agent');
      if (agentId) {
        db.prepare('UPDATE roles SET is_default = 1 WHERE id = ?').run(agentId);
      }
    }

    const adminId = roleIdsBySlug.get('admin');
    const agentId = roleIdsBySlug.get('agent');
    if (adminId) {
      db.prepare("UPDATE users SET role_id = ? WHERE role = 'admin' AND role_id IS NULL").run(
        adminId,
      );
    }
    if (agentId) {
      db.prepare("UPDATE users SET role_id = ? WHERE role != 'admin' AND role_id IS NULL").run(
        agentId,
      );
    }

    // chats:create back-compat (one-time): the permission did not exist
    // before, so every pre-existing role holding chats:write could
    // already start chats — grant chats:create to exactly those roles
    // once, guarded by a settings marker. After the marker is set the
    // grant never re-runs, so a role an admin later strips of
    // chats:create (or a new write-only role) stays write-only.
    // System roles are reseeded from their definitions above and
    // already carry it; this covers custom roles.
    const chatsCreateBackfill = queryOne<{value: string}>(
      'SELECT value FROM settings WHERE key = ?',
      CHATS_CREATE_BACKFILL_MARKER,
    );
    if (!chatsCreateBackfill) {
      db.exec(`
        INSERT OR IGNORE INTO role_permissions (role_id, permission_key)
        SELECT role_id, 'chats:create' FROM role_permissions
        WHERE permission_key = 'chats:write'
      `);
      db.prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))",
      ).run(CHATS_CREATE_BACKFILL_MARKER, new Date().toISOString());
    }

    db.exec(`RELEASE SAVEPOINT ${sp}`);
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}
export function bootstrapSchema(): void {
  // Task 4.9 (R12, decision ط): FULL, not NORMAL. Measured 2026-12-01
  // with scripts/measure-write-latency.ts on a production-sized copy
  // (200,000 messages / 200 chats, 89.6 MB): worst p95 rise
  // NORMAL→FULL was +9.16 ms in run 1 (a one-off spike on the sync
  // merge) and +0.07 ms in run 2 — under the 20 ms threshold, so
  // FULL's durability (fsync on every commit) is worth it.
  // Single-row writes stay sub-millisecond.
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA temp_store = MEMORY;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  try {
    withImmediateTransaction(() => {
      bootstrapSchemaTables();
    });
  } catch (err) {
    throw new Error(
      `[bootstrap] schema bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const RATINGS_BACKFILL_MARKER = 'schema_ratings_user_backfill_v1';

/** DDL + guarded ALTERs + one-off backfills, inside one transaction. */
function bootstrapSchemaTables(): void {
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'agent')),
    password_hash TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Phase 2 (multi-gateway): the gateway registry. One row per GOWA
  -- server; credentials are encrypted with encryptSettingSecret
  -- (AES-256-GCM, enc:v1:) and are never returned to HTTP clients —
  -- only has_password / has_webhook_secret flags leave the server.
  CREATE TABLE IF NOT EXISTS gowa_connections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE,
    url TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    password_enc TEXT NOT NULL DEFAULT '',
    webhook_secret_enc TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'unknown'
      CHECK(status IN ('unknown', 'connected', 'connecting', 'unreachable', 'auth_failed', 'disabled')),
    last_error TEXT NOT NULL DEFAULT '',
    last_checked_at INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(name)
  );

  CREATE INDEX IF NOT EXISTS idx_gowa_connections_enabled ON gowa_connections(enabled);

  CREATE TABLE IF NOT EXISTS user_preferences (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'system' CHECK(theme IN ('light', 'dark', 'system')),
    language TEXT NOT NULL DEFAULT 'ar' CHECK(language IN ('ar', 'en')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS contact_avatars (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    jid TEXT NOT NULL,
    avatar_url TEXT NOT NULL DEFAULT '',
    image_blob BLOB,
    content_type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('ok', 'none')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, jid)
  );

  CREATE TABLE IF NOT EXISTS chat_close_ratings (
    closed_event_id INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    rated_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    rated_user_name TEXT NOT NULL DEFAULT '',
    closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK(status IN ('queued', 'sending', 'pending', 'rated', 'expired', 'failed')),
    expires_at INTEGER NOT NULL,
    -- Task 4.10 (R13): retry state for a failed prompt — next_retry_at
    -- is when the periodic resume tick may retry it, retry_count is how
    -- many sends already failed. A row is terminal 'failed' only after
    -- 24h of backoff retries (see ratingRetryExhausted).
    next_retry_at INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER,
    prompt_message_id TEXT,
    reply_message_id TEXT,
    score INTEGER CHECK(score BETWEEN 1 AND 5),
    rated_at TEXT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_close_rating_pending_chat
    ON chat_close_ratings (connection_id, device_id, chat_jid) WHERE status = 'pending';
  CREATE INDEX IF NOT EXISTS idx_close_rating_queued
    ON chat_close_ratings (closed_event_id) WHERE status = 'queued';
  CREATE INDEX IF NOT EXISTS idx_close_rating_pending_webhook
    ON chat_close_ratings (chat_jid, expires_at) WHERE status = 'pending';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_close_rating_reply
    ON chat_close_ratings (connection_id, device_id, chat_jid, reply_message_id) WHERE reply_message_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_close_rating_report
    ON chat_close_ratings (connection_id, device_id, rated_at DESC) WHERE status = 'rated';
  -- Task 3.1 (D7): getAccountRatingRows filters by device_id + status
  -- ('rated') with an OR over connection_id, so the report index above
  -- only manages an ANY(connection_id) fan-out. A device-first index
  -- serves the equality directly (measured on a populated DB: SEARCH
  -- (device_id=? AND status=?) instead of ANY, and the ORDER BY
  -- rated_at DESC comes from the index).
  CREATE INDEX IF NOT EXISTS idx_close_rating_device_status
    ON chat_close_ratings (device_id, status, rated_at DESC);

  CREATE TABLE IF NOT EXISTS message_reaction_changes (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    message_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    emoji TEXT NOT NULL,
    sender_jid TEXT NOT NULL,
    sender_display_name TEXT,
    is_from_me INTEGER NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, chat_jid, message_id, actor)
  );

  CREATE INDEX IF NOT EXISTS idx_message_reaction_changes_expiry
    ON message_reaction_changes (received_at) WHERE is_from_me = 0;

  CREATE TABLE IF NOT EXISTS cached_messages (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    sender_jid TEXT NOT NULL DEFAULT '',
    sender_display_name TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    timestamp TEXT NOT NULL DEFAULT '',
    timestamp_ms INTEGER NOT NULL DEFAULT 0,
    is_from_me INTEGER NOT NULL DEFAULT 0,
    media_type TEXT NOT NULL DEFAULT '',
    reactions_json TEXT NOT NULL DEFAULT '[]',
    context_metadata TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    file_length INTEGER NOT NULL DEFAULT 0,
    is_revoked INTEGER NOT NULL DEFAULT 0,
    revoked_at TEXT,
    revoked_by TEXT,
    is_unread_candidate INTEGER NOT NULL DEFAULT 0,
    cached_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, chat_jid, id)
  );

  CREATE INDEX IF NOT EXISTS idx_cached_messages_chat_ts
    ON cached_messages(connection_id, device_id, chat_jid, timestamp_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_cached_messages_device_id
    ON cached_messages(connection_id, device_id, id);
  -- Task 3.9 (D12): deliberately NOT unique here — the guarded
  -- migration block below verifies first (a duplicate seq would make
  -- a UNIQUE index creation fail the whole boot) and upgrades this
  -- index to unique only when the table is clean.
  CREATE INDEX IF NOT EXISTS idx_cached_messages_seq
    ON cached_messages(seq DESC);
  CREATE INDEX IF NOT EXISTS idx_cached_messages_unread_active
    ON cached_messages(connection_id, device_id, chat_jid, seq, cached_at)
    WHERE is_from_me = 0 AND is_revoked = 0 AND is_unread_candidate = 1;

  CREATE TABLE IF NOT EXISTS chat_sync_state (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    last_message_time TEXT NOT NULL DEFAULT '',
    last_message_ms INTEGER NOT NULL DEFAULT 0,
    needs_catchup INTEGER NOT NULL DEFAULT 0,
    catchup_prev_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, chat_jid)
  );

  CREATE TABLE IF NOT EXISTS user_chat_read_states (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    last_read_at TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, user_id, device_id, chat_jid)
  );

  CREATE INDEX IF NOT EXISTS idx_user_chat_read_states_user
    ON user_chat_read_states(connection_id, user_id, device_id, chat_jid);

  CREATE TABLE IF NOT EXISTS conversation_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    created_by_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by_name TEXT NOT NULL,
    content TEXT NOT NULL,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_conversation_notes_chat
    ON conversation_notes(connection_id, device_id, chat_jid, is_pinned DESC, updated_at DESC);

  -- P2-7: one row per real note content edit (editor + time + before/after).
  -- Pin-only toggles and unchanged-content edits record nothing, so the
  -- history only ever shows genuine text changes.
  CREATE TABLE IF NOT EXISTS note_edit_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id INTEGER NOT NULL REFERENCES conversation_notes(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    -- Task 3.2 (D5): deliberately NO foreign key on edited_by_id. This
    -- column is historical attribution: a FK would either block deleting
    -- a user (NO ACTION) or destroy audit rows (CASCADE), and SET NULL
    -- is impossible on a NOT NULL column. Verified 0 orphaned values
    -- in the 2026-12-01 pre-audit-fixes backup.
    edited_by_id INTEGER NOT NULL,
    edited_by_name TEXT NOT NULL,
    previous_content TEXT NOT NULL,
    new_content TEXT NOT NULL,
    edited_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_note_edit_history_note
    ON note_edit_history(note_id, edited_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    is_system INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS role_permissions (
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_key TEXT NOT NULL,
    PRIMARY KEY (role_id, permission_key)
  );

  CREATE TABLE IF NOT EXISTS user_device_access (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    PRIMARY KEY (connection_id, user_id, device_id)
  );

  CREATE INDEX IF NOT EXISTS idx_user_device_access_user
    ON user_device_access(connection_id, user_id);

  CREATE TABLE IF NOT EXISTS chat_assignments (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'open', 'closed')),
    assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    assigned_at TEXT,
    claimed_at TEXT,
    closed_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    closed_at TEXT,
    close_reason TEXT NOT NULL DEFAULT '',
    cached_title TEXT NOT NULL DEFAULT '',
    last_activity_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, chat_jid)
  );

  CREATE INDEX IF NOT EXISTS idx_chat_assignments_status_owner
    ON chat_assignments(status, assigned_user_id, last_activity_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_chat_assignments_status_device_activity
    ON chat_assignments(connection_id, status, device_id, last_activity_ms DESC);

  CREATE TABLE IF NOT EXISTS chat_lifecycle_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    event_type TEXT NOT NULL,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL DEFAULT '',
    target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    target_name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_chat_lifecycle_events_chat
    ON chat_lifecycle_events(connection_id, device_id, chat_jid, id ASC);

  CREATE TABLE IF NOT EXISTS chat_device_states (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    pinned_at_ms INTEGER NOT NULL DEFAULT 0,
    archived_override INTEGER,
    is_blocked INTEGER NOT NULL DEFAULT 0,
    blocked_at_ms INTEGER NOT NULL DEFAULT 0,
    cleared_before_ms INTEGER NOT NULL DEFAULT 0,
    deleted_before_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (connection_id, device_id, chat_jid)
  );

  CREATE INDEX IF NOT EXISTS idx_chat_device_states_pinned
    ON chat_device_states(connection_id, device_id, is_pinned DESC, pinned_at_ms DESC);

  -- Task 3.3 (D6, decision ز): the chat-deletion tombstone. Deleting a
  -- chat removes every row it owns (see deleteChatInDb) and writes one
  -- row here — (connection, device, chat, deletion time, who deleted).
  -- The row is audit AND a guard: the inbound path drops any WS event
  -- whose message predates deleted_at_ms, so a late/delayed event can
  -- never resurrect the chat. A genuinely new message (after the
  -- deletion) brings the chat back as an empty shell; the tombstone is
  -- left in place and re-stamped only by the next delete. Rows are
  -- purged with their connection (DEVICE_TABLES).
  CREATE TABLE IF NOT EXISTS deleted_chats (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    deleted_at_ms INTEGER NOT NULL,
    deleted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    deleted_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (connection_id, device_id, chat_jid)
  );

  CREATE TABLE IF NOT EXISTS user_chat_preferences (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    is_favourite INTEGER NOT NULL DEFAULT 0,
    muted_until_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (connection_id, user_id, device_id, chat_jid)
  );

  CREATE INDEX IF NOT EXISTS idx_user_chat_prefs_user
    ON user_chat_preferences(connection_id, user_id, is_favourite, muted_until_ms);

  CREATE TABLE IF NOT EXISTS chat_lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, name COLLATE NOCASE)
  );

  CREATE INDEX IF NOT EXISTS idx_chat_lists_user
    ON chat_lists(user_id, id ASC);

  CREATE TABLE IF NOT EXISTS chat_list_items (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    list_id INTEGER NOT NULL REFERENCES chat_lists(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, list_id, device_id, chat_jid)
  );

  CREATE INDEX IF NOT EXISTS idx_chat_list_items_chat
    ON chat_list_items(connection_id, device_id, chat_jid);

  CREATE TABLE IF NOT EXISTS device_daily_reset_settings (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    reset_hour INTEGER NOT NULL DEFAULT 2 CHECK(reset_hour BETWEEN 0 AND 23),
    timezone TEXT NOT NULL DEFAULT '',
    last_run_date TEXT NOT NULL DEFAULT '',
    last_run_at TEXT,
    last_reset_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (connection_id, device_id)
  );

  CREATE TABLE IF NOT EXISTS call_auto_reject_logs (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    caller_jid TEXT NOT NULL,
    caller_name TEXT NOT NULL DEFAULT '',
    reject_status TEXT NOT NULL CHECK(reject_status IN ('pending', 'rejected', 'already_rejected', 'failed')),
    reply_status TEXT NOT NULL CHECK(reply_status IN ('pending', 'sent', 'failed', 'no_message', 'skipped')),
    reply_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, call_id)
  );

  CREATE INDEX IF NOT EXISTS idx_call_auto_reject_logs_device
    ON call_auto_reject_logs(connection_id, device_id, created_at_ms DESC);

  CREATE TABLE IF NOT EXISTS schedule_ownership (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    schedule_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    -- Task 3.2 (D5): deliberately NO foreign key on created_by_user_id,
    -- for the same reason as note_edit_history.edited_by_id above:
    -- ownership history must survive its creator's deletion, and the
    -- column is NOT NULL so SET NULL is impossible. Verified 0 orphaned
    -- values in the 2026-12-01 pre-audit-fixes backup.
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL DEFAULT '',
    chat_jid TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (connection_id, schedule_id)
  );

  CREATE INDEX IF NOT EXISTS idx_schedule_ownership_creator
    ON schedule_ownership(created_by_user_id);

  -- Task 0.4 (R1): send idempotency. One row per client send press
  -- (key = client UUID, unique). Status machine:
  --   pending  — gateway call in flight (claimed before the call);
  --   sent     — gateway answered with a message id (replay the stored
  --              result, never call the gateway again);
  --   failed   — gateway answered with an error (the send was rejected,
  --              the same key may re-attempt);
  --   unknown  — the gateway call timed out: the message may or may not
  --              have been sent, so a retry with the same key must NOT
  --              resend — it replays the unknown result and the client
  --              verifies in the chat instead.
  -- A timeout cannot be told apart from a failure-after-execution
  -- without querying the gateway (see the plan note), so 'unknown' is
  -- terminal for dedup on purpose. expires_at bounds replay (24 h);
  -- a stale 'pending' row (older than 5 min, e.g. a crashed process)
  -- may be reclaimed.
  CREATE TABLE IF NOT EXISTS sent_message_idempotency (
    idempotency_key TEXT NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    kind TEXT NOT NULL DEFAULT 'text',
    status TEXT NOT NULL DEFAULT 'pending',
    result_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  -- Task 4.12 (D14): durable gateway-event dedup. One row per
  -- processed inbound message, claimed by fingerprint before any
  -- side effect runs; 24h retention (decision ل), purged by the
  -- periodic maintenance tick.
  CREATE TABLE IF NOT EXISTS processed_gateway_events (
    fingerprint TEXT NOT NULL PRIMARY KEY,
    received_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_processed_gateway_events_received
    ON processed_gateway_events(received_at);

  CREATE INDEX IF NOT EXISTS idx_sent_message_idempotency_expires
    ON sent_message_idempotency(expires_at);

  -- Track A2: global canned responses, admin-managed. No per-agent rows in
  -- v1; any logged-in user may read, only settings:write may manage.
  CREATE TABLE IF NOT EXISTS canned_responses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    -- Task 3.2 (D5): author reference — ON DELETE SET NULL so a canned
    -- response survives its author being deleted.
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_canned_responses_title
    ON canned_responses(title COLLATE NOCASE);

  -- Track E1: business hours + auto-reply, per device. away_messages is a
  -- JSON array of 1-4 variants; business_hour_windows holds one row per
  -- flexible window (days JSON, start/end HH:MM, end may be 24:00).
  CREATE TABLE IF NOT EXISTS device_business_settings (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    utc_offset_min INTEGER NOT NULL DEFAULT 180,
    away_messages TEXT NOT NULL DEFAULT '[]',
    min_delay_min INTEGER NOT NULL DEFAULT 2,
    max_delay_min INTEGER NOT NULL DEFAULT 5,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (connection_id, device_id)
  );

  CREATE TABLE IF NOT EXISTS business_hour_windows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    days TEXT NOT NULL DEFAULT '[]',
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_business_hour_windows_device
    ON business_hour_windows(connection_id, device_id);

  -- One row per (device, customer): last_sent_at is set at schedule time
  -- (the 12h cooldown is reserved when the reply is scheduled, not when
  -- it fires) and refreshed at send time; last_variant_idx drives the
  -- no-immediate-repeat rotation (-1 = nothing sent yet).
  CREATE TABLE IF NOT EXISTS away_reply_log (
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    jid TEXT NOT NULL,
    last_sent_at INTEGER NOT NULL,
    last_variant_idx INTEGER NOT NULL DEFAULT -1,
    PRIMARY KEY (connection_id, device_id, jid)
  );

  -- One row per scheduled away reply; deleted after send or cancel.
  CREATE TABLE IF NOT EXISTS pending_away_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id TEXT NOT NULL DEFAULT '' REFERENCES gowa_connections(id),
    device_id TEXT NOT NULL,
    jid TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_pending_away_replies_device_jid
    ON pending_away_replies(connection_id, device_id, jid);
  CREATE INDEX IF NOT EXISTS idx_pending_away_replies_scheduled
    ON pending_away_replies(scheduled_at);

  -- Task 1 (media dedup): one row per media file path, keyed by path,
  -- with its SHA-256 so the periodic dedup job can find every file
  -- sharing a hash. first_seen_at is set on insert and kept on
  -- update; updated_at is set on every upsert.
  CREATE TABLE IF NOT EXISTS media_dedup (
    path TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    is_canonical INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS media_dedup_sha256_idx ON media_dedup (sha256);
`);

{
  const cols = queryAll<{name: string}>('PRAGMA table_info(user_preferences)');
  if (!cols.some((c) => c.name === 'language')) {
    db.exec(
      "ALTER TABLE user_preferences ADD COLUMN language TEXT NOT NULL DEFAULT 'ar' CHECK(language IN ('ar', 'en'))",
    );
  }
}

{
  const syncCols = queryAll<{name: string}>('PRAGMA table_info(chat_sync_state)');
  if (!syncCols.some((c) => c.name === 'needs_catchup')) {
    db.exec('ALTER TABLE chat_sync_state ADD COLUMN needs_catchup INTEGER NOT NULL DEFAULT 0');
  }
  if (!syncCols.some((c) => c.name === 'catchup_prev_ms')) {
    db.exec('ALTER TABLE chat_sync_state ADD COLUMN catchup_prev_ms INTEGER NOT NULL DEFAULT 0');
  }
  if (!syncCols.some((c) => c.name === 'has_messages')) {
    db.exec('ALTER TABLE chat_sync_state ADD COLUMN has_messages INTEGER');
  }
  // Task 3.1 (D7): listPendingCatchupChats filters needs_catchup = 1 and
  // orders by last_message_ms — without this index every inbox poll
  // scanned the whole table (+ temp B-tree for the ORDER BY). Created
  // HERE, after the ALTER above: on a legacy DB the column does not exist
  // yet when the main DDL block runs, and the index creation would fail
  // the whole import with "no such column: needs_catchup".
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chat_sync_state_needs_catchup
      ON chat_sync_state (needs_catchup, last_message_ms)
  `);
}

// Task 3.9 (D12): a global UNIQUE(seq) on cached_messages. Verified
// first: if duplicate seq values exist the upgrade is SKIPPED loudly
// (a warning, not a boot failure — the DB is otherwise healthy) and
// the rows are kept; fix the duplicates and restart to enable it.
// Otherwise the old non-unique index (same name, so CREATE UNIQUE
// INDEX IF NOT EXISTS in the DDL block above is a no-op on it) is
// dropped and recreated as unique. Fresh DBs already get the unique
// index from the DDL block, so this only upgrades existing ones.
// See nextMessageSeq() for the honest scope note: the constraint is
// defense in depth for a second process or an async rewrite.
{
  const dupSeq = queryOne<{seq: number; c: number}>(
    'SELECT seq, COUNT(*) AS c FROM cached_messages GROUP BY seq HAVING c > 1 LIMIT 1',
  );
  if (dupSeq) {
    console.warn(
      `[bootstrap] duplicate seq values found (${dupSeq.c} rows share seq=${dupSeq.seq}) — skipping UNIQUE(seq); fix the duplicates and restart to enable it`,
    );
  } else {
    const seqIndexes = queryAll<{name: string; unique: number}>(
      "SELECT name, \"unique\" FROM pragma_index_list('cached_messages')",
    );
    const seqIdx = seqIndexes.find((i) => i.name === 'idx_cached_messages_seq');
    if (seqIdx && seqIdx.unique === 0) {
      db.exec('DROP INDEX idx_cached_messages_seq');
      db.exec('CREATE UNIQUE INDEX idx_cached_messages_seq ON cached_messages(seq DESC)');
    }
  }
}

// Task 3.8 (D11): one identical window per (connection, device).
// The dedup runs first and keeps the lowest id per tuple — without
// it the UNIQUE index creation would fail on any DB that already
// holds duplicates (e.g. saved before this fix). On a clean DB the
// dedup is a no-op. Both run inside the bootstrap transaction.
// Guarded on the connection_id column: on a genuinely legacy DB the
// table has no such column yet (the phase-0 migration adds it in
// migrateCategoryB, stamps the rows, dedups and creates this index),
// so the dedup/index are skipped there instead of failing the boot.
// The migration path dedups itself, inside migrateCategoryB — see
// deduplicateBusinessHourWindows in business-hours-repo.ts, the
// single implementation both callers share.
{
  const windowCols = queryAll<{name: string}>('PRAGMA table_info(business_hour_windows)');
  if (windowCols.some((c) => c.name === 'connection_id')) {
    deduplicateBusinessHourWindows();
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_business_hour_windows_unique
        ON business_hour_windows (connection_id, device_id, days, start_time, end_time);
    `);
  }
}

{
  const userCols = queryAll<{name: string}>('PRAGMA table_info(users)');
  if (!userCols.some((c) => c.name === 'role_id')) {
    db.exec('ALTER TABLE users ADD COLUMN role_id INTEGER REFERENCES roles(id)');
  }
}

{
  const readCols = queryAll<{name: string}>('PRAGMA table_info(user_chat_read_states)');
  if (!readCols.some((c) => c.name === 'manual_unread')) {
    db.exec('ALTER TABLE user_chat_read_states ADD COLUMN manual_unread INTEGER NOT NULL DEFAULT 0');
  }
}

// P2-11: the recipient chat of a gateway schedule, so pause/resume/cancel
// from the Schedules page (which has no chat in the URL) can still record
// a system line in that chat's timeline. Rows created before this column
// keep '' and resolve to no line (their chat is unknown locally).
{
  const ownershipCols = queryAll<{name: string}>('PRAGMA table_info(schedule_ownership)');
  if (!ownershipCols.some((c) => c.name === 'chat_jid')) {
    db.exec("ALTER TABLE schedule_ownership ADD COLUMN chat_jid TEXT NOT NULL DEFAULT ''");
  }
}

{
  const ratingCols = queryAll<{name: string}>('PRAGMA table_info(chat_close_ratings)');
  if (!ratingCols.some((c) => c.name === 'rated_user_id')) {
    db.exec(
      'ALTER TABLE chat_close_ratings ADD COLUMN rated_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL',
    );
  }
  if (!ratingCols.some((c) => c.name === 'rated_user_name')) {
    db.exec("ALTER TABLE chat_close_ratings ADD COLUMN rated_user_name TEXT NOT NULL DEFAULT ''");
  }
  if (!ratingCols.some((c) => c.name === 'closed_by_user_id')) {
    db.exec(
      'ALTER TABLE chat_close_ratings ADD COLUMN closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL',
    );
  }
  // Task 4.10 (R13): retry state for failed prompts — guarded ALTERs
  // so pre-existing databases gain the columns on the next boot.
  if (!ratingCols.some((c) => c.name === 'next_retry_at')) {
    db.exec('ALTER TABLE chat_close_ratings ADD COLUMN next_retry_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!ratingCols.some((c) => c.name === 'retry_count')) {
    db.exec('ALTER TABLE chat_close_ratings ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0');
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_close_rating_user_report
      ON chat_close_ratings (rated_user_id, rated_at DESC) WHERE status = 'rated';
  `);
  // The backfill UPDATE runs once only, guarded by a settings marker.
  // It already had a WHERE clause, so re-running it was a no-op — but a
  // no-op that still scanned the table on every boot. The marker makes
  // the statement execute exactly once, even for rows with no matching
  // lifecycle event (their WHERE still matches after the first run).
  const backfilled = queryOne<{value: string}>(
    'SELECT value FROM settings WHERE key = ?',
    RATINGS_BACKFILL_MARKER,
  );
  if (!backfilled) {
    db.exec(`
      UPDATE chat_close_ratings
      SET rated_user_id = COALESCE(
            rated_user_id,
            (SELECT e.target_user_id FROM chat_lifecycle_events e WHERE e.id = chat_close_ratings.closed_event_id),
            (SELECT e.actor_user_id FROM chat_lifecycle_events e WHERE e.id = chat_close_ratings.closed_event_id)
          ),
          rated_user_name = CASE
            WHEN rated_user_name != '' THEN rated_user_name
            ELSE COALESCE(
              NULLIF((SELECT e.target_name FROM chat_lifecycle_events e WHERE e.id = chat_close_ratings.closed_event_id), ''),
              (SELECT e.actor_name FROM chat_lifecycle_events e WHERE e.id = chat_close_ratings.closed_event_id),
              ''
            )
          END,
          closed_by_user_id = COALESCE(
            closed_by_user_id,
            (SELECT e.actor_user_id FROM chat_lifecycle_events e WHERE e.id = chat_close_ratings.closed_event_id)
          )
      WHERE rated_user_id IS NULL AND rated_user_name = '';
    `);
    db.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))",
    ).run(RATINGS_BACKFILL_MARKER, new Date().toISOString());
  }
}

{
  const seededRows = queryAll<{key: string}>(
    "SELECT key FROM settings WHERE key LIKE 'default_private_list_seeded:%'",
  );
  if (seededRows.length > 0) {
    for (const row of seededRows) {
      const userId = Number(row.key.slice('default_private_list_seeded:'.length));
      if (Number.isInteger(userId) && userId > 0) {
        db.prepare(
          "DELETE FROM chat_lists WHERE user_id = ? AND LOWER(name) IN ('الخاص', 'private')",
        ).run(userId);
      }
    }
    db.exec("DELETE FROM settings WHERE key LIKE 'default_private_list_seeded:%'");
  }
}



// P2-7: edited-message flag + edit time on cached messages. The gateway
// sends no edit history, so the badge/time derive from MESSAGE_EDITED
// events only; rows cached before this column keep is_edited = 0 and no
// edit time, so unedited messages never gain a phantom badge.
{
  const msgCols = queryAll<{name: string}>('PRAGMA table_info(cached_messages)');
  if (!msgCols.some((c) => c.name === 'is_edited')) {
    db.exec('ALTER TABLE cached_messages ADD COLUMN is_edited INTEGER NOT NULL DEFAULT 0');
  }
  if (!msgCols.some((c) => c.name === 'edited_at')) {
    db.exec('ALTER TABLE cached_messages ADD COLUMN edited_at TEXT');
  }
}

seedAndMigrateRbac();
}
