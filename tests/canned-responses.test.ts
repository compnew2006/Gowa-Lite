import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, it} from 'node:test';

/**
 * Track A2: canned responses API (spawned server + temp SQLite DB).
 *
 * No server modules are imported here: the app under test runs in its own
 * child process against a temp DB file, exactly like
 * tests/chat-close-rating.test.ts. A mock gateway is started only because
 * server startup reads GOWA_URL; no canned-response request ever calls it.
 */

const folder = mkdtempSync(join(tmpdir(), 'gowa-lite-canned-'));
const adminPasscode = 'CannedFixturePasscode123';
let gateway: Server;
let app: ChildProcess;
let base: string;
let adminToken: string;
let agentToken: string;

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

async function results(response: Response) {
  assert.ok(response.ok, await response.clone().text());
  return (await response.json()).results;
}

before(async () => {
  gateway = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const gatewayPort = await listen(gateway);
  const probe = createServer();
  const appPort = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  base = `http://127.0.0.1:${appPort}`;
  app = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      GOWA_SETTINGS_SECRET: 'test-settings-secret-for-spawned-servers',
      PORT: String(appPort),
      ADMIN_PASSCODE: adminPasscode,
      GOWA_LITE_DB_PATH: join(folder, 'fixture.db'),
      GOWA_URL: `http://127.0.0.1:${gatewayPort}`,
      GOWA_WEBHOOK_SECRET: 'canned-fixture-signing-secret',
      BLOCK_PRIVATE_GOWA_URL: 'false',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let error = '';
  app.stderr?.on('data', (data) => {
    error += data;
  });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await fetch(base + '/api/auth/status').then((res) => res.ok).catch(() => false)) break;
    if (attempt === 119) assert.fail(error || 'Server did not start');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  adminToken = (await results(await api('/auth/login', 'POST', {username: 'admin', password: adminPasscode}))).token;
  await results(
    await api('/users', 'POST', {
      username: 'cannedagent',
      display_name: 'Canned Agent',
      password: 'AgentPass123',
      role: 'agent',
    }),
  );
  agentToken = (
    await results(
      await api('/auth/login', 'POST', {username: 'cannedagent', password: 'AgentPass123'}),
    )
  ).token;
});

after(async () => {
  if (app && app.exitCode === null) {
    await new Promise<void>((resolve) => {
      app.once('exit', () => resolve());
      app.kill('SIGTERM');
    });
  }
  gateway?.closeAllConnections();
  if (gateway) await new Promise<void>((resolve) => gateway.close(() => resolve()));
  rmSync(folder, {recursive: true, force: true});
});

it('starts with an empty canned-responses list for any logged-in user', async () => {
  assert.deepEqual(await results(await api('/canned-responses')), []);
  assert.deepEqual(await results(await api('/canned-responses', 'GET', undefined, agentToken)), []);
  assert.equal((await api('/canned-responses', 'GET', undefined, 'bad-token')).status, 401);
});

it('creates, lists, updates and deletes a canned response as admin', async () => {
  const created = await results(
    await api('/canned-responses', 'POST', {
      title: 'تحية صباحية',
      body: 'صباح الخير، أهلًا بك في مكتبة الأركان المثالية.',
    }),
  );
  assert.equal(typeof created.id, 'number');
  assert.equal(created.title, 'تحية صباحية');
  assert.equal(created.body, 'صباح الخير، أهلًا بك في مكتبة الأركان المثالية.');
  assert.equal(created.created_by, 1);
  assert.ok(typeof created.created_at === 'string' && created.created_at.length > 0);
  assert.ok(typeof created.updated_at === 'string' && created.updated_at.length > 0);

  const listed = await results(await api('/canned-responses'));
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);
  assert.equal(listed[0].body, 'صباح الخير، أهلًا بك في مكتبة الأركان المثالية.');

  const updated = await results(
    await api(`/canned-responses/${created.id}`, 'PUT', {
      body: 'صباح الخير، أهلًا بك في مكتبة الأركان المثالية. كيف أقدر أساعدك؟',
    }),
  );
  assert.equal(updated.id, created.id);
  assert.equal(updated.title, 'تحية صباحية');
  assert.equal(updated.body, 'صباح الخير، أهلًا بك في مكتبة الأركان المثالية. كيف أقدر أساعدك؟');

  assert.equal((await api(`/canned-responses/${created.id + 999}`, 'PUT', {title: 'x'})).status, 404);
  assert.equal((await api(`/canned-responses/${created.id + 999}`, 'DELETE')).status, 404);

  await results(await api(`/canned-responses/${created.id}`, 'DELETE'));
  assert.deepEqual(await results(await api('/canned-responses')), []);
});

it('rejects invalid canned-response bodies with 400', async () => {
  assert.equal((await api('/canned-responses', 'POST', {title: '', body: 'x'})).status, 400);
  assert.equal((await api('/canned-responses', 'POST', {title: 'x'})).status, 400);
  assert.equal((await api('/canned-responses', 'POST', {title: 'x', body: ''})).status, 400);
  assert.equal(
    (await api('/canned-responses', 'POST', {title: 'x'.repeat(101), body: 'y'})).status,
    400,
  );
  assert.equal(
    (await api('/canned-responses', 'POST', {title: 'x', body: 'y'.repeat(4001)})).status,
    400,
  );
  assert.equal((await api('/canned-responses/abc', 'PUT', {title: 'x'})).status, 400);
  const created = await results(
    await api('/canned-responses', 'POST', {title: 'للتحقق', body: 'نص'}),
  );
  assert.equal((await api(`/canned-responses/${created.id}`, 'PUT', {})).status, 400);
  assert.equal((await api(`/canned-responses/${created.id}`, 'PUT', {title: ''})).status, 400);
  await results(await api(`/canned-responses/${created.id}`, 'DELETE'));
});

it('forbids agents from managing canned responses but lets them read', async () => {
  const created = await results(
    await api('/canned-responses', 'POST', {title: 'أسعار', body: 'أسعارنا تبدأ من 10 ريال.'}),
  );
  assert.equal(
    (await api('/canned-responses', 'POST', {title: 'x', body: 'y'}, agentToken)).status,
    403,
  );
  assert.equal(
    (await api(`/canned-responses/${created.id}`, 'PUT', {title: 'z'}, agentToken)).status,
    403,
  );
  assert.equal(
    (await api(`/canned-responses/${created.id}`, 'DELETE', undefined, agentToken)).status,
    403,
  );
  // The agent can still read (and therefore use) the admin-managed response.
  const listed = await results(await api('/canned-responses', 'GET', undefined, agentToken));
  assert.equal(listed.length, 1);
  assert.equal(listed[0].body, 'أسعارنا تبدأ من 10 ريال.');
  await results(await api(`/canned-responses/${created.id}`, 'DELETE'));
});
