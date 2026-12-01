import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 4.10 (R13) — a failed rating prompt must be retried on a
 * backoff (decision ل: 1m, 5m, 15m, 1h, then hourly until 24h total),
 * then marked "needs intervention" in the log — never silently
 * deleted, never stuck in 'failed' after the first failure, and never
 * retried only on a restart: the periodic resume tick retries it.
 *
 * The retry is periodic and restart-independent: the 60 s resume
 * tick retries due rows on its own. (Do not describe this anywhere
 * as restart-driven — the periodic tick is the mechanism.)
 */
process.env.GOWA_LITE_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-rating-retry-')),
  'test.db',
);

const deviceId = 'rating-line';
const deviceJid = '201000000011@s.whatsapp.net';
const chatJid = '201000000101@s.whatsapp.net';

let gateway: Server;
let gatewayPort = 0;
let rejectSends = false;
const attempts: Array<{phone: string; message: string}> = [];

let dbMod: typeof import('../server/db/connection.ts');
let schemaMod: typeof import('../server/db/schema.ts');
let ratingRepo: typeof import('../server/db/close-rating-repo.ts');
let lifecycleRepo: typeof import('../server/db/lifecycle-repo.ts');
let ratingService: typeof import('../server/services/chat-close-rating.ts');
let connId = '';

function readRatingRow(closedEventId: number) {
  return dbMod.db
    .prepare('SELECT status, retry_count, next_retry_at FROM chat_close_ratings WHERE closed_event_id = ?')
    .get(closedEventId) as {status: string; retry_count: number; next_retry_at: number} | undefined;
}

before(async () => {
  gateway = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/devices') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({code: 'SUCCESS', results: [{id: deviceId, jid: deviceJid, state: 'logged_in'}]}));
      return;
    }
    if (url.pathname === '/send/message' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as {phone: string; message: string};
      attempts.push({phone: body.phone, message: body.message});
      res.writeHead(rejectSends ? 503 : 200, {'Content-Type': 'application/json'});
      res.end(
        JSON.stringify(
          rejectSends
            ? {code: 'UNAVAILABLE', message: 'offline'}
            : {code: 'SUCCESS', results: {message_id: `prompt-${attempts.length}`}},
        ),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', () => resolve()));
  gatewayPort = (gateway.address() as AddressInfo).port;

  dbMod = await import('../server/db/connection.ts');
  schemaMod = await import('../server/db/schema.ts');
  ratingRepo = await import('../server/db/close-rating-repo.ts');
  lifecycleRepo = await import('../server/db/lifecycle-repo.ts');
  ratingService = await import('../server/services/chat-close-rating.ts');
  const registryRepo = await import('../server/db/gateway-registry-repo.ts');
  const configRepo = await import('../server/db/config-repo.ts');
  schemaMod.bootstrapSchema();
  connId = registryRepo.createGowaConnection({name: 'bench-gw', url: `http://127.0.0.1:${gatewayPort}`}).id;
  // Rating enabled for this (connection, device) pair.
  configRepo.setSetting(`close_rating_enabled:${connId}::${deviceId}`, 'true');
  // A closed assignment — claimQueuedRating requires one.
  lifecycleRepo.upsertChatAssignmentRow({
    deviceId,
    chatJid,
    connectionId: connId,
    status: 'closed',
    assignedUserId: null,
    assignedAt: null,
    claimedAt: null,
    closedById: null,
    closedAt: new Date().toISOString(),
    closeReason: '',
    cachedTitle: '',
    lastActivityMs: Date.now(),
    updatedAt: Date.now(),
  });
});

after(async () => {
  await new Promise<void>((resolve) => gateway.close(() => resolve()));
  try {
    dbMod.closeDatabaseSafely();
  } catch {
    // Already closed.
  }
  fs.rmSync(path.dirname(process.env.GOWA_LITE_DB_PATH as string), {recursive: true, force: true});
});

describe('Task 4.10 (R13) — rating retry backoff', () => {
  it('the backoff schedule is 1m, 5m, 15m, 1h, then hourly, exhausted at 24h', () => {
    assert.equal(ratingRepo.ratingRetryDelayMs(0), 60_000);
    assert.equal(ratingRepo.ratingRetryDelayMs(1), 5 * 60_000);
    assert.equal(ratingRepo.ratingRetryDelayMs(2), 15 * 60_000);
    assert.equal(ratingRepo.ratingRetryDelayMs(3), 60 * 60_000);
    assert.equal(ratingRepo.ratingRetryDelayMs(4), 60 * 60_000);
    assert.equal(ratingRepo.ratingRetryDelayMs(40), 60 * 60_000);
    // 1m+5m+15m+1h, then hourly: 26 retries stay under 24h, the 27th crosses it.
    assert.equal(ratingRepo.ratingRetryExhausted(0), false);
    assert.equal(ratingRepo.ratingRetryExhausted(26), false);
    assert.equal(ratingRepo.ratingRetryExhausted(27), true);
  });

  it('gateway down at boot then back: the queued rating is sent without a restart', async () => {
    ratingService.queueChatCloseRating(deviceId, chatJid, 1, Date.now(), undefined, connId);
    assert.equal(readRatingRow(1)?.status, 'queued');

    // Gateway down: the attempt fails, but the row is REQUEUED with a
    // backoff — it must NOT land in terminal 'failed'.
    rejectSends = true;
    await ratingService.resumeQueuedChatCloseRatings();
    assert.equal(attempts.length, 1);
    const afterFail = readRatingRow(1);
    assert.equal(afterFail?.status, 'queued');
    assert.equal(afterFail?.retry_count, 1);
    assert.ok((afterFail?.next_retry_at ?? 0) > Date.now(), 'next_retry_at must be in the future');
    assert.ok((afterFail?.next_retry_at ?? 0) <= Date.now() + 61_000, 'first backoff is 1 minute');

    // Not due yet: the resume tick must NOT retry it.
    assert.deepEqual(ratingRepo.listQueuedRatingEvents(Date.now()), []);
    await ratingService.resumeQueuedChatCloseRatings();
    assert.equal(attempts.length, 1);

    // Due (time simulated by moving next_retry_at into the past) and
    // the gateway is back: the SAME resume tick sends it — no restart.
    dbMod.db.prepare('UPDATE chat_close_ratings SET next_retry_at = ? WHERE closed_event_id = ?').run(Date.now() - 1_000, 1);
    assert.equal(ratingRepo.listQueuedRatingEvents(Date.now()).length, 1);
    rejectSends = false;
    await ratingService.resumeQueuedChatCloseRatings();
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1]?.phone, chatJid);
    assert.equal(readRatingRow(1)?.status, 'pending');
  });

  it('after 24h of retries the row is terminal failed and the log says it needs intervention', async () => {
    ratingService.queueChatCloseRating(deviceId, chatJid, 2, Date.now(), undefined, connId);
    // Simulate 26 failed retries already spent, then one more failure.
    dbMod.db
      .prepare("UPDATE chat_close_ratings SET status = 'sending', retry_count = 26 WHERE closed_event_id = ?")
      .run(2);
    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const outcome = ratingRepo.failRatingPrompt(2);
      assert.equal(outcome, 'failed');
    } finally {
      console.error = origError;
    }
    assert.equal(readRatingRow(2)?.status, 'failed');
    assert.ok(
      logged.some((args) => args.join(' ').includes('needs intervention')),
      'the terminal failure must be logged as needing intervention',
    );
    // And it is never listed for retry again.
    assert.deepEqual(ratingRepo.listQueuedRatingEvents(Date.now() + 48 * 60 * 60_000), []);
  });
});
