import crypto from 'node:crypto';
import path from 'node:path';
import {db, dbPath, queryAll, queryOne} from './connection.ts';
import {deduplicateBusinessHourWindows} from './business-hours-repo.ts';
import {deleteSetting, getAccountAliases, getGowaConfig, getSetting, setSetting} from './config-repo.ts';
import {encryptSettingSecret} from './crypto.ts';
import {
  DEVICE_TABLES,
  defaultConnectionNameForUrl,
  getFirstEnabledConnectionId,
  getGowaConnectionWithCredentials,
  setGowaConnectionStatus,
} from './gateway-registry-repo.ts';
import {probeGowa} from '../gowa-client.ts';
import {backupDatabase, pruneBackups, type BackupOptions} from '../../scripts/backup-db.ts';

// Phase 2 (multi-gateway) — one-shot migration of a single-gateway DB
// to the first connection (specs/migration.md).
//
// Task 5.4 (A4) — position: this module deliberately stays in
// `server/db/` (not a migrations folder). It imports `../gowa-client.ts`,
// which imports the `server/db.ts` facade, so the facade must NOT
// re-export it (value import cycle — see `server/db.ts`); it is imported
// directly by `server.ts` only.
//
// Precondition: server/db.ts (schema.ts) has been imported first — it
// creates `gowa_connections` and applies the guarded ADD COLUMNs, so the
// old tables below already carry every later column (is_edited, ...).
// The migration itself runs inside ONE SQLite transaction with
// PRAGMA foreign_keys=OFF (set BEFORE BEGIN — the pragma is a no-op
// inside a transaction) and foreign_key_check before COMMIT, so any
// failure rolls everything back and the old gowa_* keys stay intact.
//
// Backup (Task 0.5, D2): the pre-migration backup goes through the 0.1
// backup tool (`scripts/backup-db.ts` — VACUUM INTO + integrity_check,
// never a bare copy of the main file) into `<dbDir>/backups` with the
// migration label. A checkpoint failure throws and stops the migration
// BEFORE any write; no partial backup is trusted.
//
// Idempotency: the settings key multi_gateway_migrated_v1 plus a
// non-empty gowa_connections table means "already migrated". As a
// defensive superset, a non-empty registry WITHOUT the marker also
// skips (creating a second connection and retagging every row to it
// would corrupt the data — e.g. a fresh-install connection created by
// setup before any migration ran).
//
// A leftover <table>_new table is NOT dropped before CREATE: it signals
// a previous interrupted migration and must fail loudly instead of
// silently discarding unknown data.

export const MIGRATION_MARKER_KEY = 'multi_gateway_migrated_v1';

export type MigrationStatus = 'migrated' | 'already-migrated' | 'skipped-no-config';

export interface MigrationResult {
  status: MigrationStatus;
  connectionId: string | null;
  backupPath: string | null;
  rows: Record<string, number>;
  /** null when no probe ran (skipped / already migrated). */
  probeOk: boolean | null;
}

interface TableInfoRow {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function tableColumns(table: string): TableInfoRow[] {
  return queryAll<TableInfoRow>(`PRAGMA table_info(${table})`);
}

function countRows(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const {table} of DEVICE_TABLES) {
    counts[table] = Number(
      (queryOne<{count: number}>(`SELECT COUNT(*) AS count FROM ${table}`)?.count ?? 0),
    );
  }
  return counts;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

// --- New definitions for the rebuilt tables (categories a + c) --------
// Column lists copied verbatim from server/db/schema.ts (including the
// columns added by its guarded ALTERs), with connection_id first in the
// PRIMARY KEY. The migration test proves the result matches schema.ts
// (PRAGMA table_info + index_list/index_info on a fresh DB).
interface RebuildDef {
  columns: string;
  columnNames: string[];
  indexes: string[];
}

const REBUILD_DEFS: Record<string, RebuildDef> = {
  cached_messages: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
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
    is_edited INTEGER NOT NULL DEFAULT 0,
    edited_at TEXT,
    PRIMARY KEY (connection_id, device_id, chat_jid, id)`,
    columnNames: ['connection_id', 'device_id', 'chat_jid', 'id', 'seq', 'sender_jid', 'sender_display_name', 'content', 'timestamp', 'timestamp_ms', 'is_from_me', 'media_type', 'reactions_json', 'context_metadata', 'filename', 'url', 'file_length', 'is_revoked', 'revoked_at', 'revoked_by', 'is_unread_candidate', 'cached_at', 'updated_at', 'is_edited', 'edited_at'],
    indexes: [
      'CREATE INDEX idx_cached_messages_chat_ts ON cached_messages(connection_id, device_id, chat_jid, timestamp_ms DESC)',
      'CREATE INDEX idx_cached_messages_device_id ON cached_messages(connection_id, device_id, id)',
      'CREATE UNIQUE INDEX idx_cached_messages_seq ON cached_messages(seq DESC)',
      'CREATE INDEX idx_cached_messages_unread_active ON cached_messages(connection_id, device_id, chat_jid, seq, cached_at) WHERE is_from_me = 0 AND is_revoked = 0 AND is_unread_candidate = 1',
    ],
  },
  chat_sync_state: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    last_message_time TEXT NOT NULL DEFAULT '',
    last_message_ms INTEGER NOT NULL DEFAULT 0,
    needs_catchup INTEGER NOT NULL DEFAULT 0,
    catchup_prev_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    has_messages INTEGER,
    PRIMARY KEY (connection_id, device_id, chat_jid)`,
    columnNames: ['connection_id', 'device_id', 'chat_jid', 'last_message_time', 'last_message_ms', 'needs_catchup', 'catchup_prev_ms', 'updated_at', 'has_messages'],
    // Task 3.1 (D7): the needs_catchup index belongs to the current
    // schema — without it here, the phase-0 rebuild would silently drop
    // the index from every migrated legacy DB.
    indexes: [
      'CREATE INDEX idx_chat_sync_state_needs_catchup ON chat_sync_state (needs_catchup, last_message_ms)',
    ],
  },
  chat_assignments: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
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
    PRIMARY KEY (connection_id, device_id, chat_jid)`,
    columnNames: ['connection_id', 'device_id', 'chat_jid', 'status', 'assigned_user_id', 'assigned_at', 'claimed_at', 'closed_by_id', 'closed_at', 'close_reason', 'cached_title', 'last_activity_ms', 'updated_at'],
    indexes: [
      'CREATE INDEX idx_chat_assignments_status_owner ON chat_assignments(status, assigned_user_id, last_activity_ms DESC)',
      'CREATE INDEX idx_chat_assignments_status_device_activity ON chat_assignments(connection_id, status, device_id, last_activity_ms DESC)',
    ],
  },
  chat_device_states: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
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
    PRIMARY KEY (connection_id, device_id, chat_jid)`,
    columnNames: ['connection_id', 'device_id', 'chat_jid', 'is_pinned', 'pinned_at_ms', 'archived_override', 'is_blocked', 'blocked_at_ms', 'cleared_before_ms', 'deleted_before_ms', 'updated_at'],
    indexes: [
      'CREATE INDEX idx_chat_device_states_pinned ON chat_device_states(connection_id, device_id, is_pinned DESC, pinned_at_ms DESC)',
    ],
  },
  user_chat_read_states: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    last_read_at TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    manual_unread INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (connection_id, user_id, device_id, chat_jid)`,
    columnNames: ['connection_id', 'user_id', 'device_id', 'chat_jid', 'last_read_seq', 'last_read_at', 'updated_at', 'manual_unread'],
    indexes: [
      'CREATE INDEX idx_user_chat_read_states_user ON user_chat_read_states(connection_id, user_id, device_id, chat_jid)',
    ],
  },
  user_device_access: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    PRIMARY KEY (connection_id, user_id, device_id)`,
    columnNames: ['connection_id', 'user_id', 'device_id'],
    indexes: [
      'CREATE INDEX idx_user_device_access_user ON user_device_access(connection_id, user_id)',
    ],
  },
  message_reaction_changes: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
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
    PRIMARY KEY (connection_id, device_id, chat_jid, message_id, actor)`,
    columnNames: ['connection_id', 'device_id', 'chat_jid', 'message_id', 'actor', 'emoji', 'sender_jid', 'sender_display_name', 'is_from_me', 'timestamp_ms', 'received_at'],
    indexes: [
      'CREATE INDEX idx_message_reaction_changes_expiry ON message_reaction_changes (received_at) WHERE is_from_me = 0',
    ],
  },
  contact_avatars: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL,
    jid TEXT NOT NULL,
    avatar_url TEXT NOT NULL DEFAULT '',
    image_blob BLOB,
    content_type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('ok', 'none')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, jid)`,
    columnNames: ['connection_id', 'device_id', 'jid', 'avatar_url', 'image_blob', 'content_type', 'status', 'updated_at'],
    indexes: [],
  },
  user_chat_preferences: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    is_favourite INTEGER NOT NULL DEFAULT 0,
    muted_until_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (connection_id, user_id, device_id, chat_jid)`,
    columnNames: ['connection_id', 'user_id', 'device_id', 'chat_jid', 'is_favourite', 'muted_until_ms', 'updated_at'],
    indexes: [
      'CREATE INDEX idx_user_chat_prefs_user ON user_chat_preferences(connection_id, user_id, is_favourite, muted_until_ms)',
    ],
  },
  call_auto_reject_logs: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    caller_jid TEXT NOT NULL,
    caller_name TEXT NOT NULL DEFAULT '',
    reject_status TEXT NOT NULL CHECK(reject_status IN ('pending', 'rejected', 'already_rejected', 'failed')),
    reply_status TEXT NOT NULL CHECK(reply_status IN ('pending', 'sent', 'failed', 'no_message', 'skipped')),
    reply_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (connection_id, device_id, call_id)`,
    columnNames: ['connection_id', 'device_id', 'call_id', 'caller_jid', 'caller_name', 'reject_status', 'reply_status', 'reply_message', 'created_at', 'created_at_ms'],
    indexes: [
      'CREATE INDEX idx_call_auto_reject_logs_device ON call_auto_reject_logs(connection_id, device_id, created_at_ms DESC)',
    ],
  },
  away_reply_log: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL,
    jid TEXT NOT NULL,
    last_sent_at INTEGER NOT NULL,
    last_variant_idx INTEGER NOT NULL DEFAULT -1,
    PRIMARY KEY (connection_id, device_id, jid)`,
    columnNames: ['connection_id', 'device_id', 'jid', 'last_sent_at', 'last_variant_idx'],
    indexes: [],
  },
  chat_list_items: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    list_id INTEGER NOT NULL REFERENCES chat_lists(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, list_id, device_id, chat_jid)`,
    columnNames: ['connection_id', 'list_id', 'device_id', 'chat_jid', 'added_at'],
    indexes: [
      'CREATE INDEX idx_chat_list_items_chat ON chat_list_items(connection_id, device_id, chat_jid)',
    ],
  },
  device_business_settings: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    utc_offset_min INTEGER NOT NULL DEFAULT 180,
    away_messages TEXT NOT NULL DEFAULT '[]',
    min_delay_min INTEGER NOT NULL DEFAULT 2,
    max_delay_min INTEGER NOT NULL DEFAULT 5,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (connection_id, device_id)`,
    columnNames: ['connection_id', 'device_id', 'enabled', 'utc_offset_min', 'away_messages', 'min_delay_min', 'max_delay_min', 'updated_at'],
    indexes: [],
  },
  device_daily_reset_settings: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    reset_hour INTEGER NOT NULL DEFAULT 2 CHECK(reset_hour BETWEEN 0 AND 23),
    timezone TEXT NOT NULL DEFAULT '',
    last_run_date TEXT NOT NULL DEFAULT '',
    last_run_at TEXT,
    last_reset_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (connection_id, device_id)`,
    columnNames: ['connection_id', 'device_id', 'enabled', 'reset_hour', 'timezone', 'last_run_date', 'last_run_at', 'last_reset_count', 'updated_at'],
    indexes: [],
  },
  schedule_ownership: {
    columns: `
    connection_id TEXT NOT NULL DEFAULT '',
    schedule_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL DEFAULT '',
    chat_jid TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (connection_id, schedule_id)`,
    columnNames: ['connection_id', 'schedule_id', 'device_id', 'created_by_user_id', 'created_by_name', 'chat_jid', 'created_at'],
    indexes: [
      'CREATE INDEX idx_schedule_ownership_creator ON schedule_ownership(created_by_user_id)',
    ],
  },
};

// --- Indexes for category-b tables (PK unchanged) -----------------------
// schema.ts already ran CREATE INDEX IF NOT EXISTS for these, but on an
// old DB a same-named index with the OLD definition survives (IF NOT
// EXISTS is a no-op) — so the migration drops and recreates each one
// with the connection_id-prefixed definition. {name, sql} pairs.
// Exported (with migrateCategoryB below) so tests can prove the list
// covers every schema.ts index — a missing entry is a silent drop on
// the next rebuild (review fix, phase 3, item 4).
export const CATEGORY_B_INDEXES: Record<string, Array<{name: string; sql: string}>> = {
  conversation_notes: [
    {
      name: 'idx_conversation_notes_chat',
      sql: 'CREATE INDEX idx_conversation_notes_chat ON conversation_notes(connection_id, device_id, chat_jid, is_pinned DESC, updated_at DESC)',
    },
  ],
  note_edit_history: [
    {
      name: 'idx_note_edit_history_note',
      sql: 'CREATE INDEX idx_note_edit_history_note ON note_edit_history(note_id, edited_at DESC, id DESC)',
    },
  ],
  chat_lifecycle_events: [
    {
      name: 'idx_chat_lifecycle_events_chat',
      sql: 'CREATE INDEX idx_chat_lifecycle_events_chat ON chat_lifecycle_events(connection_id, device_id, chat_jid, id ASC)',
    },
  ],
  business_hour_windows: [
    {
      name: 'idx_business_hour_windows_device',
      sql: 'CREATE INDEX idx_business_hour_windows_device ON business_hour_windows(connection_id, device_id)',
    },
    {
      name: 'idx_business_hour_windows_unique',
      sql: 'CREATE UNIQUE INDEX idx_business_hour_windows_unique ON business_hour_windows(connection_id, device_id, days, start_time, end_time)',
    },
  ],
  pending_away_replies: [
    {
      name: 'idx_pending_away_replies_device_jid',
      sql: 'CREATE INDEX idx_pending_away_replies_device_jid ON pending_away_replies(connection_id, device_id, jid)',
    },
    {
      name: 'idx_pending_away_replies_scheduled',
      sql: 'CREATE INDEX idx_pending_away_replies_scheduled ON pending_away_replies(scheduled_at)',
    },
  ],
  chat_close_ratings: [
    {
      name: 'idx_close_rating_pending_chat',
      sql: "CREATE UNIQUE INDEX idx_close_rating_pending_chat ON chat_close_ratings (connection_id, device_id, chat_jid) WHERE status = 'pending'",
    },
    {
      name: 'idx_close_rating_queued',
      sql: "CREATE INDEX idx_close_rating_queued ON chat_close_ratings (closed_event_id) WHERE status = 'queued'",
    },
    {
      name: 'idx_close_rating_pending_webhook',
      sql: "CREATE INDEX idx_close_rating_pending_webhook ON chat_close_ratings (chat_jid, expires_at) WHERE status = 'pending'",
    },
    {
      name: 'idx_close_rating_reply',
      sql: 'CREATE UNIQUE INDEX idx_close_rating_reply ON chat_close_ratings (connection_id, device_id, chat_jid, reply_message_id) WHERE reply_message_id IS NOT NULL',
    },
    {
      name: 'idx_close_rating_report',
      sql: "CREATE INDEX idx_close_rating_report ON chat_close_ratings (connection_id, device_id, rated_at DESC) WHERE status = 'rated'",
    },
    {
      name: 'idx_close_rating_user_report',
      sql: "CREATE INDEX idx_close_rating_user_report ON chat_close_ratings (rated_user_id, rated_at DESC) WHERE status = 'rated'",
    },
    // Review fix (phase 3, item 4): Task 3.1 (D7) added this index in
    // schema.ts but it was missing here — a future rebuild of the
    // table through the migration path would have dropped it silently
    // until the next boot.
    {
      name: 'idx_close_rating_device_status',
      sql: 'CREATE INDEX idx_close_rating_device_status ON chat_close_ratings (device_id, status, rated_at DESC)',
    },
  ],
  // Review fix (phase 3, item 4): the parity test caught a second gap
  // of the same class — this index exists in schema.ts but was missing
  // here, so a rebuild of the table would have dropped it silently.
  sent_message_idempotency: [
    {
      name: 'idx_sent_message_idempotency_expires',
      sql: 'CREATE INDEX idx_sent_message_idempotency_expires ON sent_message_idempotency(expires_at)',
    },
  ],
};

function rebuildTable(table: string, connectionId: string): void {
  const def = REBUILD_DEFS[table];
  if (!def) throw new Error(`No rebuild definition for table ${table}`);
  const oldCols = tableColumns(table).map((c) => c.name);
  const insertCols = oldCols.filter(
    (c) => c !== 'connection_id' && def.columnNames.includes(c),
  );
  const dropped = oldCols.filter((c) => c !== 'connection_id' && !def.columnNames.includes(c));
  if (dropped.length > 0) {
    console.warn(`[migration] ${table}: dropping unknown old columns: ${dropped.join(', ')}`);
  }
  db.exec(`CREATE TABLE ${quoteIdent(`${table}_new`)} (${def.columns})`);
  const colsSql = insertCols.map(quoteIdent).join(', ');
  db.prepare(
    `INSERT INTO ${quoteIdent(`${table}_new`)} (connection_id, ${colsSql}) SELECT ?, ${colsSql} FROM ${quoteIdent(table)}`,
  ).run(connectionId);
  db.exec(`DROP TABLE ${quoteIdent(table)}`);
  db.exec(`ALTER TABLE ${quoteIdent(`${table}_new`)} RENAME TO ${quoteIdent(table)}`);
  for (const indexSql of def.indexes) {
    db.exec(indexSql);
  }
}

// Test seam (review fix, phase 3, item 4): the category-B index step,
// exported so tests can prove a rebuild restores every schema.ts
// index for the table. Returns how many business_hour_windows rows
// the dedup below removed (0 for every other table) so the caller
// can let the row-count verification allow exactly that difference.
export function migrateCategoryB(table: string, connectionId: string): number {
  const cols = tableColumns(table).map((c) => c.name);
  if (!cols.includes('connection_id')) {
    db.exec(`ALTER TABLE ${quoteIdent(table)} ADD COLUMN connection_id TEXT NOT NULL DEFAULT ''`);
  }
  db.prepare(`UPDATE ${quoteIdent(table)} SET connection_id = ?`).run(connectionId);
  // Review fix (phase 3, re-review): dedup BEFORE creating the
  // UNIQUE index. A legacy DB may hold duplicate windows — byte-
  // identical rows, or [1,2] next to [2,1] (Zod only rejected exact
  // duplicates) — and CREATE UNIQUE INDEX throws on the identical
  // ones, rolling the whole migration back and refusing the boot.
  // The boot dedup in schema.ts is guarded on the connection_id
  // column, so it is skipped on exactly this legacy shape; the
  // migration must dedup itself, after the stamp above (the UNIQUE
  // key includes connection_id) and before the index loop below.
  let dedupedRows = 0;
  if (table === 'business_hour_windows') {
    const {removed, rewritten} = deduplicateBusinessHourWindows();
    dedupedRows = removed;
    if (removed > 0 || rewritten > 0) {
      console.log(
        `[migration] business_hour_windows: deduped ${removed} duplicate window(s), canonicalised ${rewritten} survivor(s) before creating the UNIQUE index`,
      );
    }
  }
  for (const {name, sql} of CATEGORY_B_INDEXES[table] ?? []) {
    db.exec(`DROP INDEX IF EXISTS ${quoteIdent(name)}`);
    db.exec(sql);
  }
  return dedupedRows;
}

function rewriteAliasKeys(connectionId: string): void {
  const aliases = getAccountAliases();
  const rewritten: Record<string, string> = {};
  let changed = false;
  for (const [key, value] of Object.entries(aliases)) {
    if (key.includes('::')) {
      rewritten[key] = value;
    } else {
      rewritten[`${connectionId}::${key}`] = value;
      changed = true;
    }
  }
  if (changed) {
    setSetting('account_aliases', JSON.stringify(rewritten));
  }
}

function verifyMigration(
  connectionId: string,
  countsBefore: Record<string, number>,
  // Review fix (phase 3, re-review): rows deliberately removed by the
  // business_hour_windows dedup inside migrateCategoryB — the check
  // allows exactly that many fewer rows, no more, so the dedup cannot
  // silently hide any other loss.
  dedupedCounts: Record<string, number> = {},
): Record<string, number> {
  const countsAfter = countRows();
  for (const {table} of DEVICE_TABLES) {
    const allowed = (dedupedCounts[table] ?? 0);
    if (countsBefore[table] - allowed !== countsAfter[table]) {
      throw new Error(
        `Migration row-count mismatch for ${table}: before=${countsBefore[table]} after=${countsAfter[table]}${allowed > 0 ? ` (deduped ${allowed})` : ''}`,
      );
    }
    const untagged = queryOne<{count: number}>(
      `SELECT COUNT(*) AS count FROM ${quoteIdent(table)} WHERE connection_id = ''`,
    )?.count ?? 0;
    if (untagged > 0) {
      throw new Error(`Migration left ${untagged} untagged rows in ${table}`);
    }
    const cols = tableColumns(table);
    const pkCols = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
    const category = DEVICE_TABLES.find((t) => t.table === table)?.category;
    if (category === 'a' || category === 'c') {
      if (pkCols[0]?.name !== 'connection_id') {
        throw new Error(`Migration did not rebuild the PK of ${table} with connection_id first`);
      }
    } else if (!cols.some((c) => c.name === 'connection_id')) {
      throw new Error(`Migration did not add connection_id to ${table}`);
    }
  }
  const connectionRows = queryOne<{count: number}>(
    'SELECT COUNT(*) AS count FROM gowa_connections WHERE id = ?',
    connectionId,
  )?.count ?? 0;
  if (connectionRows !== 1) {
    throw new Error(`Migration did not create exactly one connection row (got ${connectionRows})`);
  }
  const violations = queryAll<Record<string, unknown>>('PRAGMA foreign_key_check');
  if (violations.length > 0) {
    throw new Error(`Migration foreign_key_check failed: ${JSON.stringify(violations)}`);
  }
  return countsAfter;
}

/**
 * Task 0.5 (D1/D2) — the pre-migration backup. Uses the 0.1 backup tool
 * (VACUUM INTO + integrity_check, never a bare copy of the main file):
 * a checkpoint failure throws and stops the migration BEFORE any write,
 * and no partial backup is trusted. Backups land in `<dbDir>/backups`
 * with the migration label, so the 30-day pre-migration retention
 * rotation covers them.
 *
 * Task 3.5 (D13): a successful backup also rotates the directory
 * (7 days periodic, 30 days pre-migration). A prune failure is
 * housekeeping, never a migration failure — it is logged and the
 * backup still stands.
 */
export function makeBackup(label: string, options: BackupOptions = {}): string | null {
  if (dbPath === ':memory:') {
    console.log('[migration] in-memory DB: no backup file');
    return null;
  }
  const destDir = path.join(path.dirname(dbPath), 'backups');
  const result = backupDatabase(dbPath, destDir, {...options, label});
  try {
    const pruned = pruneBackups(destDir);
    if (pruned.deleted.length > 0) {
      console.log(`[migration] backup rotation pruned ${pruned.deleted.length} file(s): ${pruned.deleted.join(', ')}`);
    }
  } catch (err) {
    console.warn('[migration] backup rotation failed (housekeeping only — backup kept)', err);
  }
  return result.backupPath;
}

/** Test seam for 0.5: inject a failing checkpoint to prove a migration aborts before any write. */
export interface MigrationBackupOptions {
  checkpoint?: BackupOptions['checkpoint'];
}

/**
 * Phase 5, task 5.6 (A8) — read-only gate for the `server.ts` boot
 * migration: is there any single-gateway state left to migrate?
 * "State" is legacy settings keys (`gowa_url` / `gowa_username` /
 * `gowa_password`), the `GOWA_URL` env bootstrap, or any `''`
 * (`TRANSITIONAL_CONNECTION_ID`) rows in the device tables.
 *
 * The env case counts on purpose: a fresh install whose only config is
 * the env var has no rows, yet the migration must still run — it creates
 * the first connection from the env values
 * (`tests/gateway-migration.test.ts`: "migrates from environment values
 * when the DB holds no config"). "Rows exist" alone would skip that
 * install and leave it connection-less, so the gate is state, not rows.
 * Pure reads — no settings upgrade, no backup, no writes.
 */
export function hasSingleGatewayState(): boolean {
  if ((getSetting('gowa_url') ?? '').trim()) return true;
  if ((getSetting('gowa_username') ?? '').trim()) return true;
  if ((getSetting('gowa_password') ?? '').trim()) return true;
  if ((process.env.GOWA_URL ?? '').trim()) return true;
  for (const {table} of DEVICE_TABLES) {
    const untagged =
      queryOne<{count: number}>(
        `SELECT COUNT(*) AS count FROM ${quoteIdent(table)} WHERE connection_id = ''`,
      )?.count ?? 0;
    if (untagged > 0) return true;
  }
  return false;
}

export async function migrateSingleGatewayToFirstConnection(
  backupOptions: MigrationBackupOptions = {},
): Promise<MigrationResult> {
  const marker = getSetting(MIGRATION_MARKER_KEY);
  const connectionCount = Number(
    queryOne<{count: number}>('SELECT COUNT(*) AS count FROM gowa_connections')?.count ?? 0,
  );
  if (marker && connectionCount > 0) {
    console.log('[migration] already migrated (marker present)');
    return {status: 'already-migrated', connectionId: null, backupPath: null, rows: {}, probeOk: null};
  }
  if (connectionCount > 0) {
    // Defensive superset of the spec's skip rule (see header): a
    // non-empty registry without the marker still means "do not create
    // a second connection and retag everything".
    console.log('[migration] already migrated (connections exist, marker missing — skipping)');
    return {status: 'already-migrated', connectionId: null, backupPath: null, rows: {}, probeOk: null};
  }

  // Review fix 7 — the backup comes FIRST. getGowaConfig() below
  // upgrades a plaintext legacy password to encrypted ON READ
  // (config-repo behaviour), i.e. it WRITES — so calling it before
  // makeBackup() would bake the upgraded value into the "pre-migration"
  // backup and the claim "a checkpoint failure stops the migration
  // before any write" would be literally false. The presence check
  // here is read-only on purpose: the legacy setting, the env var, or
  // the first enabled connection's URL — the same three sources
  // getGowaConfig() consults, without decrypting or upgrading anything.
  const legacyUrl = (getSetting('gowa_url') ?? '').trim();
  const envUrl = (process.env.GOWA_URL ?? '').trim();
  const firstConnectionUrl =
    queryOne<{url: string}>(
      'SELECT url FROM gowa_connections WHERE enabled = 1 ORDER BY rowid ASC LIMIT 1',
    )?.url?.trim() ?? '';
  if (!legacyUrl && !envUrl && !firstConnectionUrl) {
    console.log('[migration] skipped-no-config (fresh install: no gowa URL anywhere)');
    return {status: 'skipped-no-config', connectionId: null, backupPath: null, rows: {}, probeOk: null};
  }

  const backupPath = makeBackup('pre-multi-gateway', backupOptions);
  console.log(`[migration] backup at ${backupPath ?? '(none — in-memory DB)'}`);

  // Only now may the config be read: the plaintext upgrade (if any)
  // happens AFTER the backup holds the exact pre-migration bytes.
  const config = getGowaConfig();
  if (!config.url) {
    console.log('[migration] skipped-no-config (config URL vanished after backup — no migration)');
    return {status: 'skipped-no-config', connectionId: null, backupPath, rows: {}, probeOk: null};
  }

  const connectionId = crypto.randomUUID();
  const name = defaultConnectionNameForUrl(config.url);
  const now = new Date().toISOString();
  const passwordEnc = config.password ? encryptSettingSecret(config.password) : '';
  const webhookSecret = (process.env.GOWA_WEBHOOK_SECRET ?? '').trim();
  const webhookSecretEnc = webhookSecret ? encryptSettingSecret(webhookSecret) : '';

  let countsAfter: Record<string, number> = {};
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const countsBefore = countRows();
      db.prepare(
        `INSERT INTO gowa_connections
           (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'unknown', '', 0, ?, ?)`,
      ).run(connectionId, name, config.url, config.username, passwordEnc, webhookSecretEnc, now, now);

      const dedupedCounts: Record<string, number> = {};
      for (const {table, category} of DEVICE_TABLES) {
        if (category === 'b') {
          const removed = migrateCategoryB(table, connectionId);
          if (removed > 0) dedupedCounts[table] = removed;
        } else {
          rebuildTable(table, connectionId);
        }
      }
      rewriteAliasKeys(connectionId);
      countsAfter = verifyMigration(connectionId, countsBefore, dedupedCounts);

      // Delete the legacy keys ONLY after every verification passed.
      deleteSetting('gowa_url');
      deleteSetting('gowa_username');
      deleteSetting('gowa_password');
      setSetting(
        MIGRATION_MARKER_KEY,
        JSON.stringify({connection_id: connectionId, migrated_at: now, rows: countsAfter}),
      );
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors — the original error is reported.
      }
      throw err;
    }
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }

  // Post-commit smoke probe: a down gateway must NOT fail the
  // migration — it only records status='unreachable' with a warning.
  // The migrated connection stays 'unknown' until a later probe or
  // reconciliation proves it connected (specs/registry.md lifecycle).
  let probeOk: boolean | null = null;
  try {
    const creds = getGowaConnectionWithCredentials(connectionId);
    if (!creds) {
      console.warn('[migration] connection row vanished after commit — probe skipped');
    } else {
      const result = await probeGowa({
        url: creds.url,
        username: creds.username,
        password: creds.password,
      });
      probeOk = result.ok;
      if (!result.ok) {
        setGowaConnectionStatus(connectionId, 'unreachable', result.error ?? '');
        console.warn(
          `[migration] probe of the migrated connection failed (${result.code ?? 'UNKNOWN'}) — status='unreachable', migration itself succeeded`,
        );
      } else {
        console.log(`[migration] migrated connection ${connectionId} (${name}) — probe ok`);
      }
    }
  } catch (err) {
    probeOk = false;
    console.warn('[migration] post-migration probe threw — migration itself succeeded', err);
  }

  console.log(`[migration] migrated: connection=${connectionId} name=${name} backup=${backupPath ?? '(none)'}`);
  return {status: 'migrated', connectionId, backupPath, rows: countsAfter, probeOk};
}

// Stage 6 convergence (item 4) — backfill of pre-migration '' rows.
//
// Before multi-gateway there was exactly ONE connection, so every legacy
// `connection_id = ''` row belongs to the first (earliest-created)
// connection — no per-row guessing is involved. This stamps those rows
// to that connection across all 21 device tables (DEVICE_TABLES).
//
// Collision: a '' row whose key already exists under the target
// connection (e.g. an assignment claimed under the real connection
// while a '' shadow row survived) cannot be stamped — the UNIQUE
// constraint forbids it. The shadowed '' row is DROPPED: exact-scope
// readers already prefer the real row, so observable behaviour is
// preserved, and the drop is counted per table in `dropped`.
//
// Idempotency: the settings key multi_gateway_backfill_v1 is set only
// on success; a re-run is a no-op. `nothing-to-backfill` deliberately
// does NOT set the marker — '' rows may appear later (e.g. a restore
// from a pre-migration backup) and must still be backfilled then.
//
// Failure = full rollback (single transaction, PRAGMA foreign_keys=OFF,
// backup first, row counts before/after, zero '' rows, foreign_key_check
// — the same pattern as migrateSingleGatewayToFirstConnection).

export const BACKFILL_MARKER_KEY = 'multi_gateway_backfill_v1';

export type BackfillStatus =
  | 'backfilled'
  | 'already-backfilled'
  | 'nothing-to-backfill'
  | 'skipped-no-connections';

export interface BackfillResult {
  status: BackfillStatus;
  connectionId: string | null;
  backupPath: string | null;
  /** Rows stamped to the target connection, per table. */
  rows: Record<string, number>;
  /** Shadowed '' rows dropped on collision, per table. */
  dropped: Record<string, number>;
  countsBefore: Record<string, number>;
  countsAfter: Record<string, number>;
}

function countEmptyRows(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const {table} of DEVICE_TABLES) {
    counts[table] = Number(
      queryOne<{count: number}>(
        `SELECT COUNT(*) AS count FROM ${quoteIdent(table)} WHERE connection_id = ''`,
      )?.count ?? 0,
    );
  }
  return counts;
}

function verifyBackfill(
  countsBefore: Record<string, number>,
  dropped: Record<string, number>,
): Record<string, number> {
  const countsAfter = countRows();
  for (const {table} of DEVICE_TABLES) {
    const expected = countsBefore[table] - (dropped[table] ?? 0);
    if (countsAfter[table] !== expected) {
      throw new Error(
        `Backfill row-count mismatch for ${table}: before=${countsBefore[table]} dropped=${dropped[table] ?? 0} after=${countsAfter[table]}`,
      );
    }
    const untagged = Number(
      queryOne<{count: number}>(
        `SELECT COUNT(*) AS count FROM ${quoteIdent(table)} WHERE connection_id = ''`,
      )?.count ?? 0,
    );
    if (untagged > 0) {
      throw new Error(`Backfill left ${untagged} untagged rows in ${table}`);
    }
  }
  const violations = queryAll<Record<string, unknown>>('PRAGMA foreign_key_check');
  if (violations.length > 0) {
    throw new Error(`Backfill foreign_key_check failed: ${JSON.stringify(violations)}`);
  }
  return countsAfter;
}

export function backfillLegacyConnectionIds(
  backupOptions: MigrationBackupOptions = {},
): BackfillResult {
  const emptyResult = (): BackfillResult => ({
    status: 'skipped-no-connections',
    connectionId: null,
    backupPath: null,
    rows: {},
    dropped: {},
    countsBefore: {},
    countsAfter: {},
  });

  // Task 0.3 (X1): the marker is NOT the source of truth — the '' row
  // count is. A '' row can appear after a backfill (e.g. a restore from
  // a pre-migration backup), and the marker must not hide it: count
  // '' first; only when there is nothing left to migrate may the marker
  // short-circuit a re-run.
  const markerRaw = getSetting(BACKFILL_MARKER_KEY);
  const connectionId = getFirstEnabledConnectionId();
  if (!connectionId) {
    console.log('[migration] backfill skipped — no connections in the registry');
    return emptyResult();
  }

  const countsBefore = countRows();
  const emptyBefore = countEmptyRows();
  const totalEmpty = Object.values(emptyBefore).reduce((a, b) => a + b, 0);
  if (totalEmpty === 0) {
    if (markerRaw) {
      let markerConnectionId: string | null = null;
      try {
        markerConnectionId = (JSON.parse(markerRaw) as {connection_id?: string}).connection_id ?? null;
      } catch {
        // Non-JSON marker value — still means "applied".
      }
      console.log('[migration] backfill already applied (marker present, no legacy rows)');
      return {
        ...emptyResult(),
        status: 'already-backfilled',
        connectionId: markerConnectionId,
        countsBefore,
        countsAfter: countsBefore,
      };
    }
    console.log('[migration] backfill: no legacy rows — nothing to do (marker NOT set)');
    return {
      ...emptyResult(),
      status: 'nothing-to-backfill',
      connectionId,
      countsBefore,
      countsAfter: countsBefore,
    };
  }

  const backupPath = makeBackup('pre-backfill', backupOptions);
  console.log(
    `[migration] backfill: ${totalEmpty} legacy '' rows → first connection ${connectionId} (backup ${backupPath ?? '(none — in-memory DB)'})`,
  );

  const rows: Record<string, number> = {};
  const dropped: Record<string, number> = {};
  let countsAfter: Record<string, number> = {};
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const {table} of DEVICE_TABLES) {
        if (emptyBefore[table] === 0) {
          rows[table] = 0;
          dropped[table] = 0;
          continue;
        }
        let stamped = 0;
        let droppedInTable = 0;
        db.exec('SAVEPOINT backfill_table');
        try {
          stamped = Number(
            db
              .prepare(`UPDATE ${quoteIdent(table)} SET connection_id = ? WHERE connection_id = ''`)
              .run(connectionId).changes,
          );
          db.exec('RELEASE SAVEPOINT backfill_table');
        } catch (err) {
          db.exec('ROLLBACK TO SAVEPOINT backfill_table');
          db.exec('RELEASE SAVEPOINT backfill_table');
          // Blind stamp collided with a real row under the target
          // connection: stamp row by row, dropping the shadowed '' rows.
          const rowids = queryAll<{rowid: number}>(
            `SELECT rowid FROM ${quoteIdent(table)} WHERE connection_id = ''`,
          );
          for (const {rowid} of rowids) {
            try {
              stamped += Number(
                db
                  .prepare(
                    `UPDATE ${quoteIdent(table)} SET connection_id = ? WHERE rowid = ? AND connection_id = ''`,
                  )
                  .run(connectionId, rowid).changes,
              );
            } catch (rowErr) {
              // node:sqlite reports constraint failures as ERR_SQLITE_ERROR
              // with the extended code in `errcode` (1555 = UNIQUE,
              // 2067 = PRIMARYKEY; primary code 19 = SQLITE_CONSTRAINT).
              // Anything else is a real failure: roll the whole backfill back.
              const errcode = (rowErr as {errcode?: number}).errcode ?? 0;
              if ((errcode & 0xff) !== 19) throw rowErr;
              db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE rowid = ?`).run(rowid);
              droppedInTable += 1;
            }
          }
        }
        rows[table] = stamped;
        dropped[table] = droppedInTable;
      }
      countsAfter = verifyBackfill(countsBefore, dropped);
      setSetting(
        BACKFILL_MARKER_KEY,
        JSON.stringify({
          connection_id: connectionId,
          backfilled_at: new Date().toISOString(),
          rows,
          dropped,
        }),
      );
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors — the original error is reported.
      }
      throw err;
    }
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }

  const stampedTotal = Object.values(rows).reduce((a, b) => a + b, 0);
  const droppedTotal = Object.values(dropped).reduce((a, b) => a + b, 0);
  console.log(
    `[migration] backfill: stamped ${stampedTotal} rows, dropped ${droppedTotal} shadowed rows — marker ${BACKFILL_MARKER_KEY}`,
  );
  return {status: 'backfilled', connectionId, backupPath, rows, dropped, countsBefore, countsAfter};
}
