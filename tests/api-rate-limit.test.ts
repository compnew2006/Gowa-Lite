import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {describe, it} from 'node:test';
import express from 'express';

type RateLimitModule = typeof import('../server/middleware/rate-limit.ts');

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

async function buildApp(limiter: express.RequestHandler): Promise<{base: string; close: () => Promise<void>}> {
  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => res.json({status: 'ok'}));
  app.use('/api', limiter);
  app.post('/api/unified/chats/:deviceId/:jid/send', (_req, res) => res.json({ok: true}));
  app.post('/api/unified/chats/:deviceId/:jid/send-media', (_req, res) => res.json({ok: true}));
  app.post('/api/devices/:deviceId/schedules', (_req, res) => res.json({ok: true}));
  app.post('/api/settings', (_req, res) => res.json({ok: true}));
  app.get('/api/unified/chats', (_req, res) => res.json({ok: true}));
  app.post('/api/webhooks/gowa/conn-1', (_req, res) => res.json({ok: true}));
  const server = app.listen(0, '127.0.0.1');
  const port = await listen(server);
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function call(base: string, path: string, method = 'GET', token = 'user-a-token'): Promise<Response> {
  return fetch(base + path, {
    method,
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
  });
}

describe('Task 4.4 (R8) — general API rate limiting (decision ح)', () => {
  it('send bursts past the send tier get 429 with Retry-After, reads do not', async () => {
    const mod: RateLimitModule = await import('../server/middleware/rate-limit.ts');
    const {base, close} = await buildApp(
      mod.createApiRateLimiter({sendPerMin: 3, mutationPerMin: 10, globalPerMin: 100}),
    );
    try {
      for (let i = 0; i < 3; i += 1) {
        const res = await call(base, '/api/unified/chats/d1/jid/send', 'POST');
        assert.equal(res.status, 200, `send ${i + 1} must pass`);
      }
      const throttled = await call(base, '/api/unified/chats/d1/jid/send', 'POST');
      assert.equal(throttled.status, 429);
      assert.ok(throttled.headers.get('retry-after'), '429 must carry Retry-After');
      assert.ok(Number(throttled.headers.get('retry-after')) >= 1, 'Retry-After must be at least 1s');
      const body = (await throttled.json()) as Record<string, unknown>;
      assert.equal(body.code, 'RATE_LIMITED');
      // Reads from the same user are not throttled by the send tier.
      for (let i = 0; i < 5; i += 1) {
        const res = await call(base, '/api/unified/chats');
        assert.equal(res.status, 200, `read ${i + 1} must not be send-throttled`);
      }
    } finally {
      await close();
    }
  });

  it('other mutations have their own looser tier, and the global cap covers everything', async () => {
    const mod: RateLimitModule = await import('../server/middleware/rate-limit.ts');
    const {base, close} = await buildApp(
      mod.createApiRateLimiter({sendPerMin: 30, mutationPerMin: 5, globalPerMin: 100}),
    );
    try {
      for (let i = 0; i < 5; i += 1) {
        const res = await call(base, '/api/settings', 'POST');
        assert.equal(res.status, 200, `mutation ${i + 1} must pass`);
      }
      const throttled = await call(base, '/api/settings', 'POST');
      assert.equal(throttled.status, 429);
    } finally {
      await close();
    }

    const mod2: RateLimitModule = await import('../server/middleware/rate-limit.ts');
    const second = await buildApp(
      mod2.createApiRateLimiter({sendPerMin: 30, mutationPerMin: 60, globalPerMin: 4}),
    );
    try {
      for (let i = 0; i < 4; i += 1) {
        const res = await call(second.base, '/api/unified/chats');
        assert.equal(res.status, 200, `global ${i + 1} must pass`);
      }
      const throttled = await call(second.base, '/api/unified/chats');
      assert.equal(throttled.status, 429, 'the global cap must throttle even plain reads');
    } finally {
      await second.close();
    }
  });

  it('quotas are per user, and health + webhook paths are never throttled', async () => {
    const mod: RateLimitModule = await import('../server/middleware/rate-limit.ts');
    const {base, close} = await buildApp(
      mod.createApiRateLimiter({sendPerMin: 2, mutationPerMin: 2, globalPerMin: 3}),
    );
    try {
      // User A exhausts the send tier; user B is unaffected.
      await call(base, '/api/unified/chats/d1/jid/send', 'POST', 'user-a-token');
      await call(base, '/api/unified/chats/d1/jid/send', 'POST', 'user-a-token');
      assert.equal((await call(base, '/api/unified/chats/d1/jid/send', 'POST', 'user-a-token')).status, 429);
      assert.equal((await call(base, '/api/unified/chats/d1/jid/send', 'POST', 'user-b-token')).status, 200);
      // Health and inbound webhooks are exempt even past the global cap.
      for (let i = 0; i < 6; i += 1) {
        assert.equal((await call(base, '/health')).status, 200, 'health must never be throttled');
        assert.equal(
          (await call(base, '/api/webhooks/gowa/conn-1', 'POST')).status,
          200,
          'inbound webhooks must never be throttled',
        );
      }
    } finally {
      await close();
    }
  });

  it('limits come from the environment (decision ح defaults: 30 / 60 / 300)', async () => {
    const mod: RateLimitModule = await import('../server/middleware/rate-limit.ts');
    const defaults = mod.resolveRateLimitConfig();
    assert.equal(defaults.sendPerMin, 30);
    assert.equal(defaults.mutationPerMin, 60);
    assert.equal(defaults.globalPerMin, 300);
    process.env.RATE_LIMIT_SEND_PER_MIN = '7';
    process.env.RATE_LIMIT_MUTATION_PER_MIN = '11';
    process.env.RATE_LIMIT_GLOBAL_PER_MIN = '13';
    try {
      const overridden = mod.resolveRateLimitConfig();
      assert.equal(overridden.sendPerMin, 7);
      assert.equal(overridden.mutationPerMin, 11);
      assert.equal(overridden.globalPerMin, 13);
    } finally {
      delete process.env.RATE_LIMIT_SEND_PER_MIN;
      delete process.env.RATE_LIMIT_MUTATION_PER_MIN;
      delete process.env.RATE_LIMIT_GLOBAL_PER_MIN;
    }
  });
});
