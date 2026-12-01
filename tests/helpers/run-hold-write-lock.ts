// Helper script: hold a write lock on the DB at argv[2] while inserting
// one cached message, so a parent test can prove a concurrent writer
// blocks on BEGIN IMMEDIATE and then computes a fresh MAX(seq).
//
// Usage: node tests/helpers/run-hold-write-lock.ts <dbPath> <deviceId> <chatJid> <messageId> <connectionId>
// Prints LOCK_HELD once the message is inserted and the lock is held,
// holds the lock ~2s, commits, then prints LOCK_RELEASED {"seq": N}.
// The parent test inspects the printed lines. The child process exists
// so the lock is held by a genuinely separate connection (and process).
import {setTimeout} from 'node:timers/promises';

const [dbPath, deviceId, chatJid, messageId, connectionId] = process.argv.slice(2);
if (!dbPath || !deviceId || !chatJid || !messageId || !connectionId) {
  console.error('usage: run-hold-write-lock.ts <dbPath> <deviceId> <chatJid> <messageId> <connectionId>');
  process.exit(2);
}
process.env.GOWA_LITE_DB_PATH = dbPath;

const dbMod = await import('../../server/db.ts');
const {db} = await import('../../server/db/connection.ts');
try {
  // A manual BEGIN IMMEDIATE (not withImmediateTransaction — the
  // callback form is synchronous and cannot await the sleep).
  db.exec('BEGIN IMMEDIATE');
  try {
    // Nested use becomes a SAVEPOINT, so the insert stays in this
    // outer transaction and the lock is held until COMMIT.
    dbMod.upsertCachedMessages(
      deviceId,
      chatJid,
      [
        {
          id: messageId,
          chat_jid: chatJid,
          sender_jid: chatJid,
          content: 'held by child',
          timestamp: new Date().toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ],
      {connectionId},
    );
    console.log('LOCK_HELD');
    await setTimeout(2000);
    // CachedMessagePayload carries no seq — read the column directly.
    const seqRow = dbMod.db
      .prepare('SELECT seq FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND id = ?')
      .get(connectionId, deviceId, chatJid, messageId) as {seq: number} | undefined;
    const seq = seqRow?.seq;
    db.exec('COMMIT');
    console.log(`LOCK_RELEASED ${JSON.stringify({seq})}`);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
} finally {
  dbMod.closeDatabaseSafely();
}
