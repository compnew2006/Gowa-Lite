import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';

/**
 * Task 1.6 (S9) — the CSRF Origin check must use X-Forwarded-Host only
 * when the proxy is trusted (TRUST_PROXY). An untrusted forwarded host
 * is attacker-controlled: a cross-site request that sets
 * X-Forwarded-Host to its own Origin would pass the check today.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-csrf-host-'));
const dbPath = path.join(tmpDir, 'csrf.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

type ReqHeaders = Record<string, string | string[] | undefined>;

function fakeReq(headers: ReqHeaders): {headers: ReqHeaders} {
  return {headers};
}

describe('csrf-host (S9)', () => {
  let secMod: typeof import('../server/security.ts');
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let cookieToken: string;
  let prevTrustProxy: string | undefined;

  before(async () => {
    secMod = await import('../server/security.ts');
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const authMiddleware = await import('../server/middleware/auth.ts');

    const admin = dbMod.createUser({
      username: 'csrfadmin',
      display_name: 'CSRF Admin',
      role: 'admin',
      password: 'password-123',
    });
    cookieToken = dbMod.createSession(admin.id);

    const app = express();
    app.use(express.json());
    // A minimal cookie-mutating route behind requireAuth — the wiring
    // proof that TRUST_PROXY reaches the CSRF check.
    app.post('/api/test-mutate', authMiddleware.requireAuth, (_req, res) => {
      res.json({code: 'SUCCESS', message: 'ok'});
    });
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
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  beforeEach(() => {
    prevTrustProxy = process.env.TRUST_PROXY;
  });

  afterEach(() => {
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
  });

  it('forged-forwarded-host-rejected-when-proxy-untrusted', () => {
    const req = fakeReq({
      origin: 'https://evil.example',
      host: 'app.example',
      'x-forwarded-host': 'evil.example',
    });
    assert.equal(secMod.isSafeCookieMutationRequest(req as never), false);
    assert.equal(
      secMod.isSafeCookieMutationRequest(req as never, {trustProxy: false}),
      false,
    );
  });

  it('forwarded-host-honored-when-proxy-trusted', () => {
    const req = fakeReq({
      origin: 'https://evil.example',
      host: 'app.example',
      'x-forwarded-host': 'evil.example',
    });
    assert.equal(
      secMod.isSafeCookieMutationRequest(req as never, {trustProxy: true}),
      true,
    );
  });

  it('same-origin-host-passes-without-proxy', () => {
    const req = fakeReq({
      origin: 'https://app.example',
      host: 'app.example',
    });
    assert.equal(secMod.isSafeCookieMutationRequest(req as never), true);
  });

  it('x-requested-with-still-passes', () => {
    // Kept branch (spec mitigation): a simple cross-site request cannot
    // set this header without a preflight that fails with no CORS.
    const req = fakeReq({'x-requested-with': 'XMLHttpRequest'});
    assert.equal(secMod.isSafeCookieMutationRequest(req as never), true);
  });

  it('cross-origin-without-forwarded-host-rejected', () => {
    const req = fakeReq({
      origin: 'https://evil.example',
      host: 'app.example',
    });
    assert.equal(secMod.isSafeCookieMutationRequest(req as never), false);
  });

  it('require-auth-uses-trust-proxy-env', async () => {
    const headers: Record<string, string> = {
      Cookie: `${secMod.SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: 'https://evil.example',
      Host: 'app.example',
      'X-Forwarded-Host': 'evil.example',
      'Content-Type': 'application/json',
    };
    delete process.env.TRUST_PROXY;
    const untrusted = await fetch(`${base}/api/test-mutate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(untrusted.status, 403, await untrusted.text());

    process.env.TRUST_PROXY = 'true';
    const trusted = await fetch(`${base}/api/test-mutate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(trusted.status, 200, await trusted.text());
  });
});
