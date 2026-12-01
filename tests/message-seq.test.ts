import assert from 'node:assert/strict';
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

/**
 * Task 3.9 (D12) — deferred BEGIN + fragile `seq` design.
 *
 * `nextMessageSeq()` used to compute SELECT MAX(seq) BEFORE the
 * transaction began, so two writers could compute the same MAX and
 * insert the same seq. Now the MAX is computed inside the immediate
 * transaction (the write lock is already held), and a global
 * UNIQUE(seq) index — added by a migration that verifies first and
 * skips itself loudly when duplicates exist — is the last line of
 * defense.
 *
 * Honest scope note: duplicating `seq` is impossible in the current
 * single-process deployment because every writer is synchronous — a
 * second writer cannot interleave between the MAX and the INSERT.
 * The constraint (and the MAX-inside-the-transaction) only matters
 * with a second process or an async rewrite, which is exactly what
 * the two-process test below exercises.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-message-seq-'));
const dbPath = path.join(tmpDir, 'seq.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE = 'd1';
const CHAT = '201000000001@s.whatsapp.net';

function waitForLine(child: ChildProcessWithoutNullStreams, needle: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString();
      const idx = buffer.indexOf('\n');
      if (idx === -1) return;
      const line = buffer.slice(0, idx).trim();
      if (line.includes(needle)) {
        cleanup();
        resolve(line);
      } else {
        buffer = buffer.slice(idx + 1);
      }
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const onExit = (code: number | null): void => {
      cleanup();
      reject(new Error(`child exited (${code}) before printing ${needle}; output so far: ${buffer}`));
    };
    const cleanup = (): void => {
      child.stdout.off('data', onData);
      child.off('error', onError);
      child.off('exit', onExit);
    };
    child.stdout.on('data', onData);
    child.on('error', onError);
    child.on('exit', onExit);
  });
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<{code: number | null; output: string}> {
  return new Promise((resolve) => {
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('close', (code) => resolve({code, output}));
  });
}

describe('message seq (D12)', () => {
  let dbMod: typeof import('../server/db.ts');
  let connId: string;

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    connId = dbMod.createGowaConnection({name: 'Seq GW', url: 'http://127.0.0.1:3000'}).id;
  });

  after(async () => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function insertMessage(id: string, chatJid = CHAT): void {
    dbMod.upsertCachedMessages(
      DEVICE,
      chatJid,
      [
        {
          id,
          chat_jid: chatJid,
          sender_jid: chatJid,
          content: `message ${id}`,
          timestamp: new Date().toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ],
      {connectionId: connId},
    );
  }

  function seqOf(id: string): number | undefined {
    // CachedMessagePayload carries no seq — read the column directly.
    const row = dbMod.db
      .prepare('SELECT seq FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND id = ?')
      .get(connId, DEVICE, CHAT, id) as {seq: number} | undefined;
    return row?.seq;
  }

  it('a concurrent writer in a second process gets a fresh seq — no SQLITE_BUSY, no duplicate', async () => {
    const helper = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      'helpers',
      'run-hold-write-lock.ts',
    );
    const child = spawn(process.execPath, [helper, dbPath, DEVICE, CHAT, 'child-1', connId], {
      env: {...process.env},
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    });
    try {
      // Wait until the child holds the write lock (its message is
      // inserted but uncommitted — invisible to our MAX).
      await waitForLine(child, 'LOCK_HELD');
      // This blocks on BEGIN IMMEDIATE until the child commits (~2s,
      // inside the 5s busy_timeout) — then computes MAX inside the
      // transaction, so it must see the child's seq.
      insertMessage('parent-1');
      const {code, output} = await waitForExit(child);
      assert.equal(code, 0, `child must exit cleanly: ${output}`);
      const released = output.match(/LOCK_RELEASED (\{.*\})/);
      assert.ok(released, `child must print LOCK_RELEASED: ${output}`);
      const childSeq = (JSON.parse(released[1]) as {seq: number}).seq;
      const parentSeq = seqOf('parent-1');
      assert.ok(parentSeq !== undefined, 'the parent message must be cached');
      assert.notEqual(parentSeq, childSeq, 'the two writers must not share a seq');
      assert.ok(parentSeq! > childSeq, `parent seq (${parentSeq}) must be after child seq (${childSeq})`);
    } finally {
      child.kill();
    }
  });

  it('seq never repeats across many in-process upserts, and the DB refuses a duplicate', () => {
    for (let i = 0; i < 50; i += 1) insertMessage(`bulk-${i}`);
    // Only this test's rows: the two-process test before it deliberately
    // leaves a duplicate pair behind (its stale MAX).
    const seqs = dbMod.db
      .prepare("SELECT seq FROM cached_messages WHERE id LIKE 'bulk-%'")
      .all() as {seq: number}[];
    const values = seqs.map((r) => r.seq);
    assert.equal(new Set(values).size, values.length, 'every cached message must have a distinct seq');
    assert.ok(values.every((s) => s > 0), 'seq values must be positive');
    const indexes = dbMod.db
      .prepare("SELECT name, \"unique\" FROM pragma_index_list('cached_messages')")
      .all() as {name: string; unique: number}[];
    assert.ok(
      indexes.some((i) => i.name === 'idx_cached_messages_seq' && i.unique === 1),
      `expected a unique idx_cached_messages_seq, got ${JSON.stringify(indexes)}`,
    );
    // The index itself refuses a duplicate seq, even by direct SQL.
    assert.throws(
      () =>
        dbMod.db
          .prepare(
            `INSERT INTO cached_messages
               (connection_id, device_id, chat_jid, id, seq, sender_jid, content, timestamp, timestamp_ms,
                is_from_me, media_type, cached_at, updated_at)
             VALUES (?, ?, ?, 'direct-dup', ?, '', '', '', 0, 0, '', 0, 0)`,
          )
          .run(connId, DEVICE, CHAT, values[0]),
      /UNIQUE constraint failed/,
    );
  });

  it('the migration verifies first: with duplicate seqs it skips the index loudly and keeps the rows', () => {
    // Simulate a pre-3.9 DB: drop the unique index, plant a duplicate.
    dbMod.db.exec('DROP INDEX IF EXISTS idx_cached_messages_seq');
    const existing = dbMod.db.prepare('SELECT seq FROM cached_messages LIMIT 1').get() as {seq: number};
    dbMod.db
      .prepare(
        `INSERT INTO cached_messages
           (connection_id, device_id, chat_jid, id, seq, sender_jid, content, timestamp, timestamp_ms,
            is_from_me, media_type, cached_at, updated_at)
         VALUES (?, ?, ?, 'planted-dup', ?, '', '', '', 0, 0, '', 0, 0)`,
      )
      .run(connId, DEVICE, CHAT, existing.seq);
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    try {
      // Must NOT throw: a dirty DB still boots, just without the index.
      dbMod.bootstrapSchema();
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(
      warnings.some((w) => w.includes('duplicate seq')),
      `expected a loud duplicate-seq warning, got ${JSON.stringify(warnings)}`,
    );
    const indexes = dbMod.db
      .prepare("SELECT name, \"unique\" FROM pragma_index_list('cached_messages')")
      .all() as {name: string; unique: number}[];
    const seqIdx = indexes.find((i) => i.name === 'idx_cached_messages_seq');
    assert.ok(seqIdx, 'the plain index from the DDL block still exists');
    assert.equal(seqIdx.unique, 0, 'the upgrade to UNIQUE must be skipped while duplicates exist');
    const dupRows = dbMod.db
      .prepare('SELECT COUNT(*) AS n FROM cached_messages WHERE seq = ?')
      .get(existing.seq) as {n: number};
    assert.equal(Number(dupRows.n), 2, 'the duplicate rows must be kept, not deleted');
  });
});
