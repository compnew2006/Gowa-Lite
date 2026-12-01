import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Review re-check, item 1 (HIGH) — close-rating and call-auto-reject
 * settings were still device-scoped: a PUT naming connection B wrote
 * the same `close_rating_enabled:<device>` key an agent on A reads, and
 * the rating report filtered on `device_id` only, so one gateway's
 * ratings leaked into the other's report. That breaks spec acceptance
 * criterion 4 (an agent holding one connection must not see or affect
 * the other's data). Business hours prove the required shape: A
 * enabled=true vs B enabled=false in the same file.
 *
 * The settings must live under the (connection, device) pair, the
 * rating report and the auto-reject recent log must filter on
 * `connection_id`, and pre-existing device-scoped settings must
 * migrate to the owning pair (the connection owning the feature's rows,
 * else the first enabled connection) instead of being lost.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-pair-settings-'));
const dbPath = path.join(tmpDir, 'pair-settings.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('pair-scoped account settings (review re-check 1)', () => {
  let dbMod: typeof import('../server/db.ts');
  let ratingMod: typeof import('../server/services/chat-close-rating.ts');
  let rejectMod: typeof import('../server/services/call-auto-reject.ts');
  let httpServer: Server;
  let base: string;
  let pair: MockGowaPair;
  let connAId: string;
  let connBId: string;
  let adminToken: string;

  async function api(
    pathName: string,
    token: string,
    method = 'GET',
    body?: Record<string, unknown>,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? {'Content-Type': 'application/json'} : {}),
      },
      ...(body ? {body: JSON.stringify(body)} : {}),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function results(json: Record<string, unknown>): Record<string, unknown> {
    return json.results as Record<string, unknown>;
  }

  function ratingUrl(connectionId: string): string {
    return `/api/devices/d1/close-ratings?connection_id=${encodeURIComponent(connectionId)}`;
  }

  function rejectUrl(connectionId: string): string {
    return `/api/devices/d1/call/auto-reject?connection_id=${encodeURIComponent(connectionId)}`;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    ratingMod = await import('../server/services/chat-close-rating.ts');
    rejectMod = await import('../server/services/call-auto-reject.ts');
    const accountRoutes = await import('../server/routes/account.ts');
    const miscRoutes = await import('../server/routes/misc.ts');

    const admin = dbMod.createUser({
      username: 'pairsettingsadmin',
      display_name: 'Pair Settings Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminToken = dbMod.createSession(admin.id);

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on BOTH connections — the collision case.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    const app = express();
    app.use(express.json());
    app.use(accountRoutes.registerAccountRoutes());
    app.use(miscRoutes.registerMiscRoutes());
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('close-ratings: A and B keep independent settings (changing B never touches A)', async () => {
    const putA = await api('/api/devices/d1/close-ratings', adminToken, 'PUT', {
      enabled: true,
      prompt_message: 'Prompt A — rate us 1 to 5',
      connection_id: connAId,
    });
    assert.equal(putA.status, 200, JSON.stringify(putA.json));
    assert.equal(results(putA.json).enabled, true);
    assert.equal(results(putA.json).prompt_message, 'Prompt A — rate us 1 to 5');

    const putB = await api('/api/devices/d1/close-ratings', adminToken, 'PUT', {
      enabled: false,
      connection_id: connBId,
    });
    assert.equal(putB.status, 200, JSON.stringify(putB.json));
    assert.equal(results(putB.json).enabled, false);

    const getA = await api(ratingUrl(connAId), adminToken);
    assert.equal(getA.status, 200, JSON.stringify(getA.json));
    assert.equal(results(getA.json).enabled, true, 'B write must not touch A');
    assert.equal(results(getA.json).prompt_message, 'Prompt A — rate us 1 to 5');
    assert.equal(results(getA.json).is_custom_prompt, true);

    const getB = await api(ratingUrl(connBId), adminToken);
    assert.equal(getB.status, 200, JSON.stringify(getB.json));
    assert.equal(results(getB.json).enabled, false);
    assert.equal(results(getB.json).is_custom_prompt, false);
  });

  it('close-ratings: the report filters on the connection, not the device alone', async () => {
    const now = new Date().toISOString();
    dbMod.db.prepare(
      `INSERT INTO chat_close_ratings
         (closed_event_id, connection_id, device_id, chat_jid, status, score, rated_at, expires_at)
       VALUES (?, ?, 'd1', ?, 'rated', ?, ?, ?)`,
    ).run(9001, connAId, '201000000001@s.whatsapp.net', 5, now, Date.now() + 3_600_000);
    dbMod.db.prepare(
      `INSERT INTO chat_close_ratings
         (closed_event_id, connection_id, device_id, chat_jid, status, score, rated_at, expires_at)
       VALUES (?, ?, 'd1', ?, 'rated', ?, ?, ?)`,
    ).run(9002, connBId, '201000000002@s.whatsapp.net', 1, now, Date.now() + 3_600_000);

    const reportA = await api(ratingUrl(connAId), adminToken);
    assert.equal(reportA.status, 200, JSON.stringify(reportA.json));
    assert.equal(results(reportA.json).count, 1, 'A report must not count B ratings');
    assert.equal(results(reportA.json).average, 5);
    assert.equal(
      (results(reportA.json).recent as Array<{score: number}>)[0]?.score,
      5,
    );

    const reportB = await api(ratingUrl(connBId), adminToken);
    assert.equal(reportB.status, 200, JSON.stringify(reportB.json));
    assert.equal(results(reportB.json).count, 1, 'B report must not count A ratings');
    assert.equal(results(reportB.json).average, 1);
    assert.equal(
      (results(reportB.json).recent as Array<{score: number}>)[0]?.score,
      1,
    );
  });

  it('call-auto-reject: A and B keep independent settings and independent recent logs', async () => {
    const putA = await api('/api/devices/d1/call/auto-reject', adminToken, 'PUT', {
      enabled: true,
      reply_message: 'Reply A — no calls here.',
      connection_id: connAId,
    });
    assert.equal(putA.status, 200, JSON.stringify(putA.json));
    assert.equal(results(putA.json).enabled, true);
    assert.equal(results(putA.json).reply_message, 'Reply A — no calls here.');

    const putB = await api('/api/devices/d1/call/auto-reject', adminToken, 'PUT', {
      enabled: false,
      connection_id: connBId,
    });
    assert.equal(putB.status, 200, JSON.stringify(putB.json));
    assert.equal(results(putB.json).enabled, false);

    const getA = await api(rejectUrl(connAId), adminToken);
    assert.equal(getA.status, 200, JSON.stringify(getA.json));
    assert.equal(results(getA.json).enabled, true, 'B write must not touch A');
    assert.equal(results(getA.json).reply_message, 'Reply A — no calls here.');

    const getB = await api(rejectUrl(connBId), adminToken);
    assert.equal(getB.status, 200, JSON.stringify(getB.json));
    assert.equal(results(getB.json).enabled, false);
    assert.equal(results(getB.json).is_custom_message, false);

    // One log row per connection; each pair's recent list shows only its own.
    const nowMs = Date.now();
    dbMod.db.prepare(
      `INSERT INTO call_auto_reject_logs
         (connection_id, device_id, call_id, caller_jid, caller_name,
          reject_status, reply_status, reply_message, created_at, created_at_ms)
       VALUES (?, 'd1', ?, ?, '', 'rejected', 'sent', '', ?, ?)`,
    ).run(connAId, 'call-a-1', '201000000011@s.whatsapp.net', new Date(nowMs).toISOString(), nowMs);
    dbMod.db.prepare(
      `INSERT INTO call_auto_reject_logs
         (connection_id, device_id, call_id, caller_jid, caller_name,
          reject_status, reply_status, reply_message, created_at, created_at_ms)
       VALUES (?, 'd1', ?, ?, '', 'rejected', 'sent', '', ?, ?)`,
    ).run(connBId, 'call-b-1', '201000000012@s.whatsapp.net', new Date(nowMs + 1).toISOString(), nowMs + 1);

    const recentA = await api(rejectUrl(connAId), adminToken);
    assert.deepEqual(
      (results(recentA.json).recent as Array<{call_id: string}>).map((row) => row.call_id),
      ['call-a-1'],
      'A recent log must not list B calls',
    );
    const recentB = await api(rejectUrl(connBId), adminToken);
    assert.deepEqual(
      (results(recentB.json).recent as Array<{call_id: string}>).map((row) => row.call_id),
      ['call-b-1'],
      'B recent log must not list A calls',
    );
  });

  it('migration: legacy device-scoped settings land on the owning pair and are not lost', async () => {
    // A fresh device with no rating/reject rows yet: the owner is the
    // first enabled connection (A). Use device d2 so earlier tests that
    // wrote pair settings for d1 cannot interfere.
    dbMod.setAccountAlias('d2', 'Line A2', connAId);
    dbMod.setAccountAlias('d2', 'Line B2', connBId);
    dbMod.setSetting('close_rating_enabled:d2', 'true');
    dbMod.setSetting('close_rating_prompt:d2', 'Legacy prompt — rate us');
    dbMod.setSetting('call_auto_reject_enabled:d2', 'true');
    dbMod.setSetting('call_auto_reject_message:d2', 'Legacy reject reply');

    ratingMod.migrateLegacyCloseRatingSettings();
    rejectMod.migrateLegacyCallAutoRejectSettings();

    assert.equal(dbMod.getSetting('close_rating_enabled:d2'), null, 'legacy key must be consumed');
    assert.equal(dbMod.getSetting('close_rating_prompt:d2'), null, 'legacy key must be consumed');
    assert.equal(dbMod.getSetting('call_auto_reject_enabled:d2'), null, 'legacy key must be consumed');
    assert.equal(dbMod.getSetting('call_auto_reject_message:d2'), null, 'legacy key must be consumed');

    const getA = await api('/api/devices/d2/close-ratings?connection_id=' + encodeURIComponent(connAId), adminToken);
    assert.equal(getA.status, 200, JSON.stringify(getA.json));
    assert.equal(results(getA.json).enabled, true, 'owner pair keeps the legacy enabled flag');
    assert.equal(results(getA.json).prompt_message, 'Legacy prompt — rate us');

    const getB = await api('/api/devices/d2/close-ratings?connection_id=' + encodeURIComponent(connBId), adminToken);
    assert.equal(getB.status, 200, JSON.stringify(getB.json));
    assert.equal(results(getB.json).enabled, false, 'the other pair must not inherit the owner value');
    assert.equal(results(getB.json).is_custom_prompt, false);

    const rejectA = await api('/api/devices/d2/call/auto-reject?connection_id=' + encodeURIComponent(connAId), adminToken);
    assert.equal(rejectA.status, 200, JSON.stringify(rejectA.json));
    assert.equal(results(rejectA.json).enabled, true);
    assert.equal(results(rejectA.json).reply_message, 'Legacy reject reply');

    const rejectB = await api('/api/devices/d2/call/auto-reject?connection_id=' + encodeURIComponent(connBId), adminToken);
    assert.equal(rejectB.status, 200, JSON.stringify(rejectB.json));
    assert.equal(results(rejectB.json).enabled, false);
    assert.equal(results(rejectB.json).is_custom_message, false);
  });

  it('migration: rows on B make B the owner of the legacy settings', async () => {
    // Device d3 has rating + reject rows only on B, so the legacy
    // device-scoped settings belong to B, not to the first connection.
    dbMod.setAccountAlias('d3', 'Line A3', connAId);
    dbMod.setAccountAlias('d3', 'Line B3', connBId);
    const now = new Date().toISOString();
    dbMod.db.prepare(
      `INSERT INTO chat_close_ratings
         (closed_event_id, connection_id, device_id, chat_jid, status, score, rated_at, expires_at)
       VALUES (?, ?, 'd3', ?, 'rated', ?, ?, ?)`,
    ).run(9003, connBId, '201000000003@s.whatsapp.net', 4, now, Date.now() + 3_600_000);
    dbMod.db.prepare(
      `INSERT INTO call_auto_reject_logs
         (connection_id, device_id, call_id, caller_jid, caller_name,
          reject_status, reply_status, reply_message, created_at, created_at_ms)
       VALUES (?, 'd3', ?, ?, '', 'rejected', 'sent', '', ?, ?)`,
    ).run(connBId, 'call-b-3', '201000000013@s.whatsapp.net', now, Date.now());
    dbMod.setSetting('close_rating_enabled:d3', 'true');
    dbMod.setSetting('call_auto_reject_enabled:d3', 'true');

    ratingMod.migrateLegacyCloseRatingSettings();
    rejectMod.migrateLegacyCallAutoRejectSettings();

    const getB = await api('/api/devices/d3/close-ratings?connection_id=' + encodeURIComponent(connBId), adminToken);
    assert.equal(getB.status, 200, JSON.stringify(getB.json));
    assert.equal(results(getB.json).enabled, true, 'row owner B keeps the legacy enabled flag');
    const getA = await api('/api/devices/d3/close-ratings?connection_id=' + encodeURIComponent(connAId), adminToken);
    assert.equal(getA.status, 200, JSON.stringify(getA.json));
    assert.equal(results(getA.json).enabled, false, 'A must not inherit B-owned legacy settings');

    const rejectB = await api('/api/devices/d3/call/auto-reject?connection_id=' + encodeURIComponent(connBId), adminToken);
    assert.equal(results(rejectB.json).enabled, true);
    const rejectA = await api('/api/devices/d3/call/auto-reject?connection_id=' + encodeURIComponent(connAId), adminToken);
    assert.equal(results(rejectA.json).enabled, false);
  });

  it('migration: with no enabled connection the legacy key survives and still enables the feature', async () => {
    // Regression: migrateLegacySettingToPairs used to delete the legacy
    // key even when no owner pair existed (zero enabled connections),
    // so the setting was LOST and close-rating queueing silently
    // stopped (closed-chat-reopen gap2 helpers). Device d9 has no rows
    // anywhere, so with both connections disabled there is no owner.
    dbMod.setSetting('close_rating_enabled:d9', 'true');
    dbMod.setSetting('call_auto_reject_enabled:d9', 'true');
    try {
      dbMod.db.prepare(`UPDATE gowa_connections SET enabled = 0`).run();
      ratingMod.migrateLegacyCloseRatingSettings();
      rejectMod.migrateLegacyCallAutoRejectSettings();
      assert.equal(
        dbMod.getSetting('close_rating_enabled:d9'),
        'true',
        'legacy key must survive when no owner pair exists yet',
      );
      assert.equal(dbMod.getSetting('call_auto_reject_enabled:d9'), 'true');
      assert.equal(
        ratingMod.getAccountCloseRatings('d9', '').enabled,
        true,
        'the legacy fallback still enables the feature',
      );
      assert.equal(rejectMod.getCallAutoRejectSettings('d9', '').enabled, true);
    } finally {
      dbMod.db.prepare(`UPDATE gowa_connections SET enabled = 1`).run();
    }
  });
});
