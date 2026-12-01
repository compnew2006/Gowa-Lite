// Helper script: build a FRESH DB with server/db.ts (schema.ts) at
// argv[2] and print its schema as JSON, for the migration test to
// compare a migrated DB against.
//
// Output: {tables: {<name>: {columns: [{name,type,notnull,dflt_value,pk}],
//                              indexes: [{name,unique,partial,columns}]}}}
// Column order is NOT significant (SQLite appends ALTERed columns);
// the test compares columns keyed by name. Index column order IS
// significant and is preserved.
//
// NOTE: no static server imports here — GOWA_LITE_DB_PATH is set first
// and server modules are imported dynamically afterwards, or the
// connection would open the default ./gowa-lite.db.
const dbPath = process.argv[2];
if (!dbPath) {
  console.error('usage: dump-schema.ts <dbPath>');
  process.exit(2);
}
process.env.GOWA_LITE_DB_PATH = dbPath;

// Mirror of DEVICE_TABLES (server/db/gateway-registry-repo.ts).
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

const {db, closeDatabaseSafely} = await import('../../server/db/connection.ts');
const {bootstrapSchema} = await import('../../server/db/schema.ts');
// Task 3.4 (D9): the schema no longer builds at import — bootstrap it.
bootstrapSchema();

const tableNames = [...DEVICE_TABLES, 'gowa_connections'];
const tables: Record<string, unknown> = {};
for (const table of tableNames) {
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
  tables[table] = {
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
console.log(`SCHEMA_DUMP ${JSON.stringify({tables})}`);
closeDatabaseSafely();
