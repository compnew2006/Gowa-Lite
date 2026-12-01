/**
 * Task 4.9 (R12) — temporary measurement script: p95 of the ten most
 * frequent writes under `synchronous = NORMAL` vs `FULL`, on a
 * production-sized database copy.
 *
 * Run: `npx tsx scripts/measure-write-latency.ts`
 *
 * The script builds its own throwaway DB in the OS temp dir (never the
 * live DB), seeds it to production scale, and measures each write with
 * 20 warmups + 200 timed iterations per mode. It prints a Markdown
 * table plus the decision from the owner (decision ط): FULL iff the
 * worst p95 rise is < 20 ms, else keep NORMAL.
 *
 * Production scale (assumption, documented — no live DB size is
 * recorded anywhere in the repo): a library deployment holding ~1 year
 * of traffic: 200,000 cached messages across 200 chats, 10,000
 * idempotency rows, 5,000 reaction rows, 200 sync-state rows.
 * The absolute numbers depend on this machine's disk; the DECISION
 * depends on the NORMAL→FULL delta, which is what the script reports.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-write-latency-'));
process.env.GOWA_LITE_DB_PATH = path.join(tmpDir, 'bench.db');

const {bootstrapSchema} = await import('../server/db/schema.ts');
const {db, withImmediateTransaction} = await import('../server/db/connection.ts');
const messagesRepo = await import('../server/db/messages-repo.ts');
import type {CachedMessagePayload} from '../server/db/messages-repo.ts';
const registryRepo = await import('../server/db/gateway-registry-repo.ts');
const idempotencyRepo = await import('../server/db/idempotency-repo.ts');
const readRepo = await import('../server/db/messages-read-repo.ts');
const configRepo = await import('../server/db/config-repo.ts');

const SEED_MESSAGES = 200_000;
const SEED_CHATS = 200;
const SEED_IDEMPOTENCY = 10_000;
const SEED_REACTIONS = 5_000;
const WARMUP = 20;
const ITERATIONS = 200;

bootstrapSchema();
const CONN = registryRepo.createGowaConnection({name: 'bench-gw', url: 'http://127.0.0.1:9/bench'}).id;
// user_chat_read_states.user_id references users(id) — seed one user.
const authRepo = await import('../server/db/auth-repo.ts');
const BENCH_USER_ID = authRepo.createUser({
  username: 'bench',
  display_name: 'Bench',
  role: 'admin',
  passwordHashOverride: 'bench-only-not-a-real-hash',
  password: '',
}).id;

function seed(): void {
  withImmediateTransaction(() => {
    const insertMsg = db.prepare(
      `INSERT INTO cached_messages
         (connection_id, device_id, chat_jid, id, seq, sender_jid, content,
          timestamp, timestamp_ms, cached_at, updated_at)
       VALUES (?, 'd1', ?, ?, ?, 'sender@s.whatsapp.net', 'seed message',
          '2026-01-01T00:00:00.000Z', 1767225600000, 1767225600000, 1767225600000)`,
    );
    let seq = 0;
    for (let chat = 0; chat < SEED_CHATS; chat++) {
      const chatJid = `seed-chat-${chat}@g.us`;
      for (let i = 0; i < SEED_MESSAGES / SEED_CHATS; i++) {
        insertMsg.run(CONN, chatJid, `seed-msg-${chat}-${i}`, ++seq);
      }
      db.prepare(
        `INSERT INTO chat_sync_state
           (connection_id, device_id, chat_jid, last_message_time, last_message_ms,
            needs_catchup, catchup_prev_ms, has_messages, updated_at)
         VALUES (?, 'd1', ?, '2026-01-01T00:00:00.000Z', 1767225600000, 0, 0, 1, 1767225600000)`,
      ).run(CONN, chatJid);
      db.prepare(
        `INSERT INTO user_chat_read_states
           (connection_id, user_id, device_id, chat_jid, last_read_seq, last_read_at, manual_unread, updated_at)
         VALUES (?, ?, 'd1', ?, 0, '2026-01-01T00:00:00.000Z', 0, 1767225600000)`,
      ).run(CONN, BENCH_USER_ID, chatJid);
    }
    const insertIdem = db.prepare(
      `INSERT INTO sent_message_idempotency
         (idempotency_key, user_id, device_id, chat_jid, connection_id, kind,
          status, result_json, created_at, updated_at, expires_at)
       VALUES (?, ?, 'd1', 'seed-chat-0@g.us', ?, 'text', 'sent', NULL,
          1767225600000, 1767225600000, 1767312000000)`,
    );
    for (let i = 0; i < SEED_IDEMPOTENCY; i++) insertIdem.run(`seed-idem-${i}`, BENCH_USER_ID, CONN);
    const insertReaction = db.prepare(
      `INSERT INTO message_reaction_changes
         (connection_id, device_id, chat_jid, message_id, actor, emoji, sender_jid,
          sender_display_name, is_from_me, timestamp_ms, received_at)
       VALUES (?, 'd1', 'seed-chat-0@g.us', ?, 'seed-actor', '👍', 'a@s.whatsapp.net', NULL, 0, 1767225600000, 1767225600000)`,
    );
    for (let i = 0; i < SEED_REACTIONS; i++) insertReaction.run(CONN, `seed-react-msg-${i}`);
  });
  db.exec('ANALYZE;');
}

seed();
const dbBytes = fs.statSync(process.env.GOWA_LITE_DB_PATH as string).size;
console.log(`seeded DB: ${SEED_MESSAGES} messages / ${SEED_CHATS} chats / ${SEED_IDEMPOTENCY} idempotency rows / ${SEED_REACTIONS} reactions — ${(dbBytes / 1024 / 1024).toFixed(1)} MB`);

type BenchFn = (i: number) => void;

function benchMessage(i: number): CachedMessagePayload {
  return {
    id: `bench-msg-${i}`,
    chat_jid: 'bench-chat@g.us',
    sender_jid: 'bench@s.whatsapp.net',
    content: 'benchmark message',
    timestamp: new Date(1767225600000 + i * 1000).toISOString(),
    is_from_me: false,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
  };
}

// Pre-claim keys for the completeIdempotencyKey bench (one per iteration).
const completeKeys: string[] = [];
for (let i = 0; i < WARMUP + ITERATIONS; i++) {
  const key = `bench-complete-${i}`;
  idempotencyRepo.claimIdempotencyKey(key, {
    userId: BENCH_USER_ID,
    deviceId: 'd1',
    chatJid: 'bench-chat@g.us',
    connectionId: CONN,
    kind: 'text',
  });
  completeKeys.push(key);
}
// Pre-seed messages for the revoke bench (one per iteration).
const revokeIds: string[] = [];
for (let i = 0; i < WARMUP + ITERATIONS; i++) {
  const id = `bench-revoke-${i}`;
  messagesRepo.upsertCachedMessages('d1', 'bench-chat@g.us', [benchMessage(i)].map((m) => ({...m, id})), {connectionId: CONN});
  revokeIds.push(id);
}

const benches: Array<{name: string; fn: BenchFn}> = [
  {
    name: 'upsertCachedMessages (1 msg)',
    fn: (i) => messagesRepo.upsertCachedMessages('d1', 'bench-chat@g.us', [benchMessage(i)], {connectionId: CONN}),
  },
  {
    name: 'syncAndMergeChatMessages (5 msgs)',
    fn: (i) =>
      messagesRepo.syncAndMergeChatMessages('d1', 'bench-chat@g.us', [0, 1, 2, 3, 4].map((k) => benchMessage(i * 10 + k)), {
        offset: 0,
        limit: 40,
        connectionId: CONN,
      }),
  },
  {
    name: 'storeMessageReaction',
    fn: (i) =>
      messagesRepo.storeMessageReaction('d1', 'bench-chat@g.us', `bench-react-${i}`, {
        emoji: '❤️',
        sender_jid: 'r@s.whatsapp.net',
        is_from_me: false,
        timestamp: new Date(1767225600000 + i * 1000).toISOString(),
      }, CONN),
  },
  {
    name: 'markCachedMessageRevoked',
    fn: (i) =>
      messagesRepo.markCachedMessageRevoked('d1', revokeIds[i] as string, {
        chatJid: 'bench-chat@g.us',
        revokedBy: 'revoker@s.whatsapp.net',
        connectionId: CONN,
      }),
  },
  {
    name: 'claimIdempotencyKey',
    fn: (i) =>
      idempotencyRepo.claimIdempotencyKey(`bench-claim-${i}`, {
        userId: BENCH_USER_ID,
        deviceId: 'd1',
        chatJid: 'bench-chat@g.us',
        connectionId: CONN,
        kind: 'text',
      }),
  },
  {
    name: 'completeIdempotencyKey',
    fn: (i) => idempotencyRepo.completeIdempotencyKey(completeKeys[i] as string, 'sent', {message_id: `m-${i}`, status: 'sent'}),
  },
  {
    name: 'markChatReadForUser',
    fn: () => readRepo.markChatReadForUser(BENCH_USER_ID, 'd1', 'bench-chat@g.us', CONN),
  },
  {
    name: 'syncChatWatermarks (1 chat)',
    fn: (i) =>
      readRepo.syncChatWatermarks(
        [
          {
            device_id: 'd1',
            chat_jid: 'bench-chat@g.us',
            last_message_time: new Date(1767225600000 + i * 1000).toISOString(),
          },
        ],
        {connectionId: CONN},
      ),
  },
  {
    name: 'setChatMessagePresence',
    fn: (i) =>
      readRepo.setChatMessagePresence('d1', 'bench-chat@g.us', true, new Date(1767225600000 + i * 1000).toISOString(), CONN),
  },
  {
    name: 'setSetting',
    fn: (i) => configRepo.setSetting('bench-key', `value-${i}`),
  },
];

function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}

function measure(mode: 'NORMAL' | 'FULL'): Record<string, {p50: number; p95: number; max: number}> {
  db.exec(`PRAGMA synchronous = ${mode};`);
  const out: Record<string, {p50: number; p95: number; max: number}> = {};
  for (const bench of benches) {
    for (let i = 0; i < WARMUP; i++) bench.fn(i);
    const samples: number[] = [];
    for (let i = WARMUP; i < WARMUP + ITERATIONS; i++) {
      const start = process.hrtime.bigint();
      bench.fn(i);
      samples.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    samples.sort((a, b) => a - b);
    out[bench.name] = {
      p50: percentile(samples, 50),
      p95: percentile(samples, 95),
      max: samples[samples.length - 1] as number,
    };
  }
  return out;
}

const normal = measure('NORMAL');
const full = measure('FULL');

console.log('\n| write | NORMAL p50 | NORMAL p95 | FULL p50 | FULL p95 | p95 rise |');
console.log('|---|---:|---:|---:|---:|---:|');
let worstRise = 0;
let worstName = '';
for (const bench of benches) {
  const n = normal[bench.name] as {p50: number; p95: number; max: number};
  const f = full[bench.name] as {p50: number; p95: number; max: number};
  const rise = f.p95 - n.p95;
  if (rise > worstRise) {
    worstRise = rise;
    worstName = bench.name;
  }
  console.log(
    `| ${bench.name} | ${n.p50.toFixed(2)} | ${n.p95.toFixed(2)} | ${f.p50.toFixed(2)} | ${f.p95.toFixed(2)} | ${rise >= 0 ? '+' : ''}${rise.toFixed(2)} |`,
  );
}
console.log(`\nworst p95 rise: +${worstRise.toFixed(2)} ms (${worstName})`);
console.log(
  worstRise < 20
    ? 'DECISION (ط): FULL — worst p95 rise is under 20 ms.'
    : 'DECISION (ط): keep NORMAL — worst p95 rise is 20 ms or more.',
);

fs.rmSync(tmpDir, {recursive: true, force: true});
