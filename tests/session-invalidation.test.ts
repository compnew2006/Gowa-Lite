import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 1.1 (S4) — a password/role/device-access change invalidates the
 * user's live sessions, and POST /api/auth/logout-everywhere revokes
 * every session except the caller's own.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-session-invalidation-'));
const dbPath = path.join(tmpDir, 'sessions.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('session-invalidation (S4)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let adminId: number;
  let agentId: number;
  let managerRoleId: number;

  async function api(
    pathName: string,
    method = 'GET',
    body?: unknown,
    token?: string,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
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
    // Task 3.2 (D5): the device-access test PATCHes ['d1'] — a bare
    // device id. With no connection the FK on user_device_access
    // refuses the '' pair and the uncaught rejection in the PATCH
    // handler never answers the request (the file hangs). A connection
    // first lets the pair stamp to it; the test only asserts that the
    // access change invalidates sessions, not which connection owns d1.
    dbMod.createGowaConnection({name: 'S4 GW', url: 'http://127.0.0.1:9/s4'});
    const authRoutes = await import('../server/routes/auth.ts');

    const admin = dbMod.createUser({
      username: 's4admin',
      display_name: 'S4 Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminId = admin.id;
    const agent = dbMod.createUser({
      username: 's4agent',
      display_name: 'S4 Agent',
      role: 'agent',
      password: 'AgentPass123',
    });
    agentId = agent.id;
    const managerRole = dbMod.getRoleBySlug('manager');
    assert.ok(managerRole, 'manager role must exist');
    managerRoleId = managerRole.id;

    const bridgeStub = {
      broadcast: () => {},
      sendToUser: () => {},
      getDeviceOwnJid: () => '',
      disconnectSession: (_token: string) => {},
      resetConnection: (_id: string) => {},
    };
    const app = express();
    app.use(express.json());
    app.use(authRoutes.registerAuthRoutes(bridgeStub as never));
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    // Resolve immediately when the server was never created (a failed
    // before() must not hang the file forever on the close callback).
    if (!httpServer) {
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

  it('password-change-invalidates-other-sessions', async () => {
    const tokenA = dbMod.createSession(adminId);
    const tokenB = dbMod.createSession(adminId);
    assert.equal((await api('/api/auth/me', 'GET', undefined, tokenA)).status, 200);
    assert.equal((await api('/api/auth/me', 'GET', undefined, tokenB)).status, 200);

    // The password is changed from session A; the stolen/other session B
    // must die at once (today it stays valid for 7 days).
    const changed = await api(
      `/api/users/${adminId}`,
      'PATCH',
      {password: 'NewAdminPass456'},
      tokenA,
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.json));

    const other = await api('/api/auth/me', 'GET', undefined, tokenB);
    assert.equal(other.status, 401, JSON.stringify(other.json));
    // Spec S4: "every live session is invalidated at once" — the session
    // that made the change dies too; the changer logs in again with the
    // new password. A stolen session must never survive by being the one
    // that changed the password.
    const current = await api('/api/auth/me', 'GET', undefined, tokenA);
    assert.equal(current.status, 401, JSON.stringify(current.json));
  });

  it('logout-everywhere-keeps-current-only', async () => {
    const tokenA = dbMod.createSession(adminId);
    const tokenB = dbMod.createSession(adminId);
    const tokenC = dbMod.createSession(adminId);

    const res = await api('/api/auth/logout-everywhere', 'POST', {}, tokenA);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(
      (res.json.results as Record<string, unknown>).revokedCount,
      2,
      JSON.stringify(res.json),
    );

    assert.equal((await api('/api/auth/me', 'GET', undefined, tokenA)).status, 200);
    assert.equal((await api('/api/auth/me', 'GET', undefined, tokenB)).status, 401);
    assert.equal((await api('/api/auth/me', 'GET', undefined, tokenC)).status, 401);
  });

  it('role-change-invalidates-sessions', async () => {
    const agentToken = dbMod.createSession(agentId);
    assert.equal((await api('/api/auth/me', 'GET', undefined, agentToken)).status, 200);

    const adminToken = dbMod.createSession(adminId);
    const changed = await api(
      `/api/users/${agentId}`,
      'PATCH',
      {role_id: managerRoleId},
      adminToken,
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.json));

    const after = await api('/api/auth/me', 'GET', undefined, agentToken);
    assert.equal(after.status, 401, JSON.stringify(after.json));
  });

  it('device-access-change-invalidates-sessions', async () => {
    const agentToken = dbMod.createSession(agentId);
    assert.equal((await api('/api/auth/me', 'GET', undefined, agentToken)).status, 200);

    const adminToken = dbMod.createSession(adminId);
    const changed = await api(
      `/api/users/${agentId}`,
      'PATCH',
      {allowed_device_ids: ['d1']},
      adminToken,
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.json));

    const after = await api('/api/auth/me', 'GET', undefined, agentToken);
    assert.equal(after.status, 401, JSON.stringify(after.json));
  });

  it('display-name-change-keeps-sessions', async () => {
    const agentToken = dbMod.createSession(agentId);
    assert.equal((await api('/api/auth/me', 'GET', undefined, agentToken)).status, 200);

    const adminToken = dbMod.createSession(adminId);
    const changed = await api(
      `/api/users/${agentId}`,
      'PATCH',
      {display_name: 'S4 Agent Renamed'},
      adminToken,
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.json));

    assert.equal((await api('/api/auth/me', 'GET', undefined, agentToken)).status, 200);
  });

  it('login-issues-a-fresh-token-each-time', async () => {
    // The agent's password is never changed by the tests above, so this
    // login stays valid regardless of test order.
    const first = await api('/api/auth/login', 'POST', {
      username: 's4agent',
      password: 'AgentPass123',
    });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const second = await api('/api/auth/login', 'POST', {
      username: 's4agent',
      password: 'AgentPass123',
    });
    assert.equal(second.status, 200, JSON.stringify(second.json));
    const token1 = (first.json.results as Record<string, unknown>).token as string;
    const token2 = (second.json.results as Record<string, unknown>).token as string;
    assert.ok(token1 && token2 && token1 !== token2, 'each login mints a fresh token');
    // Both stay valid: rotation mints a new token per login, it does not
    // revoke the user's other devices — that is logout-everywhere's job.
    assert.equal((await api('/api/auth/me', 'GET', undefined, token1)).status, 200);
    assert.equal((await api('/api/auth/me', 'GET', undefined, token2)).status, 200);
  });
});
