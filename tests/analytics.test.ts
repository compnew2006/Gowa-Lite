import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, it} from 'node:test';

/**
 * Track D1: analytics API (spawned server + temp SQLite DB).
 *
 * No server modules are imported here: the app under test runs in its own
 * child process against a temp DB file, exactly like
 * tests/canned-responses.test.ts. A mock gateway is started only because
 * server startup reads GOWA_URL; no analytics request ever calls it.
 * Aggregation rows are seeded by direct SQLite inserts into the fixture
 * file — there is no HTTP API that creates chats or messages.
 */

const folder = mkdtempSync(join(tmpdir(), 'gowa-lite-analytics-'));
const adminPasscode = 'AnalyticsFixturePasscode123';
let gateway: Server;
let app: ChildProcess;
let base: string;
let adminToken: string;
let agentToken: string;
let agentId: number;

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

/** Start of the current Riyadh day (the dashboard's "today"), as epoch ms. */
function riyadhDayStartMs(): {day: string; startMs: number} {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return {day, startMs: Date.parse(`${day}T00:00:00+03:00`)};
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
      GOWA_WEBHOOK_SECRET: 'analytics-fixture-signing-secret',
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
  const created = await results(
    await api('/users', 'POST', {
      username: 'analyticsagent',
      display_name: 'Analytics Agent',
      password: 'AgentPass123',
      role: 'agent',
    }),
  );
  agentId = created.id;
  agentToken = (
    await results(
      await api('/auth/login', 'POST', {username: 'analyticsagent', password: 'AgentPass123'}),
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

it('returns zeros on an empty database, with the agent listed at zero', async () => {
  const {day} = riyadhDayStartMs();
  assert.deepEqual(await results(await api('/analytics/overview')), {
    day,
    openChats: 0,
    waitingChats: 0,
    closedToday: 0,
    messagesReceivedToday: 0,
    messagesSentToday: 0,
  });
  assert.deepEqual(await results(await api('/analytics/agents')), [
    {
      userId: agentId,
      username: 'analyticsagent',
      displayName: 'Analytics Agent',
      assignedNow: 0,
      closedToday: 0,
    },
  ]);
});

it('rejects unauthenticated requests and forbids agents', async () => {
  assert.equal((await api('/analytics/overview', 'GET', undefined, 'bad-token')).status, 401);
  assert.equal((await api('/analytics/agents', 'GET', undefined, 'bad-token')).status, 401);
  assert.equal((await api('/analytics/overview', 'GET', undefined, agentToken)).status, 403);
  assert.equal((await api('/analytics/agents', 'GET', undefined, agentToken)).status, 403);
});

it('counts seeded chats, closes and messages for the current Riyadh day', async () => {
  const {day, startMs} = riyadhDayStartMs();
  const today = startMs + 2 * 60 * 60 * 1000;
  const yesterday = startMs - 60 * 60 * 1000;
  const seed = new DatabaseSync(join(folder, 'fixture.db'));
  try {
    // Task 3.2 (D5): this fixture seeds legacy ''-scoped rows directly
    // (the analytics reads resolve them), which the connection FK now
    // refuses — seed with enforcement off, exactly as a pre-FK DB looks.
    seed.exec('PRAGMA foreign_keys = OFF');
    seed
      .prepare(
        `INSERT INTO chat_assignments
           (device_id, chat_jid, status, assigned_user_id, cached_title, last_activity_ms, updated_at)
         VALUES ('dev-1', ?, ?, ?, '', 0, 0)`,
      )
      .run('a@s.whatsapp.net', 'open', agentId);
    seed
      .prepare(
        `INSERT INTO chat_assignments
           (device_id, chat_jid, status, assigned_user_id, cached_title, last_activity_ms, updated_at)
         VALUES ('dev-1', 'd@s.whatsapp.net', 'pending', NULL, '', 0, 0)`,
      )
      .run();
    seed
      .prepare(
        `INSERT INTO chat_lifecycle_events
           (device_id, chat_jid, event_type, actor_user_id, actor_name, created_at, created_at_ms)
         VALUES ('dev-1', 'f@s.whatsapp.net', 'closed', ?, 'Analytics Agent', '2026-11-29T10:00:00.000Z', ?)`,
      )
      .run(agentId, today);
    const insertMessage = seed.prepare(
      `INSERT INTO cached_messages
         (device_id, chat_jid, id, seq, sender_jid, content, timestamp_ms, is_from_me, is_revoked, cached_at, updated_at)
       VALUES ('dev-1', 'a@s.whatsapp.net', ?, ?, '', '', ?, ?, 0, 0, 0)`,
    );
    insertMessage.run('m1', 1, today, 0);
    insertMessage.run('m2', 2, today, 0);
    insertMessage.run('m3', 3, today, 1);
    insertMessage.run('m4', 4, yesterday, 0);
    seed.exec('PRAGMA foreign_keys = ON');
  } finally {
    seed.close();
  }

  assert.deepEqual(await results(await api('/analytics/overview')), {
    day,
    openChats: 1,
    waitingChats: 1,
    closedToday: 1,
    messagesReceivedToday: 2,
    messagesSentToday: 1,
  });
  assert.deepEqual(await results(await api('/analytics/agents')), [
    {
      userId: agentId,
      username: 'analyticsagent',
      displayName: 'Analytics Agent',
      assignedNow: 1,
      closedToday: 1,
    },
  ]);
});
