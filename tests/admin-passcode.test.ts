import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';

/**
 * Task 1.4 (S7, decision و) — ADMIN_PASSCODE is a first-admin bootstrap
 * credential only: the passcode login works while NO active admin
 * exists, and is dead the moment one does. Production boot refuses
 * while the passcode stays set with an active admin; development only
 * warns. Every passcode use while allowed logs a warning.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 *
 * The login tests run in declaration order on ONE temp DB on purpose:
 * bootstrap (no admins) -> dead (an admin exists) -> DB-password login
 * -> passcode works again once every admin is deactivated.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-admin-passcode-'));
const dbPath = path.join(tmpDir, 'passcode.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const PASSCODE = '123456';

describe('admin-passcode (S7)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let prevNodeEnv: string | undefined;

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

  function captureWarnings<T>(run: () => Promise<T>): Promise<{result: T; warnings: string[]}> {
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    };
    return run().then(
      (result) => {
        console.warn = originalWarn;
        return {result, warnings};
      },
      (err) => {
        console.warn = originalWarn;
        throw err;
      },
    );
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

  beforeEach(() => {
    prevNodeEnv = process.env.NODE_ENV;
  });

  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it('bootstrap-still-works-with-zero-active-admins', async () => {
    assert.equal(dbMod.countActiveAdmins(), 0);
    const {result, warnings} = await captureWarnings(() =>
      login('admin', PASSCODE),
    );
    assert.equal(result.status, 200, JSON.stringify(result.json));
    const user = (result.json.results as Record<string, unknown>).user as Record<string, unknown>;
    assert.equal(user.username, 'admin');
    assert.equal(dbMod.countActiveAdmins(), 1);
    // Every passcode use while allowed is warned about (decision و).
    assert.ok(
      warnings.some((w) => w.includes('ADMIN_PASSCODE')),
      `expected an ADMIN_PASSCODE warning, got: ${JSON.stringify(warnings)}`,
    );
  });

  it('passcode-dead-after-first-active-admin', async () => {
    assert.equal(dbMod.countActiveAdmins(), 1);
    const res = await login('admin', PASSCODE);
    assert.equal(res.status, 401, JSON.stringify(res.json));
    assert.equal(res.json.code, 'INVALID_CREDENTIALS');
  });

  it('db-password-login-still-works', async () => {
    const admin2 = await dbMod.createUserAsync({
      username: 'admin2',
      display_name: 'Admin Two',
      role: 'admin',
      password: 'DbPass123',
    });
    assert.ok(admin2.id > 0);
    const res = await login('admin2', 'DbPass123');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    // The passcode is still dead for the other admin too.
    const passcodeRes = await login('admin', PASSCODE);
    assert.equal(passcodeRes.status, 401);
  });

  it('passcode-works-again-when-no-active-admin', async () => {
    for (const user of dbMod.listUsers()) {
      await dbMod.updateUserAsync(user.id, {is_active: false});
    }
    assert.equal(dbMod.countActiveAdmins(), 0);
    const res = await login('admin', PASSCODE);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });

  it('boot-guard-refuses-production-with-passcode-and-active-admin', async () => {
    const guards = await import('../server/boot-guards.ts');
    // Re-activate one admin for this check.
    const users = dbMod.listUsers();
    await dbMod.updateUserAsync(users[0].id, {is_active: true});
    assert.ok(dbMod.countActiveAdmins() >= 1);
    process.env.NODE_ENV = 'production';
    assert.throws(() => guards.assertPasscodeBootstrapSafe(), /ADMIN_PASSCODE/);
  });

  it('boot-guard-warns-in-development', async () => {
    const guards = await import('../server/boot-guards.ts');
    process.env.NODE_ENV = 'development';
    const {warnings} = await captureWarnings(() =>
      Promise.resolve(guards.assertPasscodeBootstrapSafe()),
    );
    assert.ok(
      warnings.some((w) => w.includes('ADMIN_PASSCODE')),
      `expected a dev ADMIN_PASSCODE warning, got: ${JSON.stringify(warnings)}`,
    );
  });

  it('boot-guard-allows-production-when-no-active-admin', async () => {
    const guards = await import('../server/boot-guards.ts');
    for (const user of dbMod.listUsers()) {
      await dbMod.updateUserAsync(user.id, {is_active: false});
    }
    assert.equal(dbMod.countActiveAdmins(), 0);
    process.env.NODE_ENV = 'production';
    guards.assertPasscodeBootstrapSafe();
  });

  it('boot-guard-allows-production-when-passcode-unset', async () => {
    const guards = await import('../server/boot-guards.ts');
    const users = dbMod.listUsers();
    await dbMod.updateUserAsync(users[0].id, {is_active: true});
    assert.ok(dbMod.countActiveAdmins() >= 1);
    delete process.env.ADMIN_PASSCODE;
    process.env.NODE_ENV = 'production';
    guards.assertPasscodeBootstrapSafe();
    process.env.ADMIN_PASSCODE = PASSCODE;
  });
});
