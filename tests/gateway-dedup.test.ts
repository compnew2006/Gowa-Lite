import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 4.12 (D14) — durable gateway-event dedup.
 *
 * The old dedup was an in-memory per-connection Map (30 s window,
 * 2,048 entries): a restart forgot every fingerprint, so a gateway
 * redelivery after a restart re-ran every side effect (persist +
 * broadcast + away reply). The new dedup claims the fingerprint in
 * the durable table `processed_gateway_events` (24h retention, per
 * decision ل) inside relayScopedEvent — the single dedup point both
 * the WS path and the webhook path flow through.
 */
process.env.GOWA_LITE_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-dedup-')),
  'test.db',
);

const chatJid = '201000000101@s.whatsapp.net';

let schemaMod: typeof import('../server/db/schema.ts');
let dbMod: typeof import('../server/db/connection.ts');
let eventsRepo: typeof import('../server/db/gateway-events-repo.ts');
let relayMod: typeof import('../server/ws-bridge/upstream-relay.ts');

function messageEvent(id: string) {
  return {
    code: 'MESSAGE_RECEIVED',
    message: '',
    result: {
      id,
      chat_jid: chatJid,
      sender_jid: chatJid,
      content: 'hello',
      timestamp: '2026-11-28T00:00:00Z',
      is_from_me: false,
      media_type: '',
      filename: '',
      url: '',
      file_length: 0,
    },
    device_id: 'dev-1',
  };
}

before(async () => {
  schemaMod = await import('../server/db/schema.ts');
  dbMod = await import('../server/db/connection.ts');
  eventsRepo = await import('../server/db/gateway-events-repo.ts');
  relayMod = await import('../server/ws-bridge/upstream-relay.ts');
  schemaMod.bootstrapSchema();
});

after(() => {
  try {
    dbMod.closeDatabaseSafely();
  } catch {
    // Already closed.
  }
  fs.rmSync(path.dirname(process.env.GOWA_LITE_DB_PATH as string), {recursive: true, force: true});
});

describe('Task 4.12 (D14) — durable gateway-event dedup', () => {
  it('a duplicate delivery on the same relay is broadcast once', () => {
    const broadcasts: unknown[] = [];
    const relay = new relayMod.UpstreamRelay({
      broadcast: (payload) => broadcasts.push(payload),
      disableReconcile: true,
    });
    relay.relayScopedEvent('dev-1', messageEvent('m-1') as never);
    relay.relayScopedEvent('dev-1', messageEvent('m-1') as never);
    assert.equal(broadcasts.length, 1, 'the same message must be broadcast exactly once');
  });

  it('a duplicate delivery after a restart (new relay, same DB) causes no duplicate side effect', () => {
    const first: unknown[] = [];
    const relay1 = new relayMod.UpstreamRelay({
      broadcast: (payload) => first.push(payload),
      disableReconcile: true,
    });
    relay1.relayScopedEvent('dev-1', messageEvent('m-restart') as never);
    assert.equal(first.length, 1);

    // "Restart": a brand-new relay instance on the same database.
    const second: unknown[] = [];
    const relay2 = new relayMod.UpstreamRelay({
      broadcast: (payload) => second.push(payload),
      disableReconcile: true,
    });
    relay2.relayScopedEvent('dev-1', messageEvent('m-restart') as never);
    assert.equal(second.length, 0, 'the redelivered message must not be broadcast again after a restart');
    relay2.relayScopedEvent('dev-1', messageEvent('m-new') as never);
    assert.equal(second.length, 1, 'a genuinely new message must still be broadcast');
  });

  it('claim-if-new is atomic and expired fingerprints are purged after 24h', () => {
    assert.equal(eventsRepo.claimGatewayEvent('fp-first'), true);
    assert.equal(eventsRepo.claimGatewayEvent('fp-first'), false);
    assert.equal(eventsRepo.claimGatewayEvent('fp-old', Date.now() - 25 * 60 * 60_000), true);
    const before = eventsRepo.countProcessedGatewayEvents();
    assert.ok(before >= 2, `expected at least 2 fingerprints stored, got ${before}`);
    const purged = eventsRepo.purgeExpiredGatewayEvents();
    assert.ok(purged >= 1, 'at least the 25h-old fingerprint must be purged');
    assert.equal(eventsRepo.countProcessedGatewayEvents(), before - purged);
    // A purged fingerprint is new again.
    assert.equal(eventsRepo.claimGatewayEvent('fp-old'), true);
  });

  it('events without a message id are not deduped (unchanged behaviour)', () => {
    const broadcasts: unknown[] = [];
    const relay = new relayMod.UpstreamRelay({
      broadcast: (payload) => broadcasts.push(payload),
      disableReconcile: true,
    });
    const presence = {code: 'PRESENCE', message: '', result: {chat_jid: chatJid}, device_id: 'dev-1'};
    relay.relayScopedEvent('dev-1', presence as never);
    relay.relayScopedEvent('dev-1', presence as never);
    assert.equal(broadcasts.length, 2, 'id-less events still broadcast every time');
  });
});
