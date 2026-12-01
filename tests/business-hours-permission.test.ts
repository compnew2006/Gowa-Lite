import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 1.6 (S11) — GET business-hours is a read (accounts:read), not a
 * write; and a bare device id in an allow-list is stamped with the
 * first ENABLED connection, never a disabled one.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-business-hours-perm-'));
const dbPath = path.join(tmpDir, 'business-hours.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('business-hours-permission (S11)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let agentToken: string;
  let adminToken: string;
  // First ENABLED connection, created in before() before any user with
  // bare devices: since task 3.2 (D5) user_device_access.connection_id
  // is a foreign key, a bare device pair can only be stamped to a real
  // connection — creating the agent before any connection exists would
  // fail with SQLITE_CONSTRAINT_FOREIGNKEY in before() (and the
  // after() hook below would then hang on the never-listening server).
  let enabledConnId: string;

  async function api(
    pathName: string,
    method: string,
    token: string,
    body?: unknown,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const businessHoursRoutes = await import('../server/routes/business-hours.ts');

    const connA = dbMod.createGowaConnection({name: 'Gateway A', url: 'http://127.0.0.1:9/a'});
    dbMod.setGowaConnectionEnabled(connA.id, false);
    const connB = dbMod.createGowaConnection({name: 'Gateway B', url: 'http://127.0.0.1:9/b'});
    enabledConnId = connB.id;

    const admin = dbMod.createUser({
      username: 'bhadmin',
      display_name: 'BH Admin',
      role: 'admin',
      password: 'password-123',
    });
    adminToken = dbMod.createSession(admin.id);

    const agent = dbMod.createUser({
      username: 'bhagent',
      display_name: 'BH Agent',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: ['d1'],
    });
    agentToken = dbMod.createSession(agent.id);

    const app = express();
    app.use(express.json());
    app.use(businessHoursRoutes.registerBusinessHoursRoutes());
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (!httpServer) {
      // before() failed before listen(): resolve instead of hanging on
      // a close callback that will never fire.
      dbMod?.closeDatabaseSafely();
      fs.rmSync(tmpDir, {recursive: true, force: true});
      return;
    }
    await new Promise<void>((resolve) => {
      httpServer?.close(() => resolve());
    });
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('agent-can-read-business-hours', async () => {
    const res = await api('/api/accounts/d1/business-hours', 'GET', agentToken);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });

  it('agent-cannot-write-business-hours', async () => {
    const res = await api('/api/accounts/d1/business-hours', 'PUT', agentToken, {
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['سنرد عليك قريباً'],
      min_delay_min: 0,
      max_delay_min: 5,
      windows: [],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
  });

  it('admin-can-write-business-hours', async () => {
    const res = await api('/api/accounts/d1/business-hours', 'PUT', adminToken, {
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['سنرد عليك قريباً'],
      min_delay_min: 0,
      max_delay_min: 5,
      windows: [],
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });

  it('bare-pair-stamps-to-first-enabled-connection', async () => {
    // connA (disabled) and connB (first enabled) were created in
    // before(); a new bare-device user must stamp to connB, never to
    // the disabled connA.
    const user = dbMod.createUser({
      username: 'bhbare',
      display_name: 'BH Bare',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: ['d1'],
    });
    const pairs = dbMod.getUserById(user.id)?.allowed_device_pairs ?? [];
    assert.deepEqual(pairs, [`${enabledConnId}::d1`]);
  });
});
