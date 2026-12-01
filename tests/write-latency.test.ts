import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 4.9 (R12) — synchronous = FULL.
 *
 * Measured 2026-12-01 with scripts/measure-write-latency.ts on a
 * production-sized copy (200,000 messages / 200 chats / 10,000
 * idempotency rows / 5,000 reactions, 89.6 MB), 20 warmups + 200
 * timed iterations per write, NORMAL first then FULL:
 *
 *   run 1: worst p95 rise +9.16 ms (syncAndMergeChatMessages 5 msgs:
 *          NORMAL p95 6.33 → FULL p95 15.49; every other write rose
 *          by <= 0.02 ms or got faster)
 *   run 2: worst p95 rise +0.07 ms (the run-1 spike did not repeat —
 *          a one-off checkpoint/fsync spike, not a FULL cost)
 *
 * Decision (ط) applies: FULL, because the worst p95 rise is under
 * 20 ms. Single-row writes stay sub-millisecond under FULL
 * (upsertCachedMessages p95 0.32–0.58 ms, claimIdempotencyKey 0.06–
 * 0.07 ms); the only multi-ms write is the sync merge, dominated by
 * its reads, not the fsync.
 *
 * This test locks the decision in (PRAGMA synchronous must read back
 * FULL = 2) and guards the latency: a representative write's p95 over
 * 50 iterations on a fresh temp DB must stay under 50 ms — generous
 * against the measured < 1 ms, tight enough to catch a pathological
 * regression (e.g. synchronous accidentally set to EXTRA, or a
 * missing WAL).
 */
process.env.GOWA_LITE_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-write-latency-')),
  'test.db',
);

let dbMod: typeof import('../server/db/connection.ts');
let schemaMod: typeof import('../server/db/schema.ts');
let messagesRepo: typeof import('../server/db/messages-repo.ts');
let benchConnectionId = '';

before(async () => {
  dbMod = await import('../server/db/connection.ts');
  schemaMod = await import('../server/db/schema.ts');
  messagesRepo = await import('../server/db/messages-repo.ts');
  const registryRepo = await import('../server/db/gateway-registry-repo.ts');
  schemaMod.bootstrapSchema();
  // cached_messages.connection_id references gowa_connections(id).
  benchConnectionId = registryRepo.createGowaConnection({name: 'bench-gw', url: 'http://127.0.0.1:9/bench'}).id;
});

after(() => {
  try {
    dbMod.closeDatabaseSafely();
  } catch {
    // Already closed.
  }
  fs.rmSync(path.dirname(process.env.GOWA_LITE_DB_PATH as string), {recursive: true, force: true});
});

function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}

describe('Task 4.9 (R12) — synchronous FULL', () => {
  it('bootstrapSchema sets synchronous = FULL (2)', () => {
    const row = dbMod.db.prepare('PRAGMA synchronous').get() as {synchronous: number};
    assert.equal(row.synchronous, 2, `expected synchronous FULL (2), got ${row.synchronous}`);
    const journal = dbMod.db.prepare('PRAGMA journal_mode').get() as {journal_mode: string};
    assert.equal(journal.journal_mode, 'wal', 'WAL must stay on with FULL');
  });

  it('a representative write stays fast under FULL (p95 < 50 ms)', () => {
    const samples: number[] = [];
    for (let i = 0; i < 50; i++) {
      const start = process.hrtime.bigint();
      messagesRepo.upsertCachedMessages('d1', 'bench-chat@g.us', [
        {
          id: `latency-msg-${i}`,
          chat_jid: 'bench-chat@g.us',
          sender_jid: 'bench@s.whatsapp.net',
          content: 'latency guard',
          timestamp: new Date(1767225600000 + i * 1000).toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ], {connectionId: benchConnectionId});
      samples.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    samples.sort((a, b) => a - b);
    const p95 = percentile(samples, 95);
    console.log(`[write-latency] upsertCachedMessages p95 under FULL: ${p95.toFixed(2)} ms (bound 50 ms)`);
    assert.ok(p95 < 50, `upsertCachedMessages p95 ${p95.toFixed(2)} ms exceeds the 50 ms guard under FULL`);
  });
});
