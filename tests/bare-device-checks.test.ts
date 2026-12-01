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
 * Task 1.5 (S2) — a bare device id must NEVER be guessed to a gateway.
 * When the same device id exists on two connections, a request is
 * served only from the connection the caller actually holds; a caller
 * holding both (or an unrestricted admin) gets 404
 * DEVICE_CONNECTION_UNKNOWN and must name the connection. An unknown
 * device 404s when two connections are enabled (the single-connection
 * exception is the last test).
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-bare-device-'));
const dbPath = path.join(tmpDir, 'bare-device.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('bare-device-checks (S2)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let pair: MockGowaPair;
  let connAId: string;
  let connBId: string;
  let adminToken: string;
  let agentAToken: string;
  let agentBToken: string;
  let agentBothToken: string;
  let managerAToken: string;
  let managerBToken: string;

  async function api(
    pathName: string,
    token: string,
    method = 'GET',
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {Authorization: `Bearer ${token}`},
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function privacyCalls(which: 'a' | 'b'): number {
    const mock = which === 'a' ? pair.a : pair.b;
    return mock.requests.filter((r) => r.path === '/user/my/privacy').length;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const authRoutes = await import('../server/routes/auth.ts');
    const accountRoutes = await import('../server/routes/account.ts');
    const miscRoutes = await import('../server/routes/misc.ts');
    const scheduleRoutes = await import('../server/routes/schedules.ts');
    const groupRoutes = await import('../server/routes/groups.ts');

    const admin = dbMod.createUser({
      username: 'bareadmin',
      display_name: 'Bare Admin',
      role: 'admin',
      password: 'password-123',
    });
    adminToken = dbMod.createSession(admin.id);

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on BOTH connections — the collision case.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    const agentA = dbMod.createUser({
      username: 'bareagentA',
      display_name: 'Bare Agent A',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`],
    });
    agentAToken = dbMod.createSession(agentA.id);

    const agentB = dbMod.createUser({
      username: 'bareagentB',
      display_name: 'Bare Agent B',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    agentBToken = dbMod.createSession(agentB.id);

    const agentBoth = dbMod.createUser({
      username: 'bareagentBoth',
      display_name: 'Bare Agent Both',
      role: 'agent',
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`, `${connBId}::d1`],
    });
    agentBothToken = dbMod.createSession(agentBoth.id);

    // Managers holding one pair each: the manager role carries every
    // permission the isolation routes need (accounts:read,
    // misc:channels.manage, groups:read, schedules:read) — the agent
    // role lacks misc:channels.manage, so it cannot reach newsletters.
    const managerRole = dbMod.getRoleBySlug('manager');
    assert.ok(managerRole, 'manager role must exist');
    const managerA = dbMod.createUser({
      username: 'baremanagerA',
      display_name: 'Bare Manager A',
      role_id: managerRole.id,
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`],
    });
    managerAToken = dbMod.createSession(managerA.id);

    const managerB = dbMod.createUser({
      username: 'baremanagerB',
      display_name: 'Bare Manager B',
      role_id: managerRole.id,
      password: 'password-123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    managerBToken = dbMod.createSession(managerB.id);

    const bridgeStub = {
      broadcast: () => {},
      sendToUser: () => {},
      getDeviceOwnJid: () => '',
      disconnectSession: (_token: string) => {},
      resetConnection: (_id: string) => {},
      listUpstreamConnections: () => [],
    };
    const app = express();
    app.use(express.json());
    app.use(authRoutes.registerAuthRoutes(bridgeStub as never));
    app.use(accountRoutes.registerAccountRoutes(bridgeStub as never));
    app.use(miscRoutes.registerMiscRoutes());
    app.use(scheduleRoutes.registerScheduleRoutes(bridgeStub as never));
    app.use(groupRoutes.registerGroupRoutes());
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
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('same-device-id-on-two-connections-isolated', async () => {
    const aBefore = privacyCalls('a');
    const bBefore = privacyCalls('b');

    const resA = await api('/api/devices/d1/user/privacy', managerAToken);
    assert.equal(resA.status, 200, JSON.stringify(resA.json));
    assert.equal((resA.json.results as Record<string, unknown>).gateway, 'conn-a');
    assert.equal(privacyCalls('a'), aBefore + 1);
    assert.equal(privacyCalls('b'), bBefore, 'manager A must not touch gateway B');

    const resB = await api('/api/devices/d1/user/privacy', managerBToken);
    assert.equal(resB.status, 200, JSON.stringify(resB.json));
    assert.equal((resB.json.results as Record<string, unknown>).gateway, 'conn-b');
    assert.equal(privacyCalls('a'), aBefore + 1, 'manager B must not touch gateway A');
    assert.equal(privacyCalls('b'), bBefore + 1);

    // Same isolation on the other bare-device routes.
    const contacts = await api('/api/devices/d1/user/contacts', managerAToken);
    assert.equal(contacts.status, 200, JSON.stringify(contacts.json));
    const contactList = contacts.json.results as Array<Record<string, unknown>>;
    assert.equal(contactList[0]?.gateway, 'conn-a');

    const info = await api('/api/devices/d1/user/info?phone=201000000001', managerBToken);
    assert.equal(info.status, 200, JSON.stringify(info.json));
    assert.equal((info.json.results as Record<string, unknown>).gateway, 'conn-b');

    const newsletters = await api('/api/devices/d1/newsletters', managerAToken);
    assert.equal(newsletters.status, 200, JSON.stringify(newsletters.json));
    const newsletterList = newsletters.json.results as Array<Record<string, unknown>>;
    assert.equal(newsletterList[0]?.gateway, 'conn-a');

    const groups = await api('/api/devices/d1/groups', managerBToken);
    assert.equal(groups.status, 200, JSON.stringify(groups.json));
    const groupList = groups.json.results as Array<Record<string, unknown>>;
    assert.equal(groupList[0]?.gateway, 'conn-b');

    const schedules = await api('/api/devices/d1/schedules', managerAToken);
    assert.equal(schedules.status, 200, JSON.stringify(schedules.json));
    assert.equal((schedules.json.results as Record<string, unknown>).gateway, 'conn-a');
  });

  it('unguessed-connection-returns-404', async () => {
    // Holds both pairs: bare request, device known on both — no guess.
    const both = await api('/api/devices/d1/user/privacy', agentBothToken);
    assert.equal(both.status, 404, JSON.stringify(both.json));
    assert.equal(both.json.code, 'DEVICE_CONNECTION_UNKNOWN');

    // Unrestricted admin: still no guess.
    const admin = await api('/api/devices/d1/user/privacy', adminToken);
    assert.equal(admin.status, 404, JSON.stringify(admin.json));
    assert.equal(admin.json.code, 'DEVICE_CONNECTION_UNKNOWN');

    // Explicit connection works for the holder.
    const explicit = await api(
      `/api/devices/d1/user/privacy?connection_id=${connAId}`,
      agentBothToken,
    );
    assert.equal(explicit.status, 200, JSON.stringify(explicit.json));
    assert.equal((explicit.json.results as Record<string, unknown>).gateway, 'conn-a');

    // Explicit connection the caller does NOT hold: the device is
    // unknown *to this user* — 404, never the other gateway's data.
    const notHeld = await api(
      `/api/devices/d1/user/privacy?connection_id=${connBId}`,
      agentAToken,
    );
    assert.equal(notHeld.status, 404, JSON.stringify(notHeld.json));
    assert.equal(notHeld.json.code, 'DEVICE_CONNECTION_UNKNOWN');

    // Unknown device, two enabled connections: fail closed, never the
    // default gateway.
    const unknown = await api('/api/devices/d9/user/privacy', adminToken);
    assert.equal(unknown.status, 404, JSON.stringify(unknown.json));
    assert.equal(unknown.json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });

  it('single-enabled-connection-resolves-unknown-device', async () => {
    // The spec's only exception: fewer than two enabled connections,
    // the single one may resolve an unknown device.
    dbMod.setGowaConnectionEnabled(connBId, false);
    try {
      const res = await api('/api/devices/d9/user/privacy', adminToken);
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal((res.json.results as Record<string, unknown>).gateway, 'conn-a');
    } finally {
      dbMod.setGowaConnectionEnabled(connBId, true);
    }
  });
});
