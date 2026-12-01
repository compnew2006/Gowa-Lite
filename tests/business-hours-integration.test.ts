import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, it} from 'node:test';

/**
 * Track E1: business hours + auto-reply (spawned server + mock gateway).
 *
 * Inbound messages arrive through the signed webhook (the same path the
 * production gateway uses); the away reply is observed on the mock
 * gateway's /send/message. Delays are real minutes in production, so the
 * suite uses min=max=0 for the fast path and min=max=1 for the
 * no-immediate-reply + cancel + re-arm proof (one ~70s wait, combined
 * into a single test so the suite pays for the minute only once).
 */

const deviceId = 'bh-line';
const deviceJid = '201000000031@s.whatsapp.net';
const otherDeviceId = 'bh-other-line';
const otherDeviceJid = '201000000032@s.whatsapp.net';
const secret = 'business-hours-fixture-secret';
const folder = mkdtempSync(join(tmpdir(), 'gowa-lite-business-hours-'));

const sends: Array<{device: string | undefined; phone: string; message: string}> = [];

let gateway: Server;
let gatewayPort: number;
let app: ChildProcess | null = null;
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

async function startApp(appPort: number, withPasscode = true): Promise<void> {
  app = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      GOWA_SETTINGS_SECRET: 'test-settings-secret-for-spawned-servers',
      PORT: String(appPort),
      // Task 1.6 (S10, decision د) / Task 1.4 (S7, decision و): the
      // passcode is bootstrap-only — the restart spawn must NOT set it,
      // or the boot guard refuses (an active admin already exists).
      ...(withPasscode ? {ADMIN_PASSCODE: 'BusinessHoursFixture123'} : {}),
      GOWA_LITE_DB_PATH: join(folder, 'fixture.db'),
      GOWA_URL: `http://127.0.0.1:${gatewayPort}`,
      GOWA_WEBHOOK_SECRET: secret,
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

function sendMessageWebhook(
  messageId: string,
  chatJid: string,
  senderJid: string,
  options: {body?: string; isFromMe?: boolean; device?: string} = {},
) {
  const payload = JSON.stringify({
    event: 'message',
    device_id: options.device ?? deviceJid,
    payload: {
      id: messageId,
      chat_jid: chatJid,
      sender_jid: senderJid,
      from: senderJid,
      body: options.body ?? 'السلام عليكم، عندكم الكتاب ده؟',
      is_from_me: options.isFromMe ?? false,
      timestamp: new Date().toISOString(),
    },
  });
  const digest = createHmac('sha256', secret).update(payload).digest('hex');
  return fetch(base + '/api/webhooks/gowa', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + digest},
    body: payload,
  });
}

async function waitFor(
  check: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`Timed out waiting for: ${label}`);
}

function awaySendsTo(jid: string) {
  return sends.filter((s) => s.phone === jid && s.message.includes('خارج مواعيد العمل'));
}

// Riyadh-local "now" (the device offset is +180): shift UTC by +3h and
// read the UTC fields of the shifted date.
function riyadhNow(): Date {
  return new Date(Date.now() + 180 * 60_000);
}

function expectedTomorrowLabel(): {tomorrowDow: number; label: string} {
  const now = riyadhNow();
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const tomorrowDow = tomorrow.getUTCDay();
  const weekday = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(tomorrow);
  return {tomorrowDow, label: `${weekday} 8:00 ص`};
}

const businessHoursEndpoint = `/accounts/${deviceId}/business-hours`;

async function putBusinessHours(body: unknown) {
  return api(businessHoursEndpoint, 'PUT', body);
}

before(async () => {
  gateway = createServer(async (req, res) => {
    const pathname = new URL(req.url!, 'http://localhost').pathname;
    if (pathname === '/devices') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          code: 'SUCCESS',
          results: [
            {id: deviceId, jid: deviceJid, state: 'logged_in'},
            {id: otherDeviceId, jid: otherDeviceJid, state: 'logged_in'},
          ],
        }),
      );
      return;
    }
    if (pathname === `/devices/${deviceId}/status` || pathname === `/devices/${otherDeviceId}/status`) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({code: 'SUCCESS', results: {is_logged_in: true}}));
      return;
    }
    if (pathname === '/send/message' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as {phone: string; message: string};
      sends.push({device: req.headers['x-device-id']?.toString(), ...body});
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({code: 'SUCCESS', results: {message_id: 'away-msg-' + sends.length}}));
      return;
    }
    if (/^\/chat\/[^/]+\/messages$/.test(pathname)) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({code: 'SUCCESS', results: {data: [], pagination: {total: 0}}}));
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

  const adminLogin = (await results(
    await api('/auth/login', 'POST', {username: 'admin', password: 'BusinessHoursFixture123'}),
  )) as {token: string; user: {id: number}};
  adminToken = adminLogin.token;

  // Task 1.4 (S7, decision و): the passcode login created this admin
  // with a RANDOM DB password, so the passcode is the only way in —
  // give the admin a known DB password now, so the restart (which must
  // boot WITHOUT the passcode, per the boot guard) can still log in.
  // The password change revokes this very session (Task 1.1, S4), so
  // re-login with the new DB password right away.
  await results(
    await api(`/users/${adminLogin.user.id}`, 'PATCH', {password: 'AdminDbPass123'}),
  );
  adminToken = (
    await results(
      await api('/auth/login', 'POST', {username: 'admin', password: 'AdminDbPass123'}),
    )
  ).token;

  await results(
    await api('/users', 'POST', {
      display_name: 'وكيل عادي',
      username: 'agent.bh',
      password: 'AgentPassword123',
      role: 'agent',
      allowed_device_ids: [deviceId],
    }),
  );
  agentToken = (
    await results(
      await api('/auth/login', 'POST', {username: 'agent.bh', password: 'AgentPassword123'}),
    )
  ).token;
});

after(async () => {
  await stopApp();
  gateway?.closeAllConnections();
  if (gateway) await new Promise<void>((resolve) => gateway.close(() => resolve()));
  rmSync(folder, {recursive: true, force: true});
});

it('returns library defaults for a new device, validates PUT, and blocks agent writes (403) but allows agent reads', async () => {
  const fresh = await results(await api(`/accounts/${otherDeviceId}/business-hours`));
  assert.equal(fresh.enabled, false);
  assert.equal(fresh.utc_offset_min, 180);
  assert.equal(fresh.min_delay_min, 2);
  assert.equal(fresh.max_delay_min, 5);
  assert.equal(fresh.away_messages.length, 1);
  assert.ok(fresh.away_messages[0].includes('{open_time}'));
  assert.equal(fresh.windows.length, 3);
  assert.deepEqual(fresh.windows[0].days, [6, 0, 1, 2, 3, 4]);
  assert.equal(fresh.windows[0].start_time, '08:00');
  assert.equal(fresh.windows[0].end_time, '15:00');
  assert.deepEqual(fresh.windows[2].days, [5]);

  const baseBody = {
    enabled: true,
    utc_offset_min: 180,
    away_messages: ['أهلاً، هنفتح {open_time}'],
    min_delay_min: 2,
    max_delay_min: 5,
    windows: [{days: [6, 0, 1, 2, 3, 4], start_time: '08:00', end_time: '15:00'}],
  };
  // Overlapping windows on the same day.
  assert.equal(
    (
      await putBusinessHours({
        ...baseBody,
        windows: [
          {days: [6], start_time: '08:00', end_time: '12:00'},
          {days: [6], start_time: '11:00', end_time: '13:00'},
        ],
      })
    ).status,
    400,
  );
  // Bad time format, delay bounds, variants.
  assert.equal(
    (await putBusinessHours({...baseBody, windows: [{days: [6], start_time: '25:00', end_time: '26:00'}]})).status,
    400,
  );
  assert.equal((await putBusinessHours({...baseBody, min_delay_min: 5, max_delay_min: 2})).status, 400);
  assert.equal((await putBusinessHours({...baseBody, max_delay_min: 61})).status, 400);
  assert.equal((await putBusinessHours({...baseBody, away_messages: []})).status, 400);
  assert.equal(
    (await putBusinessHours({...baseBody, away_messages: ['a', 'b', 'c', 'd', 'e']})).status,
    400,
  );
  assert.equal((await putBusinessHours({...baseBody, utc_offset_min: 841})).status, 400);

  // Agent can read business-hours settings (Task 1.6, S11 — GET is
  // accounts:read) but cannot modify them.
  assert.equal((await api(businessHoursEndpoint, 'GET', undefined, agentToken)).status, 200);
  assert.equal((await api(businessHoursEndpoint, 'PUT', baseBody, agentToken)).status, 403);

  // A valid PUT round-trips.
  const saved = await results(await putBusinessHours(baseBody));
  assert.equal(saved.enabled, true);
  assert.equal(saved.windows.length, 1);
  assert.equal(saved.away_messages[0], 'أهلاً، هنفتح {open_time}');
});

it('replies once outside hours with the correct next opening, and never in-hours / group / internal / own', async () => {
  const {tomorrowDow, label} = expectedTomorrowLabel();
  await results(
    await putBusinessHours({
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['أهلاً بيك في مكتبة الأركان المثالية، إحنا حاليًا خارج مواعيد العمل، وهنفتح {open_time} وهنرد عليك أول ما نفتح.'],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: [{days: [tomorrowDow], start_time: '08:00', end_time: '09:00'}],
    }),
  );

  const customer = '966500000201@s.whatsapp.net';
  assert.equal((await sendMessageWebhook('bh-in-1', customer, customer)).status, 204);
  await waitFor(() => awaySendsTo(customer).length === 1, 10_000, 'away reply to first customer');
  const first = awaySendsTo(customer)[0];
  assert.equal(first.device, deviceId);
  assert.ok(first.message.includes(label), `expected next opening ${label} in: ${first.message}`);
  assert.ok(!first.message.includes('{open_time}'), 'placeholder must be rendered');

  // The outgoing reply is cached in the chat.
  const msgs = await results(
    await api(`/unified/chats/${deviceId}/${encodeURIComponent(customer)}/messages`),
  );
  assert.ok(
    msgs.data.some(
      (m: {is_from_me: boolean; content: string}) =>
        m.is_from_me && m.content.includes('خارج مواعيد العمل'),
    ),
    'away reply must be cached as an outgoing message',
  );

  // A second message from the same customer inside the 12h cooldown gets no reply.
  assert.equal((await sendMessageWebhook('bh-in-2', customer, customer)).status, 204);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(awaySendsTo(customer).length, 1);

  // In-hours: a window covering the whole of today -> no reply.
  const todayDow = riyadhNow().getUTCDay();
  await results(
    await putBusinessHours({
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['لن تظهر هذه الرسالة'],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: [{days: [todayDow], start_time: '00:00', end_time: '24:00'}],
    }),
  );
  const inHoursCustomer = '966500000202@s.whatsapp.net';
  assert.equal((await sendMessageWebhook('bh-in-3', inHoursCustomer, inHoursCustomer)).status, 204);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(awaySendsTo(inHoursCustomer).length, 0);

  // Back outside hours for the remaining negative cases.
  await results(
    await putBusinessHours({
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['لن تظهر هذه الرسالة'],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: [{days: [tomorrowDow], start_time: '08:00', end_time: '09:00'}],
    }),
  );
  // Group chat.
  const groupJid = '120363999000111222@g.us';
  assert.equal((await sendMessageWebhook('bh-in-4', groupJid, '966500000203@s.whatsapp.net')).status, 204);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(sends.filter((s) => s.phone === groupJid).length, 0);
  // Internal number (the library's other account).
  assert.equal((await sendMessageWebhook('bh-in-5', otherDeviceJid, otherDeviceJid)).status, 204);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(awaySendsTo(otherDeviceJid).length, 0);
  // Own message (is_from_me).
  const ownCustomer = '966500000204@s.whatsapp.net';
  assert.equal(
    (await sendMessageWebhook('bh-in-6', ownCustomer, deviceJid, {isFromMe: true})).status,
    204,
  );
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(awaySendsTo(ownCustomer).length, 0);
});

it('sends no immediate reply while the random delay is pending', async () => {
  const {tomorrowDow} = expectedTomorrowLabel();
  await results(
    await putBusinessHours({
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['رد بعد دقيقة'],
      min_delay_min: 1,
      max_delay_min: 1,
      windows: [{days: [tomorrowDow], start_time: '08:00', end_time: '09:00'}],
    }),
  );
  const customer = '966500000205@s.whatsapp.net';
  const before = sends.length;
  assert.equal((await sendMessageWebhook('bh-in-7', customer, customer)).status, 204);
  // 4s pass with no send: the reply is scheduled, not instant.
  await new Promise((resolve) => setTimeout(resolve, 4000));
  assert.equal(sends.length, before);
});

it('cancels when an agent replies first, and re-arms the surviving pending reply across a restart', async () => {
  const {tomorrowDow, label} = expectedTomorrowLabel();
  await results(
    await putBusinessHours({
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['صيغة أولى {open_time}', 'صيغة ثانية {open_time}'],
      min_delay_min: 1,
      max_delay_min: 1,
      windows: [{days: [tomorrowDow], start_time: '08:00', end_time: '09:00'}],
    }),
  );

  const customerA = '966500000206@s.whatsapp.net';
  const customerB = '966500000207@s.whatsapp.net';
  const startedAt = Date.now();

  // Customer A writes outside hours -> pending reply due in ~60s.
  assert.equal((await sendMessageWebhook('bh-in-8', customerA, customerA)).status, 204);
  // The agent replies to A before the delay elapses.
  const agentSend = await api(
    `/unified/chats/${deviceId}/${encodeURIComponent(customerA)}/send`,
    'POST',
    {message: 'أهلًا، أنا معاك دلوقتي.'},
  );
  assert.ok(agentSend.ok, await agentSend.clone().text());

  // Customer B writes outside hours -> pending reply due in ~60s.
  assert.equal((await sendMessageWebhook('bh-in-9', customerB, customerB)).status, 204);

  // Restart the server: both pendings must survive and re-arm.
  const probe = createServer();
  const appPort = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const restartedBase = `http://127.0.0.1:${appPort}`;
  await stopApp();
  base = restartedBase;
  // Restart WITHOUT the passcode (Task 1.4, S7): the boot guard refuses
  // a production boot with ADMIN_PASSCODE set once an active admin
  // exists. The admin logs in with the DB password set in before().
  await startApp(appPort, false);
  // The pre-restart admin token still works: sessions live in the same DB.
  const statusProbe = await api('/auth/status', 'GET', undefined, adminToken);
  if (statusProbe.status === 401) {
    adminToken = (
      await results(
        await api('/auth/login', 'POST', {username: 'admin', password: 'AdminDbPass123'}),
      )
    ).token;
  } else {
    assert.ok(statusProbe.ok, await statusProbe.clone().text());
  }

  // Wait until both fire times have passed (startedAt + ~70s).
  await waitFor(
    () => Date.now() - startedAt > 70_000,
    80_000,
    'fire window to elapse after restart',
  );
  // Give the re-armed timers a moment to deliver.
  await new Promise((resolve) => setTimeout(resolve, 2000));

  // Test 4's variants do not contain 'خارج مواعيد العمل', so match the
  // variant texts directly (the agent reply to A is a different text).
  const variantSendsTo = (jid: string) =>
    sends.filter((s) => s.phone === jid && s.message.startsWith('صيغة'));
  const toA = variantSendsTo(customerA);
  const toB = variantSendsTo(customerB);
  assert.equal(toA.length, 0, 'agent already replied to A, so no away reply');
  assert.equal(toB.length, 1, 'B must get exactly one away reply after the restart');
  assert.ok(
    toB[0].message === `صيغة أولى ${label}` || toB[0].message === `صيغة ثانية ${label}`,
    `unexpected away text: ${toB[0].message}`,
  );
});
