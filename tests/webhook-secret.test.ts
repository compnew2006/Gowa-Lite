import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 1.2 (S5) — clearing the stored webhook secret must disable the
 * legacy route for real: the GOWA_WEBHOOK_SECRET environment value must
 * NOT silently re-enable it.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-webhook-secret-'));
const dbPath = path.join(tmpDir, 'webhook.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const STORED_SECRET = 'stored-secret-a';
const ENV_SECRET = 'env-fallback-secret';

function sign(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

const EVENT_BODY = JSON.stringify({
  event: 'message',
  device_id: 'd1',
  payload: {id: 'm1', chat_jid: '201000000001@s.whatsapp.net'},
});

describe('webhook-secret (S5)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let connAId: string;

  async function postWebhook(
    pathName: string,
    secret: string,
  ): Promise<{status: number; json: Record<string, unknown> | null}> {
    const res = await fetch(`${base}${pathName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': sign(EVENT_BODY, secret),
      },
      body: EVENT_BODY,
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return {status: res.status, json};
  }

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    connAId = dbMod.createGowaConnection({
      name: 'Gateway A',
      url: 'http://127.0.0.1:9/a',
      webhook_secret: STORED_SECRET,
    }).id;

    const webhookRoutes = await import('../server/routes/gowa-webhook.ts');
    const bridgeStub = {
      broadcast: () => {},
      resolveWebhookDevice: async () => 'd1',
      relayScopedEvent: () => {},
    };
    const app = express();
    // NOTE: no express.json() here — the webhook routes use express.raw()
    // and verify the HMAC against the raw body; a JSON parser mounted
    // first would break the signature check (as in server.ts).
    app.use(webhookRoutes.registerGowaWebhookRoutes(bridgeStub as never));
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      httpServer?.close(() => resolve());
    });
    dbMod?.closeDatabaseSafely();
    delete process.env.GOWA_WEBHOOK_SECRET;
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('new-route-verifies-against-stored-secret', async () => {
    const ok = await postWebhook(`/api/webhooks/gowa/${connAId}`, STORED_SECRET);
    assert.equal(ok.status, 204, JSON.stringify(ok.json));

    const wrong = await postWebhook(`/api/webhooks/gowa/${connAId}`, 'wrong-secret');
    assert.equal(wrong.status, 401, JSON.stringify(wrong.json));
    assert.equal(wrong.json?.code, 'INVALID_SIGNATURE');
  });

  it('stored-secret-wins-over-env-fallback', async () => {
    process.env.GOWA_WEBHOOK_SECRET = ENV_SECRET;
    try {
      const withStored = await postWebhook('/api/webhooks/gowa', STORED_SECRET);
      assert.equal(withStored.status, 204, JSON.stringify(withStored.json));

      const withEnv = await postWebhook('/api/webhooks/gowa', ENV_SECRET);
      assert.equal(withEnv.status, 401, JSON.stringify(withEnv.json));
      assert.equal(withEnv.json?.code, 'INVALID_SIGNATURE');
    } finally {
      delete process.env.GOWA_WEBHOOK_SECRET;
    }
  });

  it('clearing-stored-secret-disables-legacy-webhook', async () => {
    dbMod.updateGowaConnection(connAId, {webhook_secret: ''});
    process.env.GOWA_WEBHOOK_SECRET = ENV_SECRET;
    try {
      // The env secret must NOT silently re-enable the legacy route:
      // a delivery signed with it is refused with WEBHOOK_DISABLED.
      const legacy = await postWebhook('/api/webhooks/gowa', ENV_SECRET);
      assert.equal(legacy.status, 401, JSON.stringify(legacy.json));
      assert.equal(legacy.json?.code, 'WEBHOOK_DISABLED');

      // Same for the per-connection route: no stored secret, no entry.
      const perConnection = await postWebhook(`/api/webhooks/gowa/${connAId}`, ENV_SECRET);
      assert.equal(perConnection.status, 401, JSON.stringify(perConnection.json));
      assert.equal(perConnection.json?.code, 'WEBHOOK_DISABLED');
    } finally {
      delete process.env.GOWA_WEBHOOK_SECRET;
    }
  });
});
