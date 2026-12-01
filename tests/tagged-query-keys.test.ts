import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Task 2.7 (U13) — bare device ids in the account / groups / statuses /
 * media surfaces. The same device id on two gateways must be addressed
 * by its (connection, device) pair everywhere:
 *
 * - GET /api/misc/statuses gets the U2 treatment (scoped RBAC on the
 *   filter, devices from every connection, tagged accounts).
 * - GET /api/devices/:deviceId/groups/info|participants|
 *   participant-requests|invite-link must accept `connection_id` and
 *   fetch from that gateway — without it a duplicated device is
 *   ambiguous (400) instead of silently served from the wrong gateway.
 * - GET /unified/assignable-agents and /unified/media/download must
 *   accept `connection_id` (the lifecycle route already does; the
 *   media routes resolve without it).
 * - Review fix (2.7 residues): the account panels read the same
 *   duplicated device through five more routes — privacy, business
 *   hours, close ratings, daily reset, call auto-reject. Each must
 *   accept `connection_id` and answer from that gateway's pair, and a
 *   bare request for a duplicated device must fail closed (404/400),
 *   never silently serve the other gateway. Close ratings was the
 *   bare one: its route never read `connection_id` at all, so a bare
 *   request returned 200 on a duplicated device.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-tagged-keys-'));
const dbPath = path.join(tmpDir, 'tagged-keys.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const GROUP_JID = '120363000000000001@g.us';

describe('tagged-query-keys (U13)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let pair: MockGowaPair;
  let connAId: string;
  let connBId: string;
  let adminToken: string;
  let managerBToken: string;

  async function api(
    pathName: string,
    token: string,
    method = 'GET',
    body?: Record<string, unknown>,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? {'Content-Type': 'application/json'} : {}),
      },
      ...(body ? {body: JSON.stringify(body)} : {}),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function results(json: Record<string, unknown>): Record<string, unknown> {
    return json.results as Record<string, unknown>;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const groupRoutes = await import('../server/routes/groups.ts');
    const miscRoutes = await import('../server/routes/misc.ts');
    const lifecycleRoutes = await import('../server/routes/chat-lifecycle.ts');
    const inboxMedia = await import('../server/routes/inbox-media.ts');
    const accountRoutes = await import('../server/routes/account.ts');
    const businessHoursRoutes = await import('../server/routes/business-hours.ts');

    const admin = dbMod.createUser({
      username: 'taggedkeysadmin',
      display_name: 'Tagged Keys Admin',
      role: 'admin',
      password: 'AdminPass123',
    });
    adminToken = dbMod.createSession(admin.id);

    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    // d1 is known on BOTH connections — the collision case.
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    // Restricted manager holding ONLY the (B, d1) pair.
    const managerRole = dbMod.getRoleBySlug('manager');
    assert.ok(managerRole, 'manager role must exist');
    const managerB = dbMod.createUser({
      username: 'taggedkeysmanagerB',
      display_name: 'Tagged Keys Manager B',
      role_id: managerRole.id,
      password: 'ManagerPass123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    managerBToken = dbMod.createSession(managerB.id);
    // An assignable agent, so /unified/assignable-agents has a row.
    dbMod.createUser({
      username: 'taggedkeysagent',
      display_name: 'Tagged Keys Agent',
      role: 'agent',
      password: 'AgentPass123',
      allowed_device_ids: [`${connBId}::d1`],
    });

    const bridgeStub = {
      broadcast: () => {},
      sendToUser: () => {},
      getDeviceOwnJid: () => '',
      listUpstreamConnections: () => [],
      resetAndReconnect: () => {},
      resetConnection: (_id: string) => {},
    };
    const app = express();
    app.use(express.json());
    app.use(groupRoutes.registerGroupRoutes());
    app.use(miscRoutes.registerMiscRoutes());
    app.use(lifecycleRoutes.registerChatLifecycleRoutes(bridgeStub as never));
    inboxMedia.registerInboxMediaRoutes(app);
    app.use(accountRoutes.registerAccountRoutes());
    app.use(businessHoursRoutes.registerBusinessHoursRoutes());
    httpServer = app.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      httpServer.once('listening', () =>
        resolve((httpServer.address() as AddressInfo).port),
      );
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('misc/statuses: a restricted manager filtering by his own pair gets 200, not a false 403', async () => {
    const {status, json} = await api(
      `/api/misc/statuses?deviceIds=${encodeURIComponent(`${connBId}::d1`)}`,
      managerBToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
  });

  it('misc/statuses: a restricted manager filtering by a pair he does not hold gets 403', async () => {
    const {status} = await api(
      `/api/misc/statuses?deviceIds=${encodeURIComponent(`${connAId}::d1`)}`,
      managerBToken,
    );
    assert.equal(status, 403);
  });

  it('misc/statuses: the accounts list covers every connection, tagged per connection', async () => {
    const {status, json} = await api('/api/misc/statuses', adminToken);
    assert.equal(status, 200, JSON.stringify(json));
    const accounts = (results(json).accounts ?? []) as Array<Record<string, unknown>>;
    const d1Accounts = accounts.filter((a) => a.id === 'd1');
    assert.equal(d1Accounts.length, 2, 'd1 must appear once per connection');
    assert.deepEqual(
      d1Accounts.map((a) => a.connection_id as string).sort(),
      [connAId, connBId].sort(),
    );
  });

  it('group-info: connection_id=B fetches the group from gateway B', async () => {
    const {status, json} = await api(
      `/api/devices/d1/groups/info?group_id=${encodeURIComponent(GROUP_JID)}&connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(results(json).Name, 'Group on gateway-b');
  });

  it('group-info: no connection for a duplicated device is 404, not a silent guess', async () => {
    const {status, json} = await api(
      `/api/devices/d1/groups/info?group_id=${encodeURIComponent(GROUP_JID)}`,
      adminToken,
    );
    assert.equal(status, 404, JSON.stringify(json));
    assert.equal(json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });

  it('group-participants: connection_id=A fetches the participants from gateway A', async () => {
    const {status, json} = await api(
      `/api/devices/d1/groups/participants?group_id=${encodeURIComponent(GROUP_JID)}&connection_id=${encodeURIComponent(connAId)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    const participants = (results(json).participants ?? []) as Array<Record<string, unknown>>;
    assert.equal(participants[0]?.name, 'Member on gateway-a');
  });

  it('group-participant-requests: connection_id=B fetches the requests from gateway B', async () => {
    const {status, json} = await api(
      `/api/devices/d1/groups/participant-requests?group_id=${encodeURIComponent(GROUP_JID)}&connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.ok(JSON.stringify(json).includes('gateway-b'), JSON.stringify(json));
  });

  it('group-invite-link: connection_id=B returns the B invite link', async () => {
    const {status, json} = await api(
      `/api/devices/d1/groups/invite-link?group_id=${encodeURIComponent(GROUP_JID)}&connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    // The mock pair tags its B gateway 'conn-b' in the invite link.
    assert.ok(
      String(results(json).invite_link ?? '').includes('invite-conn-b'),
      JSON.stringify(json),
    );
  });

  it('assignable-agents: a restricted manager naming his own connection gets 200', async () => {
    const {status, json} = await api(
      `/api/unified/assignable-agents?deviceId=d1&connection_id=${encodeURIComponent(connBId)}`,
      managerBToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    const agents = (json.results ?? []) as Array<Record<string, unknown>>;
    assert.ok(agents.some((a) => a.username === 'taggedkeysagent'), JSON.stringify(json));
  });

  it('assignable-agents: a restricted manager naming the other connection gets 403', async () => {
    const {status} = await api(
      `/api/unified/assignable-agents?deviceId=d1&connection_id=${encodeURIComponent(connAId)}`,
      managerBToken,
    );
    assert.equal(status, 403);
  });

  it('media download: no connection for a duplicated device is 400 DEVICE_CONNECTION_AMBIGUOUS', async () => {
    const {status, json} = await api(
      `/api/unified/media/download?deviceId=d1&messageId=m1&phone=${encodeURIComponent('201000000001@s.whatsapp.net')}`,
      adminToken,
    );
    assert.equal(status, 400, JSON.stringify(json));
    assert.equal(json.code, 'DEVICE_CONNECTION_AMBIGUOUS');
  });

  it('media download: naming the connection passes the resolution gate', async () => {
    const {status, json} = await api(
      `/api/unified/media/download?deviceId=d1&messageId=m1&phone=${encodeURIComponent('201000000001@s.whatsapp.net')}&connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.notEqual(json.code, 'DEVICE_CONNECTION_UNKNOWN', JSON.stringify(json));
    assert.notEqual(json.code, 'DEVICE_CONNECTION_AMBIGUOUS', JSON.stringify(json));
    assert.ok(status === 200 || status === 404, `unexpected status ${status}: ${JSON.stringify(json)}`);
  });

  it('account-privacy: connection_id=B fetches privacy from gateway B', async () => {
    const {status, json} = await api(
      `/api/devices/d1/user/privacy?connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(results(json).gateway, 'conn-b', JSON.stringify(json));
  });

  it('account-privacy: no connection for a duplicated device is 404, not a silent guess', async () => {
    const {status, json} = await api('/api/devices/d1/user/privacy', adminToken);
    assert.equal(status, 404, JSON.stringify(json));
    assert.equal(json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });

  it('account-privacy: a restricted manager naming the other connection gets 404', async () => {
    const {status, json} = await api(
      `/api/devices/d1/user/privacy?connection_id=${encodeURIComponent(connAId)}`,
      managerBToken,
    );
    assert.equal(status, 404, JSON.stringify(json));
    assert.equal(json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });

  it('business-hours: A and B keep different hours, and a bare read is 400', async () => {
    const payload = (enabled: boolean): Record<string, unknown> => ({
      enabled,
      utc_offset_min: 180,
      away_messages: ['away'],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: [{days: [6, 0, 1, 2, 3, 4], start_time: '08:00', end_time: '15:00'}],
    });
    const putA = await api('/api/accounts/d1/business-hours', adminToken, 'PUT', {
      ...payload(true),
      connection_id: connAId,
    });
    assert.equal(putA.status, 200, JSON.stringify(putA.json));
    const putB = await api('/api/accounts/d1/business-hours', adminToken, 'PUT', {
      ...payload(false),
      connection_id: connBId,
    });
    assert.equal(putB.status, 200, JSON.stringify(putB.json));
    const getA = await api(
      `/api/accounts/d1/business-hours?connection_id=${encodeURIComponent(connAId)}`,
      adminToken,
    );
    assert.equal(getA.status, 200, JSON.stringify(getA.json));
    assert.equal(results(getA.json).enabled, true, JSON.stringify(getA.json));
    const getB = await api(
      `/api/accounts/d1/business-hours?connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(getB.status, 200, JSON.stringify(getB.json));
    assert.equal(results(getB.json).enabled, false, JSON.stringify(getB.json));
    const bare = await api('/api/accounts/d1/business-hours', adminToken);
    assert.equal(bare.status, 400, JSON.stringify(bare.json));
    assert.equal(bare.json.code, 'DEVICE_CONNECTION_AMBIGUOUS');
  });

  it('close-ratings: naming the connection is 200, a bare read on a duplicated device is 404', async () => {
    const named = await api(
      `/api/devices/d1/close-ratings?connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(named.status, 200, JSON.stringify(named.json));
    const bare = await api('/api/devices/d1/close-ratings', adminToken);
    assert.equal(bare.status, 404, JSON.stringify(bare.json));
    assert.equal(bare.json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });

  it('daily-reset: naming the connection is 200, a bare read on a duplicated device is 404', async () => {
    const named = await api(
      `/api/devices/d1/daily-reset?connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(named.status, 200, JSON.stringify(named.json));
    const bare = await api('/api/devices/d1/daily-reset', adminToken);
    assert.equal(bare.status, 404, JSON.stringify(bare.json));
    assert.equal(bare.json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });

  it('call-auto-reject: naming the connection is 200, a bare read on a duplicated device is 404', async () => {
    const named = await api(
      `/api/devices/d1/call/auto-reject?connection_id=${encodeURIComponent(connBId)}`,
      adminToken,
    );
    assert.equal(named.status, 200, JSON.stringify(named.json));
    const bare = await api('/api/devices/d1/call/auto-reject', adminToken);
    assert.equal(bare.status, 404, JSON.stringify(bare.json));
    assert.equal(bare.json.code, 'DEVICE_CONNECTION_UNKNOWN');
  });
});

/**
 * Review fix 4 — the 2.7 grep sweep the plan required ("the 2.7 test
 * sweeps every remaining bare key with grep and fails when one exists").
 * The original test was a server integration test with no sweep, which
 * is how the 2.6 roots and the 2.7 residues leaked.
 *
 * A line is a violation when it puts TRANSITIONAL_CONNECTION_ID in a
 * queryKey position (queryKey / invalidateQueries / setQueryData /
 * removeQueries) with NO tagged fallback (`?? TRANSITIONAL...` — a key
 * that uses the real connection whenever the caller supplies one is
 * tagged, not bare). Every violation must match the allowlist below,
 * and every allowlist entry must still match a live line (no stale
 * entries, no open-ended allowlist).
 *
 * The scan root honours SWEEP_SRC_ROOT so the RED case can be shown
 * against the phase-1 base tree without touching the worktree.
 */
describe('tagged-query-keys sweep (review fix 4)', () => {
  it('no bare TRANSITIONAL_CONNECTION_ID remains in any queryKey position', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const srcRoot = process.env.SWEEP_SRC_ROOT ?? path.join(repoRoot, 'src');
    const allowlist: Array<{file: string; fragment: string; why: string}> = [
      {
        file: 'src/features/chat/forward-message-dialog.tsx',
        fragment:
          'messageQueryKeys.chat(TRANSITIONAL_CONNECTION_ID, vars.targetDeviceId, vars.targetJid)',
        why: 'forward target picker holds no connection (checklist 2.9 documents it) — tagging it needs a bigger picker change.',
      },
    ];
    const candidates: Array<{file: string; line: number; text: string}> = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
          const rel = path.relative(repoRoot, full);
          const lines = fs.readFileSync(full, 'utf8').split('\n');
          lines.forEach((text, index) => {
            if (!text.includes('TRANSITIONAL_CONNECTION_ID')) return;
            if (!/queryKey|invalidateQueries|setQueryData|removeQueries/.test(text)) return;
            if (text.includes('?? TRANSITIONAL_CONNECTION_ID')) return;
            candidates.push({file: rel, line: index + 1, text: text.trim()});
          });
        }
      }
    };
    walk(srcRoot);
    const unmatched = candidates.filter(
      (candidate) =>
        !allowlist.some(
          (entry) => entry.file === candidate.file && candidate.text.includes(entry.fragment),
        ),
    );
    assert.deepEqual(
      unmatched,
      [],
      `bare transitional query keys outside the allowlist: ${JSON.stringify(unmatched)}`,
    );
    for (const entry of allowlist) {
      assert.ok(
        candidates.some(
          (candidate) => candidate.file === entry.file && candidate.text.includes(entry.fragment),
        ),
        `stale allowlist entry (matches nothing anymore): ${entry.file} — ${entry.why}`,
      );
    }
  });
});
