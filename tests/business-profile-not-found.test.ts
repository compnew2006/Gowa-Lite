import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import {
  BUSINESS_PROFILE_NOT_FOUND_CODE,
  BUSINESS_PROFILE_NOT_FOUND_MESSAGE,
  isBusinessProfileNotFoundCode,
  isMissingBusinessProfileErrorMessage,
} from '../shared/business-profile.ts';

/**
 * Business profile lookup: a personal (non-business) number has no
 * business profile. The gateway reports it as HTTP 500
 * `missing jid in business profile`; Lite must translate exactly that
 * into 404 BUSINESS_PROFILE_NOT_FOUND, while a real gateway failure
 * stays a 502 and a business number still returns 200.
 *
 * Spawned server + mock gateway, following tests/business-hours-integration.test.ts.
 */

const deviceId = '0026';
const deviceJid = '966554840026@s.whatsapp.net';
const personalPhone = '966506292462';
const personalPhoneCaseVariant = '966506292463';
const businessPhone = '966554840026';
const failingPhone = '966500000009';
const adminPasscode = 'BizProfileFixture123';

const folder = mkdtempSync(join(tmpdir(), 'gowa-lite-bizprofile-'));

let gateway: Server;
let gatewayPort: number;
let app: ChildProcess | null = null;
let base: string;
let adminToken: string;

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function api(path: string, method = 'GET', body?: unknown, auth = adminToken) {
  return fetch(base + '/api' + path, {
    method,
    headers: {Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function startApp(appPort: number): Promise<void> {
  app = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      GOWA_SETTINGS_SECRET: 'test-settings-secret-for-spawned-servers',
      PORT: String(appPort),
      ADMIN_PASSCODE: adminPasscode,
      GOWA_LITE_DB_PATH: join(folder, 'fixture.db'),
      GOWA_URL: `http://127.0.0.1:${gatewayPort}`,
      GOWA_WEBHOOK_SECRET: 'bizprofile-fixture-secret',
      BLOCK_PRIVATE_GOWA_URL: 'false',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  app.stderr?.on('data', (chunk) => {
    stderr += chunk;
  });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await fetch(base + '/api/auth/status').then((r) => r.ok).catch(() => false)) return;
    if (attempt === 119) assert.fail(stderr || 'Server did not start');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function stopApp(): Promise<void> {
  if (app && app.exitCode === null) {
    await new Promise<void>((resolve) => {
      app!.once('exit', () => resolve());
      app!.kill('SIGTERM');
    });
  }
  app = null;
}

function lookup(phone: string) {
  return api(`/devices/${deviceId}/user/business-profile?phone=${phone}`);
}

before(async () => {
  gateway = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/devices') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        code: 'SUCCESS',
        results: [{id: deviceId, jid: deviceJid, state: 'logged_in'}],
      }));
      return;
    }
    if (url.pathname === '/app/info') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        code: 'SUCCESS',
        results: {version: 'fixture', os: 'linux', base_path: '/', max_file_size: 1, max_video_size: 1, max_image_size: 1},
      }));
      return;
    }
    if (url.pathname === '/user/business-profile') {
      const phone = url.searchParams.get('phone') ?? '';
      res.setHeader('Content-Type', 'application/json');
      if (phone === personalPhone) {
        res.writeHead(500);
        res.end(JSON.stringify({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'missing jid in business profile',
        }));
        return;
      }
      if (phone === personalPhoneCaseVariant) {
        res.writeHead(500);
        res.end(JSON.stringify({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Missing JID in Business Profile',
        }));
        return;
      }
      if (phone === businessPhone) {
        res.end(JSON.stringify({
          code: 'SUCCESS',
          message: 'ok',
          results: {
            jid: deviceJid,
            email: 'info@example.com',
            address: 'العيينة حي الواحة',
            categories: [{id: '1', name: 'Printing Service'}],
            business_hours_timezone: 'Asia/Riyadh',
            business_hours: [],
          },
        }));
        return;
      }
      // Any other phone: a real gateway failure, not a missing profile.
      res.writeHead(500);
      res.end(JSON.stringify({code: 'INTERNAL_SERVER_ERROR', message: 'upstream exploded'}));
      return;
    }
    res.writeHead(404).end();
  });

  gatewayPort = await listen(gateway);
  const probe = createServer();
  const appPort = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  base = `http://127.0.0.1:${appPort}`;

  await startApp(appPort);

  const login = await api('/auth/login', 'POST', {username: 'admin', password: adminPasscode});
  assert.ok(login.ok, await login.clone().text());
  adminToken = ((await login.json()) as {results: {token: string}}).results.token;
});

after(async () => {
  await stopApp();
  gateway?.closeAllConnections();
  if (gateway) await new Promise<void>((resolve) => gateway.close(() => resolve()));
  rmSync(folder, {recursive: true, force: true});
});

describe('business profile lookup (personal vs business vs gateway failure)', () => {
  it('personal number: gateway 500 missing-jid becomes Lite 404 BUSINESS_PROFILE_NOT_FOUND', async () => {
    const res = await lookup(personalPhone);
    assert.equal(res.status, 404);
    const body = (await res.json()) as {code: string; message: string};
    assert.equal(body.code, BUSINESS_PROFILE_NOT_FOUND_CODE);
    assert.equal(body.message, BUSINESS_PROFILE_NOT_FOUND_MESSAGE);
  });

  it('matches the missing-jid message case-insensitively, still 404', async () => {
    const res = await lookup(personalPhoneCaseVariant);
    assert.equal(res.status, 404);
    const body = (await res.json()) as {code: string};
    assert.equal(body.code, BUSINESS_PROFILE_NOT_FOUND_CODE);
  });

  it('business number: still 200 with the full profile', async () => {
    const res = await lookup(businessPhone);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      code: string;
      results: {jid: string; address: string; categories: Array<{name: string}>};
    };
    assert.equal(body.code, 'SUCCESS');
    assert.equal(body.results.jid, deviceJid);
    assert.equal(body.results.address, 'العيينة حي الواحة');
    assert.deepEqual(body.results.categories.map((c) => c.name), ['Printing Service']);
  });

  it('any other gateway 500 stays a 502, never a 404', async () => {
    const res = await lookup(failingPhone);
    assert.equal(res.status, 502);
    const body = (await res.json()) as {code: string; message: string};
    assert.notEqual(body.code, BUSINESS_PROFILE_NOT_FOUND_CODE);
    assert.equal(body.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(body.message, 'upstream exploded');
  });
});

describe('shared business-profile predicates', () => {
  it('isMissingBusinessProfileErrorMessage matches only the whatsmeow message', () => {
    assert.equal(isMissingBusinessProfileErrorMessage('missing jid in business profile'), true);
    assert.equal(isMissingBusinessProfileErrorMessage('Missing JID in Business Profile'), true);
    assert.equal(
      isMissingBusinessProfileErrorMessage('panic: missing jid in business profile (jid empty)'),
      true,
    );
    assert.equal(isMissingBusinessProfileErrorMessage('upstream exploded'), false);
    assert.equal(isMissingBusinessProfileErrorMessage('missing jid'), false);
    assert.equal(isMissingBusinessProfileErrorMessage(undefined), false);
    assert.equal(isMissingBusinessProfileErrorMessage(null), false);
    assert.equal(isMissingBusinessProfileErrorMessage(500), false);
  });

  it('isBusinessProfileNotFoundCode matches only the 404 code', () => {
    assert.equal(isBusinessProfileNotFoundCode(BUSINESS_PROFILE_NOT_FOUND_CODE), true);
    assert.equal(isBusinessProfileNotFoundCode('INTERNAL_SERVER_ERROR'), false);
    assert.equal(isBusinessProfileNotFoundCode(undefined), false);
  });
});
