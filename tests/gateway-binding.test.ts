import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Phase 1.2 — gateway-binding unit tests.
 *
 * Seeding uses scoped aliases (phase 1.3): setAccountAlias('d1', …, 'conn-a')
 * records the device as known on conn-a. No registry exists yet (phase 2),
 * so "known" means "present in the local binding" — see gateway-binding.ts.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gateway-binding-'));
const dbPath = path.join(tmpDir, 'binding.db');
process.env.GOWA_LITE_DB_PATH = dbPath;

describe('gateway-binding', () => {
  let dbMod: typeof import('../server/db.ts');
  let binding: typeof import('../server/services/gateway-binding.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    binding = await import('../server/services/gateway-binding.ts');
    dbMod.setAccountAlias('single', 'Single Line', 'conn-a');
    dbMod.setAccountAlias('d1', 'Line A', 'conn-a');
    dbMod.setAccountAlias('d1', 'Line B', 'conn-b');
    // Phase 3: '' is the transitional id ("connection unrecorded").
    // A bare alias is a ''-only binding; runtime writers (lifecycle
    // auto-claim) also stamp '' assignment rows for devices that are
    // really on a connection — 'mixed' is on conn-b AND has a '' row.
    dbMod.setAccountAlias('transitional', 'Transitional Line', '');
    dbMod.setAccountAlias('mixed', 'Mixed Line', 'conn-b');
    // Task 3.2 (D5): the fresh schema enforces the connection FK, so
    // transitional '' rows can only be seeded with enforcement off —
    // exactly how a real pre-FK database looks.
    dbMod.db.exec('PRAGMA foreign_keys=OFF');
    try {
      for (const deviceId of ['mixed', 'd1']) {
        dbMod.db
          .prepare(
            `INSERT INTO chat_assignments (connection_id, device_id, chat_jid, status, updated_at)
             VALUES ('', ?, '123@s.whatsapp.net', 'open', 0)`,
          )
          .run(deviceId);
      }
    } finally {
      dbMod.db.exec('PRAGMA foreign_keys=ON');
    }
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('strict write resolver keeps a device with no local rows on the transitional scope when no gateway exists', () => {
    // Review fix 9 — DOCUMENTED EXCEPTION, narrowed by task 3.2 (D5):
    // with NO connection in the registry there is no gateway to name,
    // so a first-use device (no local rows yet) stays on '' — the
    // transitional scope reads (notes, lifecycle) keep working on a
    // gateway-less install. The D5 boundary: as soon as connections
    // exist, an unknown device no longer falls back to '' — one enabled
    // connection resolves to it (next test), two or more fail closed
    // with 404 DEVICE_CONNECTION_UNKNOWN — because the FK refuses new
    // '' rows and the old fallback only produced a 500 at the write.
    // Sends are the callers that must fail closed, and they use
    // resolveSendConnectionId (live index) instead of this resolver.
    assert.equal(binding.resolveWriteConnectionIdStrict('never-seen-device'), '');
  });

  it('strict write resolver resolves a device with no local rows to the single enabled connection', () => {
    // The first-use exception, mirroring resolveRoutingConnectionId:
    // with exactly one enabled connection there is nothing to guess.
    const conn = dbMod.createGowaConnection({
      name: 'Only GW',
      url: 'http://127.0.0.1:9/only-gw',
    });
    try {
      assert.equal(binding.resolveWriteConnectionIdStrict('never-seen-device'), conn.id);
    } finally {
      dbMod.deleteGowaConnection(conn.id);
    }
  });

  it('strict write resolver keeps a transitional-only device on \'\' (documented legacy exception)', () => {
    // 'transitional' is known ONLY on '' (a pre-migration single-gateway
    // device): there is no real connection to write under, so '' stays
    // the scope — documented in gateway-binding.ts, not a silent guess.
    assert.equal(binding.resolveWriteConnectionIdStrict('transitional'), '');
  });

  it('resolves a device known on exactly one connection', () => {
    assert.equal(binding.resolveDeviceConnection('single'), 'conn-a');
  });

  it('throws 404 DEVICE_CONNECTION_UNKNOWN for an unknown device', () => {
    assert.throws(
      () => binding.resolveDeviceConnection('no-such-device'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        const coded = err as {code?: unknown; status?: unknown};
        assert.equal(coded.code, 'DEVICE_CONNECTION_UNKNOWN');
        assert.equal(coded.status, 404);
        return true;
      },
    );
  });

  it('throws 400 DEVICE_CONNECTION_AMBIGUOUS for a device on two connections without one specified', () => {
    assert.throws(
      () => binding.resolveDeviceConnection('d1'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        const coded = err as {code?: unknown; status?: unknown; details?: {connections?: unknown}};
        assert.equal(coded.code, 'DEVICE_CONNECTION_AMBIGUOUS');
        assert.equal(coded.status, 400);
        assert.deepEqual(coded.details?.connections, ['conn-a', 'conn-b']);
        return true;
      },
    );
  });

  it('resolves an explicit connection for a device known on two connections', () => {
    assert.equal(binding.resolveDeviceConnection('d1', 'conn-b'), 'conn-b');
    assert.equal(binding.resolveDeviceConnection('d1', 'conn-a'), 'conn-a');
  });

  it('phase 3: a device known only on the transitional id resolves to it', () => {
    assert.equal(binding.resolveDeviceConnection('transitional'), '');
    assert.deepEqual(binding.listDeviceConnections('transitional'), ['']);
  });

  it('phase 3: a transitional row never makes a device ambiguous against a real connection', () => {
    assert.deepEqual(binding.listDeviceConnections('mixed'), ['conn-b']);
    assert.equal(binding.resolveDeviceConnection('mixed'), 'conn-b');
    assert.equal(binding.resolveRoutingConnectionId('mixed'), 'conn-b');
  });

  it('phase 3: two real connections stay ambiguous even with a transitional row present', () => {
    assert.throws(
      () => binding.resolveDeviceConnection('d1'),
      (err: unknown) => {
        const coded = err as {code?: unknown; status?: unknown; details?: {connections?: unknown}};
        assert.equal(coded.code, 'DEVICE_CONNECTION_AMBIGUOUS');
        assert.equal(coded.status, 400);
        assert.deepEqual(coded.details?.connections, ['conn-a', 'conn-b']);
        return true;
      },
    );
  });

  it('throws 404 CONNECTION_DEVICE_UNKNOWN for an explicit connection that does not know the device', () => {
    assert.throws(
      () => binding.resolveDeviceConnection('d1', 'conn-c'),
      (err: unknown) => {
        const coded = err as {code?: unknown; status?: unknown};
        assert.equal(coded.code, 'CONNECTION_DEVICE_UNKNOWN');
        assert.equal(coded.status, 404);
        return true;
      },
    );
    assert.throws(
      () => binding.resolveDeviceConnection('single', 'conn-b'),
      (err: unknown) => {
        const coded = err as {code?: unknown; status?: unknown};
        assert.equal(coded.code, 'CONNECTION_DEVICE_UNKNOWN');
        assert.equal(coded.status, 404);
        return true;
      },
    );
  });

  it('scopedDeviceKey round-trips through parseScopedDeviceKey', () => {
    assert.equal(binding.scopedDeviceKey('conn-a', 'd1'), 'conn-a::d1');
    assert.deepEqual(binding.parseScopedDeviceKey('conn-a::d1'), {
      connectionId: 'conn-a',
      deviceId: 'd1',
    });
    assert.equal(binding.parseScopedDeviceKey('d1'), null);
  });

  it('keeps two aliases for the same device id on A/B apart', () => {
    assert.equal(dbMod.getAccountAlias('d1', 'conn-a'), 'Line A');
    assert.equal(dbMod.getAccountAlias('d1', 'conn-b'), 'Line B');
    const pairs = dbMod.listKnownDeviceIds();
    assert.ok(
      pairs.some((p) => p.connectionId === 'conn-a' && p.deviceId === 'd1'),
      'd1 on conn-a must be listed',
    );
    assert.ok(
      pairs.some((p) => p.connectionId === 'conn-b' && p.deviceId === 'd1'),
      'd1 on conn-b must be listed',
    );
  });

  it('device delete: an ambiguous device without a connection is 400, never the earliest-created guess', () => {
    assert.throws(
      () => binding.resolveConnectionForDeviceDelete('d1'),
      (err: unknown) => {
        const coded = err as {code?: unknown; status?: unknown; details?: {connections?: unknown}};
        assert.equal(coded.code, 'DEVICE_CONNECTION_AMBIGUOUS');
        assert.equal(coded.status, 400);
        assert.deepEqual(coded.details?.connections, ['conn-a', 'conn-b']);
        return true;
      },
    );
    assert.equal(binding.resolveConnectionForDeviceDelete('d1', 'conn-b'), 'conn-b');
    assert.equal(binding.resolveConnectionForDeviceDelete('single'), 'conn-a');
    assert.equal(binding.resolveConnectionForDeviceDelete('no-such-device'), null);
  });
});
