import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';
import {countConnectionRows} from './helpers/seed-connection-rows.ts';

/**
 * Phase 2.4 — migration tests.
 *
 * The main scenario builds a genuinely OLD-schema DB (pre-phase-1: no
 * connection_id anywhere, old PKs, old indexes, plaintext gowa_password
 * in settings) with raw node:sqlite BEFORE any server module is
 * imported, then imports server/db.ts (schema.ts applies its guarded
 * ADD COLUMNs, exactly as a real server start would) and runs the
 * migration in-process. The fresh-install / env-only / down-gateway
 * scenarios run the migration in a child process instead (see
 * tests/helpers/run-migration.ts), so each gets its own DB file.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), after GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-migration-'));
const dbPath = path.join(tmpDir, 'old.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const LEGACY_PASSWORD = ['legacy', 'plain', 'pw'].join('-');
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
  // in the repo's DEVICE_TABLES — the migration's row counts cover it.
  'sent_message_idempotency',
  // Task 3.3 (D6): the deletion tombstone is a device table too.
  'deleted_chats',
];

const OLD_SCHEMA_SQL = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'agent')),
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE chat_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, name COLLATE NOCASE)
);
CREATE TABLE cached_messages (
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL,
  sender_jid TEXT NOT NULL DEFAULT '', sender_display_name TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '', timestamp TEXT NOT NULL DEFAULT '',
  timestamp_ms INTEGER NOT NULL DEFAULT 0, is_from_me INTEGER NOT NULL DEFAULT 0,
  media_type TEXT NOT NULL DEFAULT '', reactions_json TEXT NOT NULL DEFAULT '[]',
  context_metadata TEXT NOT NULL DEFAULT '', filename TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '', file_length INTEGER NOT NULL DEFAULT 0,
  is_revoked INTEGER NOT NULL DEFAULT 0, revoked_at TEXT, revoked_by TEXT,
  is_unread_candidate INTEGER NOT NULL DEFAULT 0, cached_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, chat_jid, id)
);
CREATE INDEX idx_cached_messages_chat_ts ON cached_messages(device_id, chat_jid, timestamp_ms DESC);
CREATE INDEX idx_cached_messages_device_id ON cached_messages(device_id, id);
CREATE INDEX idx_cached_messages_seq ON cached_messages(seq DESC);
CREATE INDEX idx_cached_messages_unread_active ON cached_messages(device_id, chat_jid, seq, cached_at) WHERE is_from_me = 0 AND is_revoked = 0 AND is_unread_candidate = 1;
CREATE TABLE chat_sync_state (
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  last_message_time TEXT NOT NULL DEFAULT '', last_message_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, chat_jid)
);
CREATE TABLE chat_assignments (
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'open', 'closed')),
  assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, assigned_at TEXT, claimed_at TEXT,
  closed_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL, closed_at TEXT,
  close_reason TEXT NOT NULL DEFAULT '', cached_title TEXT NOT NULL DEFAULT '',
  last_activity_ms INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, chat_jid)
);
CREATE INDEX idx_chat_assignments_status_owner ON chat_assignments(status, assigned_user_id, last_activity_ms DESC);
CREATE INDEX idx_chat_assignments_status_device_activity ON chat_assignments(status, device_id, last_activity_ms DESC);
CREATE TABLE chat_device_states (
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0, pinned_at_ms INTEGER NOT NULL DEFAULT 0,
  archived_override INTEGER, is_blocked INTEGER NOT NULL DEFAULT 0,
  blocked_at_ms INTEGER NOT NULL DEFAULT 0, cleared_before_ms INTEGER NOT NULL DEFAULT 0,
  deleted_before_ms INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, chat_jid)
);
CREATE INDEX idx_chat_device_states_pinned ON chat_device_states(device_id, is_pinned DESC, pinned_at_ms DESC);
CREATE TABLE user_chat_read_states (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  last_read_seq INTEGER NOT NULL DEFAULT 0, last_read_at TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id, chat_jid)
);
CREATE INDEX idx_user_chat_read_states_user ON user_chat_read_states(user_id, device_id, chat_jid);
CREATE TABLE user_device_access (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id)
);
CREATE INDEX idx_user_device_access_user ON user_device_access(user_id);
CREATE TABLE message_reaction_changes (
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL, message_id TEXT NOT NULL,
  actor TEXT NOT NULL, emoji TEXT NOT NULL, sender_jid TEXT NOT NULL,
  sender_display_name TEXT, is_from_me INTEGER NOT NULL,
  timestamp_ms INTEGER NOT NULL, received_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, chat_jid, message_id, actor)
);
CREATE INDEX idx_message_reaction_changes_expiry ON message_reaction_changes (received_at) WHERE is_from_me = 0;
CREATE TABLE contact_avatars (
  device_id TEXT NOT NULL, jid TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '', image_blob BLOB,
  content_type TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('ok', 'none')), updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, jid)
);
CREATE TABLE user_chat_preferences (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  is_favourite INTEGER NOT NULL DEFAULT 0, muted_until_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, device_id, chat_jid)
);
CREATE INDEX idx_user_chat_prefs_user ON user_chat_preferences(user_id, is_favourite, muted_until_ms);
CREATE TABLE call_auto_reject_logs (
  device_id TEXT NOT NULL, call_id TEXT NOT NULL, caller_jid TEXT NOT NULL,
  caller_name TEXT NOT NULL DEFAULT '',
  reject_status TEXT NOT NULL CHECK(reject_status IN ('pending', 'rejected', 'already_rejected', 'failed')),
  reply_status TEXT NOT NULL CHECK(reply_status IN ('pending', 'sent', 'failed', 'no_message', 'skipped')),
  reply_message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (device_id, call_id)
);
CREATE INDEX idx_call_auto_reject_logs_device ON call_auto_reject_logs(device_id, created_at_ms DESC);
CREATE TABLE away_reply_log (
  device_id TEXT NOT NULL, jid TEXT NOT NULL,
  last_sent_at INTEGER NOT NULL, last_variant_idx INTEGER NOT NULL DEFAULT -1,
  PRIMARY KEY (device_id, jid)
);
CREATE TABLE chat_list_items (
  list_id INTEGER NOT NULL REFERENCES chat_lists(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL, added_at INTEGER NOT NULL,
  PRIMARY KEY (list_id, device_id, chat_jid)
);
CREATE INDEX idx_chat_list_items_chat ON chat_list_items(device_id, chat_jid);
CREATE TABLE device_business_settings (
  device_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  utc_offset_min INTEGER NOT NULL DEFAULT 180, away_messages TEXT NOT NULL DEFAULT '[]',
  min_delay_min INTEGER NOT NULL DEFAULT 2, max_delay_min INTEGER NOT NULL DEFAULT 5,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_id)
);
CREATE TABLE device_daily_reset_settings (
  device_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  reset_hour INTEGER NOT NULL DEFAULT 2 CHECK(reset_hour BETWEEN 0 AND 23),
  timezone TEXT NOT NULL DEFAULT '', last_run_date TEXT NOT NULL DEFAULT '',
  last_run_at TEXT, last_reset_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_id)
);
CREATE TABLE conversation_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  created_by_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by_name TEXT NOT NULL, content TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_conversation_notes_chat ON conversation_notes(device_id, chat_jid, is_pinned DESC, updated_at DESC);
CREATE TABLE note_edit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL REFERENCES conversation_notes(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  edited_by_id INTEGER NOT NULL, edited_by_name TEXT NOT NULL,
  previous_content TEXT NOT NULL, new_content TEXT NOT NULL, edited_at TEXT NOT NULL
);
CREATE INDEX idx_note_edit_history_note ON note_edit_history(note_id, edited_at DESC, id DESC);
CREATE TABLE chat_lifecycle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL, event_type TEXT NOT NULL,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, actor_name TEXT NOT NULL DEFAULT '',
  target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, target_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, created_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_chat_lifecycle_events_chat ON chat_lifecycle_events(device_id, chat_jid, id ASC);
CREATE TABLE business_hour_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL, days TEXT NOT NULL DEFAULT '[]',
  start_time TEXT NOT NULL, end_time TEXT NOT NULL
);
CREATE INDEX idx_business_hour_windows_device ON business_hour_windows(device_id);
CREATE TABLE pending_away_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL, jid TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX idx_pending_away_replies_device_jid ON pending_away_replies(device_id, jid);
CREATE INDEX idx_pending_away_replies_scheduled ON pending_away_replies(scheduled_at);
CREATE TABLE chat_close_ratings (
  closed_event_id INTEGER PRIMARY KEY,
  device_id TEXT NOT NULL, chat_jid TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued', 'sending', 'pending', 'rated', 'expired', 'failed')),
  expires_at INTEGER NOT NULL, sent_at INTEGER, prompt_message_id TEXT,
  reply_message_id TEXT, score INTEGER CHECK(score BETWEEN 1 AND 5), rated_at TEXT
);
CREATE UNIQUE INDEX idx_close_rating_pending_chat ON chat_close_ratings (device_id, chat_jid) WHERE status = 'pending';
CREATE INDEX idx_close_rating_queued ON chat_close_ratings (closed_event_id) WHERE status = 'queued';
CREATE INDEX idx_close_rating_pending_webhook ON chat_close_ratings (chat_jid, expires_at) WHERE status = 'pending';
CREATE UNIQUE INDEX idx_close_rating_reply ON chat_close_ratings (device_id, chat_jid, reply_message_id) WHERE reply_message_id IS NOT NULL;
CREATE INDEX idx_close_rating_report ON chat_close_ratings (device_id, rated_at DESC) WHERE status = 'rated';
CREATE TABLE schedule_ownership (
  schedule_id TEXT NOT NULL,
  device_id TEXT NOT NULL, created_by_user_id INTEGER NOT NULL,
  created_by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
  PRIMARY KEY (schedule_id)
);
CREATE INDEX idx_schedule_ownership_creator ON schedule_ownership(created_by_user_id);
`;

function seedOldDb(raw: DatabaseSync, gowaUrl: string): void {
  const now = Date.now();
  const iso = new Date().toISOString();
  raw.prepare(
    "INSERT INTO users (id, username, display_name, role, password_hash, is_active, created_at) VALUES (1, 'oldadmin', 'Old Admin', 'admin', 'scrypt:00:00', 1, ?)",
  ).run(iso);
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gowa_url', ?, ?)").run(gowaUrl, iso);
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gowa_username', 'legacy-user', ?)").run(iso);
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gowa_password', ?, ?)").run(LEGACY_PASSWORD, iso);
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('account_aliases', ?, ?)").run(
    JSON.stringify({d1: 'Legacy Line', d2: 'Second Line'}),
    iso,
  );
  raw.prepare(
    "INSERT INTO chat_lists (id, user_id, name, created_at, updated_at) VALUES (1, 1, 'seed-list', ?, ?)",
  ).run(iso, iso);
  const d1 = 'd1';
  const j1 = 'j1@s.whatsapp.net';
  raw.prepare(
    "INSERT INTO cached_messages (device_id, chat_jid, id, seq, cached_at, updated_at) VALUES (?, ?, 'm1', 1, ?, ?)",
  ).run(d1, j1, now, now);
  raw.prepare(
    "INSERT INTO cached_messages (device_id, chat_jid, id, seq, cached_at, updated_at) VALUES (?, ?, 'm2', 2, ?, ?)",
  ).run(d1, j1, now, now);
  raw.prepare(
    'INSERT INTO chat_sync_state (device_id, chat_jid, updated_at) VALUES (?, ?, ?)',
  ).run(d1, j1, now);
  raw.prepare(
    'INSERT INTO chat_assignments (device_id, chat_jid, updated_at) VALUES (?, ?, ?)',
  ).run(d1, j1, now);
  raw.prepare(
    'INSERT INTO chat_assignments (device_id, chat_jid, updated_at) VALUES (?, ?, ?)',
  ).run('d2', j1, now);
  raw.prepare(
    'INSERT INTO chat_device_states (device_id, chat_jid, updated_at) VALUES (?, ?, ?)',
  ).run(d1, j1, now);
  raw.prepare(
    'INSERT INTO user_chat_read_states (user_id, device_id, chat_jid, last_read_at, updated_at) VALUES (1, ?, ?, ?, ?)',
  ).run(d1, j1, iso, now);
  raw.prepare('INSERT INTO user_device_access (user_id, device_id) VALUES (1, ?)').run(d1);
  raw.prepare(
    "INSERT INTO message_reaction_changes (device_id, chat_jid, message_id, actor, emoji, sender_jid, is_from_me, timestamp_ms, received_at) VALUES (?, ?, 'm1', 'a@s.whatsapp.net', '👍', 'a@s.whatsapp.net', 0, ?, ?)",
  ).run(d1, j1, now, now);
  raw.prepare(
    "INSERT INTO contact_avatars (device_id, jid, status, updated_at) VALUES (?, ?, 'ok', ?)",
  ).run(d1, j1, now);
  raw.prepare(
    'INSERT INTO user_chat_preferences (user_id, device_id, chat_jid, updated_at) VALUES (1, ?, ?, ?)',
  ).run(d1, j1, now);
  raw.prepare(
    "INSERT INTO call_auto_reject_logs (device_id, call_id, caller_jid, reject_status, reply_status, created_at, created_at_ms) VALUES (?, 'call-1', ?, 'pending', 'pending', ?, ?)",
  ).run(d1, j1, iso, now);
  raw.prepare('INSERT INTO away_reply_log (device_id, jid, last_sent_at) VALUES (?, ?, ?)').run(d1, j1, now);
  raw.prepare(
    'INSERT INTO chat_list_items (list_id, device_id, chat_jid, added_at) VALUES (1, ?, ?, ?)',
  ).run(d1, j1, now);
  raw.prepare('INSERT INTO device_business_settings (device_id) VALUES (?)').run(d1);
  raw.prepare('INSERT INTO device_daily_reset_settings (device_id) VALUES (?)').run(d1);
  raw.prepare(
    "INSERT INTO conversation_notes (id, device_id, chat_jid, created_by_id, created_by_name, content, created_at, updated_at) VALUES (1, ?, ?, 1, 'Old Admin', 'old note', ?, ?)",
  ).run(d1, j1, iso, iso);
  raw.prepare(
    "INSERT INTO note_edit_history (note_id, device_id, chat_jid, edited_by_id, edited_by_name, previous_content, new_content, edited_at) VALUES (1, ?, ?, 1, 'Old Admin', 'a', 'b', ?)",
  ).run(d1, j1, iso);
  raw.prepare(
    "INSERT INTO chat_lifecycle_events (device_id, chat_jid, event_type, created_at, created_at_ms) VALUES (?, ?, 'claim', ?, ?)",
  ).run(d1, j1, iso, now);
  raw.prepare(
    "INSERT INTO business_hour_windows (device_id, start_time, end_time) VALUES (?, '08:00', '17:00')",
  ).run(d1);
  raw.prepare(
    'INSERT INTO pending_away_replies (device_id, jid, scheduled_at, created_at) VALUES (?, ?, ?, ?)',
  ).run(d1, j1, now, now);
  raw.prepare(
    "INSERT INTO chat_close_ratings (closed_event_id, device_id, chat_jid, status, expires_at) VALUES (7001, ?, ?, 'queued', ?)",
  ).run(d1, j1, now);
  raw.prepare(
    "INSERT INTO schedule_ownership (schedule_id, device_id, created_by_user_id, created_at) VALUES ('sched-1', ?, 1, ?)",
  ).run(d1, iso);
}

function buildOldDbFile(filePath: string, gowaUrl: string): void {
  const raw = new DatabaseSync(filePath);
  try {
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec(OLD_SCHEMA_SQL);
    seedOldDb(raw, gowaUrl);
  } finally {
    raw.close();
  }
}

function countAllRows(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of DEVICE_TABLES) {
    counts[table] = Number(
      (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {count: number}).count,
    );
  }
  return counts;
}

interface DumpedColumn {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
interface DumpedIndex {
  name: string;
  unique: number;
  origin: string;
  partial: number;
  columns: string[];
}

function dumpDbSchema(db: DatabaseSync): Record<string, {columns: DumpedColumn[]; indexes: DumpedIndex[]}> {
  const out: Record<string, {columns: DumpedColumn[]; indexes: DumpedIndex[]}> = {};
  for (const table of [...DEVICE_TABLES, 'gowa_connections']) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    const byCid = new Map(cols.map((c) => [c.cid, c.name]));
    const indexes = (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{
      seq: number;
      name: string;
      unique: number;
      origin: string;
      partial: number;
    }>).map((idx) => {
      const info = db.prepare(`PRAGMA index_info(${idx.name})`).all() as Array<{
        seqno: number;
        cid: number;
        name: string;
      }>;
      return {
        name: idx.name,
        unique: idx.unique,
        origin: idx.origin,
        partial: idx.partial,
        columns: info
          .sort((a, b) => a.seqno - b.seqno)
          .map((c) => byCid.get(c.cid) ?? c.name),
      };
    });
    out[table] = {
      columns: cols.map((c) => ({
        name: c.name,
        type: c.type,
        notnull: c.notnull,
        dflt_value: c.dflt_value,
        pk: c.pk,
      })),
      indexes,
    };
  }
  return out;
}

const execFileAsync = promisify(execFile);

async function runMigrationChild(
  dbFile: string,
  extraEnv: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const script = fileURLToPath(new URL('./helpers/run-migration.ts', import.meta.url));
  // Async (not execFileSync): the mock gateways live in THIS process,
  // and a sync wait would freeze the event loop so the mock could never
  // answer the child's probe (it would time out after 8s).
  const {stdout} = await execFileAsync(process.execPath, [script, dbFile], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      GOWA_LITE_DB_PATH: dbFile,
      GOWA_URL: '',
      GOWA_USERNAME: '',
      GOWA_PASSWORD: '',
      GOWA_WEBHOOK_SECRET: '',
      ...extraEnv,
    },
  });
  const line = stdout.split('\n').find((l) => l.startsWith('MIGRATION_RESULT '));
  assert.ok(line, `child printed no MIGRATION_RESULT line: ${stdout.slice(-500)}`);
  return JSON.parse(line.slice('MIGRATION_RESULT '.length)) as Record<string, unknown>;
}

function dumpFreshSchema(): Record<string, {columns: DumpedColumn[]; indexes: DumpedIndex[]}> {
  const freshPath = path.join(tmpDir, 'fresh-ref.db');
  const script = fileURLToPath(new URL('./helpers/dump-schema.ts', import.meta.url));
  const out = execFileSync(process.execPath, [script, freshPath], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {...process.env, GOWA_LITE_DB_PATH: freshPath},
  });
  const line = out.split('\n').find((l) => l.startsWith('SCHEMA_DUMP '));
  assert.ok(line, `dump script printed no SCHEMA_DUMP line: ${out.slice(-500)}`);
  return (JSON.parse(line.slice('SCHEMA_DUMP '.length)) as {
    tables: Record<string, {columns: DumpedColumn[]; indexes: DumpedIndex[]}>;
  }).tables;
}

describe('gateway-migration', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrateMod: typeof import('../server/db/migrate-multi-gateway.ts');
  let pair: MockGowaPair;
  let deadUrl: string;
  let countsBefore: Record<string, number> = {};
  let migratedConnectionId = '';

  before(async () => {
    pair = await startMockGowaPair();
    const {createServer} = await import('node:http');
    const probe = createServer();
    const deadPort = await new Promise<number>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () =>
        resolve((probe.address() as {port: number}).port),
      );
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    deadUrl = `http://127.0.0.1:${deadPort}`;

    buildOldDbFile(dbPath, pair.a.baseUrl);
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrateMod = await import('../server/db/migrate-multi-gateway.ts');
    countsBefore = countAllRows(dbMod.db);
  });

  after(async () => {
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('rolls back completely on an injected failure and keeps the legacy keys', async () => {
    // Injected fault: a leftover <table>_new table makes the rebuild's
    // CREATE fail mid-transaction (the migration deliberately does not
    // drop pre-existing _new tables).
    dbMod.db.exec('CREATE TABLE cached_messages_new (x TEXT)');
    await assert.rejects(
      () => migrateMod.migrateSingleGatewayToFirstConnection(),
      /already exists/,
    );
    assert.equal(dbMod.getSetting('gowa_url'), pair.a.baseUrl);
    assert.equal(dbMod.getSetting('gowa_username'), 'legacy-user');
    const storedPw = dbMod.getSetting('gowa_password') ?? '';
    assert.ok(storedPw.length > 0, 'gowa_password key must survive the rollback');
    const {decryptSettingSecret} = await import('../server/db/crypto.ts');
    assert.equal(decryptSettingSecret(storedPw).value, LEGACY_PASSWORD);
    assert.equal(dbMod.listGowaConnections().length, 0);
    assert.equal(dbMod.getSetting('multi_gateway_migrated_v1'), null);
    assert.deepEqual(countAllRows(dbMod.db), countsBefore);
    // The backup is taken before the transaction, so it exists even
    // though the migration failed. Task 0.5 (D2): migration backups
    // now go through the backup tool into `<dbDir>/backups` with the
    // migration label (`.bak.db` suffix) instead of beside the DB
    // file — the same directory the retention rotation covers.
    const backupsDir = path.join(tmpDir, 'backups');
    const backups = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.bak.db'));
    assert.equal(backups.length, 1);
    const bak = new DatabaseSync(path.join(backupsDir, backups[0]), {readOnly: true});
    try {
      assert.equal(
        Number((bak.prepare('SELECT COUNT(*) AS c FROM cached_messages').get() as {c: number}).c),
        countsBefore.cached_messages,
      );
    } finally {
      bak.close();
    }
    dbMod.db.exec('DROP TABLE cached_messages_new');
  });

  it('migrates the old DB: one connection, all rows tagged, counts identical', async () => {
    const result = await migrateMod.migrateSingleGatewayToFirstConnection();
    assert.equal(result.status, 'migrated');
    assert.ok(result.connectionId);
    assert.ok(result.backupPath);
    assert.ok(fs.existsSync(result.backupPath));
    assert.equal(result.probeOk, true);
    migratedConnectionId = result.connectionId;
    assert.deepEqual(result.rows, countsBefore);

    const connections = dbMod.listGowaConnections();
    assert.equal(connections.length, 1);
    assert.equal(connections[0].id, result.connectionId);
    assert.equal(connections[0].url, pair.a.baseUrl);
    assert.equal(connections[0].username, 'legacy-user');
    assert.equal(connections[0].name, '127.0.0.1');
    assert.equal(connections[0].status, 'unknown');
    assert.equal(connections[0].has_password, true);
    const creds = dbMod.getGowaConnectionWithCredentials(result.connectionId);
    assert.equal(creds?.password, LEGACY_PASSWORD);
    const stored = dbMod.db
      .prepare('SELECT password_enc AS v FROM gowa_connections WHERE id = ?')
      .get(result.connectionId) as {v: string};
    assert.ok(stored.v.startsWith('enc:v1:'), 'migrated password must be encrypted');

    assert.equal(dbMod.getSetting('gowa_url'), null);
    assert.equal(dbMod.getSetting('gowa_username'), null);
    assert.equal(dbMod.getSetting('gowa_password'), null);
    const marker = JSON.parse(dbMod.getSetting('multi_gateway_migrated_v1') ?? 'null') as {
      connection_id: string;
      migrated_at: string;
      rows: Record<string, number>;
    } | null;
    assert.ok(marker);
    assert.equal(marker.connection_id, result.connectionId);
    assert.deepEqual(marker.rows, countsBefore);

    assert.deepEqual(countAllRows(dbMod.db), countsBefore);
    const tagged = countConnectionRows(dbMod.db, result.connectionId);
    assert.deepEqual(tagged, countsBefore, 'every row must carry the new connection_id');

    const aliases = dbMod.getAccountAliases();
    assert.equal(aliases[`${result.connectionId}::d1`], 'Legacy Line');
    assert.equal(aliases[`${result.connectionId}::d2`], 'Second Line');
    assert.ok(!('d1' in aliases) && !('d2' in aliases), 'no bare alias keys may remain');

    // The .bak is a complete pre-migration copy (checkpointed first).
    const bak = new DatabaseSync(result.backupPath, {readOnly: true});
    try {
      assert.equal(
        Number((bak.prepare('SELECT COUNT(*) AS c FROM cached_messages').get() as {c: number}).c),
        countsBefore.cached_messages,
      );
      assert.equal(
        (bak.prepare("SELECT value AS v FROM settings WHERE key = 'gowa_url'").get() as {v: string}).v,
        pair.a.baseUrl,
      );
    } finally {
      bak.close();
    }
  });

  it('matches schema.ts exactly (columns by name + indexes)', () => {
    const fresh = dumpFreshSchema();
    const migrated = dumpDbSchema(dbMod.db);
    for (const table of [...DEVICE_TABLES, 'gowa_connections']) {
      const fCols = new Map(fresh[table].columns.map((c) => [c.name, c]));
      const mCols = new Map(migrated[table].columns.map((c) => [c.name, c]));
      assert.deepEqual(
        [...mCols.keys()].sort(),
        [...fCols.keys()].sort(),
        `${table}: column names must match schema.ts`,
      );
      for (const [name, fCol] of fCols) {
        assert.deepEqual(mCols.get(name), fCol, `${table}.${name} must match schema.ts`);
      }
      const fIdx = new Map(fresh[table].indexes.map((i) => [i.name, i]));
      const mIdx = new Map(migrated[table].indexes.map((i) => [i.name, i]));
      assert.deepEqual(
        [...mIdx.keys()].sort(),
        [...fIdx.keys()].sort(),
        `${table}: index names must match schema.ts`,
      );
      for (const [name, fIndex] of fIdx) {
        assert.deepEqual(mIdx.get(name), fIndex, `${table} index ${name} must match schema.ts`);
      }
    }
  });

  it('is idempotent: a second run changes nothing', async () => {
    const markerBefore = dbMod.getSetting('multi_gateway_migrated_v1');
    const second = await migrateMod.migrateSingleGatewayToFirstConnection();
    assert.equal(second.status, 'already-migrated');
    assert.equal(dbMod.listGowaConnections().length, 1);
    assert.equal(dbMod.listGowaConnections()[0].id, migratedConnectionId);
    assert.deepEqual(countAllRows(dbMod.db), countsBefore);
    assert.equal(dbMod.getSetting('multi_gateway_migrated_v1'), markerBefore);
  });

  it('skips silently on a fresh install (no config anywhere)', async () => {
    const freshPath = path.join(tmpDir, 'fresh.db');
    const result = await runMigrationChild(freshPath);
    assert.equal(result.status, 'skipped-no-config');
    assert.equal(result.connectionId, null);
    const db = new DatabaseSync(freshPath, {readOnly: true});
    try {
      assert.equal(
        Number((db.prepare('SELECT COUNT(*) AS c FROM gowa_connections').get() as {c: number}).c),
        0,
      );
      assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'multi_gateway_migrated_v1'").get(), undefined);
    } finally {
      db.close();
    }
  });

  it('migrates from environment values when the DB holds no config', async () => {
    const envPath = path.join(tmpDir, 'env.db');
    const result = await runMigrationChild(envPath, {
      GOWA_URL: pair.a.baseUrl,
      GOWA_USERNAME: 'env-user',
      GOWA_PASSWORD: 'env-pass',
    });
    assert.equal(result.status, 'migrated');
    assert.equal(result.probeOk, true);
    const db = new DatabaseSync(envPath, {readOnly: true});
    try {
      const row = db.prepare('SELECT url AS url, username AS u, name AS n FROM gowa_connections').get() as {
        url: string;
        u: string;
        n: string;
      };
      assert.equal(row.url, pair.a.baseUrl);
      assert.equal(row.u, 'env-user');
      assert.equal(row.n, '127.0.0.1');
    } finally {
      db.close();
    }
  });

  it('still migrates when the gateway is down, but marks the connection unreachable', async () => {
    const downPath = path.join(tmpDir, 'down.db');
    buildOldDbFile(downPath, deadUrl);
    const result = await runMigrationChild(downPath);
    assert.equal(result.status, 'migrated');
    assert.equal(result.probeOk, false);
    const db = new DatabaseSync(downPath, {readOnly: true});
    try {
      const row = db.prepare('SELECT status AS s FROM gowa_connections').get() as {s: string};
      assert.equal(row.s, 'unreachable');
    } finally {
      db.close();
    }
  });

  it('dedups swapped-day windows before creating the UNIQUE index (D11 re-review)', async () => {
    const dupPath = path.join(tmpDir, 'dup-windows.db');
    buildOldDbFile(dupPath, pair.a.baseUrl);
    // A legacy DB may hold [1,2] and [2,1] side by side (Zod only
    // rejected exact duplicates). The swapped pair does NOT collide
    // under the UNIQUE index — it keys on the raw days text, and
    // '[1,2]' differs from '[2,1]' — so the migration succeeds but
    // leaves two representations of one window; the dedup must still
    // canonicalise them to a single row. The d2 pair below is the
    // byte-identical case: it DOES collide, CREATE UNIQUE INDEX
    // throws, and the whole migration rolls back.
    const raw = new DatabaseSync(dupPath);
    try {
      raw
        .prepare(
          "INSERT INTO business_hour_windows (device_id, days, start_time, end_time) VALUES ('d1', '[1,2]', '08:00', '17:00'), ('d1', '[2,1]', '08:00', '17:00'), ('d2', '[3,4]', '09:00', '18:00'), ('d2', '[3,4]', '09:00', '18:00')",
        )
        .run();
    } finally {
      raw.close();
    }
    const result = await runMigrationChild(dupPath);
    assert.equal(result.status, 'migrated');
    const db = new DatabaseSync(dupPath, {readOnly: true});
    try {
      const idx = db
        .prepare(
          'SELECT "unique" AS u FROM pragma_index_list(\'business_hour_windows\') WHERE name = \'idx_business_hour_windows_unique\'',
        )
        .get() as {u: number} | undefined;
      assert.ok(idx, 'the UNIQUE index must exist after the migration');
      assert.equal(idx.u, 1, 'the index must be UNIQUE');
      const rows = db
        .prepare(
          "SELECT id AS id, days AS days FROM business_hour_windows WHERE device_id = 'd1' AND start_time = '08:00' AND end_time = '17:00' AND days != '[]' ORDER BY id ASC",
        )
        .all() as Array<{id: number; days: string}>;
      assert.equal(rows.length, 1, 'the swapped pair must collapse to one window');
      assert.equal(rows[0].days, '[1,2]', 'the survivor must be the canonical form');
      const d2Rows = db
        .prepare(
          "SELECT id AS id, days AS days FROM business_hour_windows WHERE device_id = 'd2' ORDER BY id ASC",
        )
        .all() as Array<{id: number; days: string}>;
      assert.equal(d2Rows.length, 1, 'the byte-identical pair must collapse to one window');
      assert.equal(d2Rows[0].days, '[3,4]');
    } finally {
      db.close();
    }
  });
});
