import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Review fix 5 (Low) — the ADMIN_PASSCODE bootstrap branch must match
 * an ADMIN-role user, not just any user literally named `admin`. A
 * plain agent named `admin` must never receive a passcode session (and
 * an inactive one must not be reactivated by the passcode either).
 *
 * Written RED before the fix. Own temp DB (the ordered tests in
 * admin-passcode.test.ts share one DB, so this case lives here).
 * Only node/express/test modules are imported statically; server
 * modules are imported dynamically in before(), AFTER
 * GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-passcode-role-'));
const dbPath = path.join(tmpDir, 'passcode-role.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const PASSCODE = '123456';

describe('admin-passcode role check (review fix 5)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;

  async function login(
    username: string,
    password: string,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({username, password}),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  before(async () => {
    process.env.ADMIN_PASSCODE = PASSCODE;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const authRoutes = await import('../server/routes/auth.ts');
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
    await new Promise<void>((resolve) => {
      httpServer?.close(() => resolve());
    });
    dbMod?.closeDatabaseSafely();
    delete process.env.ADMIN_PASSCODE;
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('agent named Admin (capital A) gets no passcode session on admin login', async () => {
    // Case-insensitive username collision: the schema stores `username`
    // UNIQUE COLLATE NOCASE and createUser keeps the spelling as given,
    // so an agent stored as `Admin` owns the `admin` name. The passcode
    // guard must answer 401 BEFORE any create attempt — the old
    // case-sensitive match missed the row and createUserAsync threw a
    // 500 SQLITE_CONSTRAINT instead, a distinguishing oracle for the
    // differently-cased account. Written RED before the fix.
    const agent = dbMod.createUser({
      username: 'Admin',
      display_name: 'Agent Admin Capital',
      role: 'agent',
      password: 'AgentPass123',
    });
    assert.equal(dbMod.countActiveAdmins(), 0);
    const res = await login('admin', PASSCODE);
    assert.equal(res.status, 401, JSON.stringify(res.json));
    assert.equal(res.json.code, 'INVALID_CREDENTIALS');
    assert.equal(res.json.results, undefined, 'no token must be issued');
    // The agent row is untouched: still an agent, still active, still
    // spelled `Admin`, and still no active admin in the system.
    const after = dbMod.getUserById(agent.id)!;
    assert.equal(after.username, 'Admin');
    assert.equal(after.role_slug, 'agent');
    assert.equal(after.is_active, true);
    assert.equal(dbMod.countActiveAdmins(), 0);
    // And the agent's own DB password still works (passcode did not
    // hijack the account).
    const dbLogin = await login('Admin', 'AgentPass123');
    assert.equal(dbLogin.status, 200, JSON.stringify(dbLogin.json));
    // Free the NOCASE-colliding name: the tests below create the
    // lowercase `admin` agent in this same DB.
    assert.equal(dbMod.deleteUser(agent.id), true);
  });

  it('ordinary agent literally named admin gets no passcode session', async () => {
    const agent = dbMod.createUser({
      username: 'admin',
      display_name: 'Agent Admin',
      role: 'agent',
      password: 'AgentPass123',
    });
    assert.equal(dbMod.countActiveAdmins(), 0);
    const res = await login('admin', PASSCODE);
    assert.equal(res.status, 401, JSON.stringify(res.json));
    assert.equal(res.json.code, 'INVALID_CREDENTIALS');
    assert.equal(res.json.results, undefined, 'no token must be issued');
    // The agent row is untouched: still an agent, still active, and
    // still no active admin in the system.
    const after = dbMod.getUserById(agent.id)!;
    assert.equal(after.role_slug, 'agent');
    assert.equal(after.is_active, true);
    assert.equal(dbMod.countActiveAdmins(), 0);
    // And the agent's own DB password still works (passcode did not
    // hijack the account).
    const dbLogin = await login('admin', 'AgentPass123');
    assert.equal(dbLogin.status, 200, JSON.stringify(dbLogin.json));
  });

  it('inactive ordinary agent named admin is not reactivated by the passcode', async () => {
    const agent = dbMod.getUserById(
      dbMod.listUsers().find((u) => u.username === 'admin')!.id,
    )!;
    await dbMod.updateUserAsync(agent.id, {is_active: false});
    assert.equal(dbMod.countActiveAdmins(), 0);
    const res = await login('admin', PASSCODE);
    assert.equal(res.status, 401, JSON.stringify(res.json));
    const after = dbMod.getUserById(agent.id)!;
    assert.equal(after.is_active, false, 'passcode must not reactivate a non-admin user');
    assert.equal(after.role_slug, 'agent');
    assert.equal(dbMod.countActiveAdmins(), 0);
  });
});
