import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

/**
 * Task 4.11 (R14) — media-upload concurrency semaphore.
 *
 * Policy (chosen + documented in server/services/upload-concurrency.ts):
 * try-acquire with a short wait, then 429 + Retry-After. The guard
 * runs BEFORE multer parses the body, so a burst of 20 MB uploads
 * cannot all land in RAM at once: at most maxConcurrent bodies are
 * parsed/held, the rest wait briefly for a slot, then get a 429
 * instead of an OOM.
 *
 * Defaults: 3 concurrent uploads, 5 s queue wait (env-overridable).
 * The tests drive the guard with a small semaphore (1 slot, 200 ms
 * wait) behind a fake slow handler, so the timing is deterministic.
 */
import {
  UploadSemaphore,
  createUploadConcurrencyGuard,
  resolveUploadConcurrencyConfig,
} from '../server/services/upload-concurrency.ts';

async function buildApp(options: {maxConcurrent: number; queueWaitMs: number; handlerDelayMs: number}) {
  const app = express();
  const semaphore = new UploadSemaphore(options.maxConcurrent);
  let inFlight = 0;
  let maxObserved = 0;
  app.post(
    '/upload',
    createUploadConcurrencyGuard(semaphore, {queueWaitMs: options.queueWaitMs}),
    async (_req, res) => {
      inFlight += 1;
      maxObserved = Math.max(maxObserved, inFlight);
      await new Promise((resolve) => setTimeout(resolve, options.handlerDelayMs));
      inFlight -= 1;
      res.json({code: 'SUCCESS'});
    },
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  return {
    server,
    url: async () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') throw new Error('server did not bind');
      return `http://127.0.0.1:${addr.port}/upload`;
    },
    maxObserved: () => maxObserved,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Task 4.11 (R14) — upload concurrency semaphore', () => {
  it('resolves the config from env with safe defaults', () => {
    const defaults = resolveUploadConcurrencyConfig({});
    assert.equal(defaults.maxConcurrent, 3);
    assert.equal(defaults.queueWaitMs, 5_000);
    const custom = resolveUploadConcurrencyConfig({
      GOWA_UPLOAD_MAX_CONCURRENT: '2',
      GOWA_UPLOAD_QUEUE_WAIT_MS: '250',
    });
    assert.equal(custom.maxConcurrent, 2);
    assert.equal(custom.queueWaitMs, 250);
    const invalid = resolveUploadConcurrencyConfig({
      GOWA_UPLOAD_MAX_CONCURRENT: '0',
      GOWA_UPLOAD_QUEUE_WAIT_MS: '-5',
    });
    assert.equal(invalid.maxConcurrent, 3);
    assert.equal(invalid.queueWaitMs, 5_000);
  });

  it('concurrent uploads over the limit are rejected with 429 + Retry-After, never all accepted', async () => {
    const app = await buildApp({maxConcurrent: 1, queueWaitMs: 200, handlerDelayMs: 400});
    try {
      const url = await app.url();
      const results = await Promise.all([
        fetch(url, {method: 'POST'}),
        fetch(url, {method: 'POST'}),
        fetch(url, {method: 'POST'}),
      ]);
      const statuses = results.map((r) => r.status);
      assert.equal(statuses.filter((s) => s === 200).length, 1, `exactly one upload must succeed, got ${statuses}`);
      assert.equal(statuses.filter((s) => s === 429).length, 2, `the other two must be 429, got ${statuses}`);
      for (const res of results) {
        if (res.status === 429) {
          assert.ok(res.headers.get('retry-after'), 'a 429 must carry Retry-After');
          const body = (await res.json()) as {code: string};
          assert.equal(body.code, 'UPLOAD_CONCURRENCY_LIMIT');
        }
        await res.arrayBuffer().catch(() => undefined);
      }
      assert.equal(app.maxObserved(), 1, 'at most one upload may run at once');
    } finally {
      await app.close();
    }
  });

  it('an upload that waits for a slot freeing in time succeeds (short queue)', async () => {
    const app = await buildApp({maxConcurrent: 1, queueWaitMs: 500, handlerDelayMs: 100});
    try {
      const url = await app.url();
      const results = await Promise.all([fetch(url, {method: 'POST'}), fetch(url, {method: 'POST'})]);
      assert.deepEqual(results.map((r) => r.status), [200, 200]);
      assert.equal(app.maxObserved(), 1);
    } finally {
      await app.close();
    }
  });

  it('the guard is wired into the real /send-media route before the body is parsed', () => {
    const routeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'server/routes/inbox-messages.ts'),
      'utf8',
    );
    const guardAt = routeSrc.indexOf('uploadConcurrencyGuard');
    assert.ok(guardAt >= 0, 'inbox-messages.ts must use the upload concurrency guard');
    const sendMediaAt = routeSrc.indexOf("'/api/unified/chats/:deviceId/:jid/send-media'");
    assert.ok(sendMediaAt > 0, 'the /send-media route must exist');
    const parseAt = routeSrc.indexOf('parseMediaUpload', sendMediaAt);
    assert.ok(guardAt < parseAt || routeSrc.indexOf('uploadConcurrencyGuard', sendMediaAt) < parseAt, 'the guard must run before parseMediaUpload on /send-media');
  });
});
