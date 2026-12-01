import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, afterEach, beforeEach, describe, it} from 'node:test';

/**
 * Task 1.6 (S10, decision د) — GOWA_SETTINGS_SECRET is enforced from
 * the environment in production: boot fails loudly when it is absent.
 * The .key file key remains for development only.
 *
 * Written RED before the fix. Only node/test modules are imported
 * statically; the guard is imported dynamically inside each unit test
 * (the module exists since task 1.4, the S10 function does not yet).
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-settings-secret-'));
const worktree = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function captureWarnings<T>(run: () => T): {result: T; warnings: string[]} {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '));
  };
  try {
    const result = run();
    return {result, warnings};
  } finally {
    console.warn = originalWarn;
  }
}

describe('settings-secret (S10)', () => {
  let prevNodeEnv: string | undefined;
  let prevSecret: string | undefined;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    prevNodeEnv = process.env.NODE_ENV;
    prevSecret = process.env.GOWA_SETTINGS_SECRET;
  });

  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevSecret === undefined) delete process.env.GOWA_SETTINGS_SECRET;
    else process.env.GOWA_SETTINGS_SECRET = prevSecret;
  });

  after(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('production-boot-fails-without-env-secret', async () => {
    const guards = await import('../server/boot-guards.ts');
    const fn = (
      guards as unknown as {assertSettingsSecretConfigured: () => void}
    ).assertSettingsSecretConfigured;
    process.env.NODE_ENV = 'production';
    delete process.env.GOWA_SETTINGS_SECRET;
    assert.throws(() => fn(), /GOWA_SETTINGS_SECRET/);
  });

  it('production-boot-passes-with-env-secret', async () => {
    const guards = await import('../server/boot-guards.ts');
    const fn = (
      guards as unknown as {assertSettingsSecretConfigured: () => void}
    ).assertSettingsSecretConfigured;
    process.env.NODE_ENV = 'production';
    process.env.GOWA_SETTINGS_SECRET = 'test-secret-for-boot';
    fn();
  });

  it('development-warns-without-env-secret', async () => {
    const guards = await import('../server/boot-guards.ts');
    process.env.NODE_ENV = 'development';
    delete process.env.GOWA_SETTINGS_SECRET;
    const fn = (
      guards as unknown as {assertSettingsSecretConfigured: () => void}
    ).assertSettingsSecretConfigured;
    const {warnings} = captureWarnings(() => fn());
    assert.ok(
      warnings.some((w) => w.includes('GOWA_SETTINGS_SECRET')),
      `expected a GOWA_SETTINGS_SECRET warning, got: ${JSON.stringify(warnings)}`,
    );
  });

  it('server-refuses-production-boot-without-env-secret', async () => {
    const port = await freePort();
    const dbPath = path.join(tmpDir, 'no-secret.db');
    const child = spawn(process.execPath, ['server.ts'], {
      cwd: worktree,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        GOWA_LITE_DB_PATH: dbPath,
        GOWA_SETTINGS_SECRET: undefined,
        ADMIN_PASSCODE: undefined,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    children.push(child);
    let stderr = '';
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString('utf8');
    });
    const exitCode = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 20_000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.notEqual(exitCode, null, 'server should have exited (refused to boot)');
    assert.notEqual(exitCode, 0, `server should exit non-zero, got ${exitCode}; stderr: ${stderr}`);
    assert.match(stderr, /GOWA_SETTINGS_SECRET/);
  });

  it('server-boots-in-production-with-env-secret', async () => {
    const port = await freePort();
    const dbPath = path.join(tmpDir, 'with-secret.db');
    const child = spawn(process.execPath, ['server.ts'], {
      cwd: worktree,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        GOWA_LITE_DB_PATH: dbPath,
        GOWA_SETTINGS_SECRET: 'test-secret-for-boot',
        ADMIN_PASSCODE: undefined,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    children.push(child);
    let stderr = '';
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString('utf8');
    });
    try {
      let ready = false;
      for (let attempt = 0; attempt < 120; attempt++) {
        if (child.exitCode !== null) break;
        ready = await fetch(`http://127.0.0.1:${port}/api/auth/status`)
          .then((res) => res.ok)
          .catch(() => false);
        if (ready) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.ok(ready, `server did not boot; stderr: ${stderr}`);
    } finally {
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
          setTimeout(() => resolve(), 5_000);
        });
      }
    }
  });
});
