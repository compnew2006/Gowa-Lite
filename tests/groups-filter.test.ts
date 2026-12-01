import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {startMockGowaPair, type MockGowaPair} from './helpers/mock-gowa-multi.ts';

/**
 * Task 2.1 (U2) — the accounts filter on the groups page empties the list.
 *
 * The client sends scoped `connection::device` keys (AccountMultiSelect);
 * the server must (a) check RBAC on the pair at the call site instead of
 * passing the whole scoped key as a bare device id (false 403 for a
 * restricted user), (b) compare the filter against scoped keys, and (c)
 * fetch devices from EVERY connection, not the default one only — so the
 * same device id on two gateways shows its groups per connection.
 *
 * Written RED before the fix. Only node/express/test modules are imported
 * statically; server modules are imported dynamically in before(), AFTER
 * GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-groups-filter-'));
const dbPath = path.join(tmpDir, 'groups-filter.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const GROUP_JID = '120363000000000001@g.us';

describe('groups-filter (U2)', () => {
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
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {Authorization: `Bearer ${token}`},
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  function results(json: Record<string, unknown>): Record<string, unknown> {
    return json.results as Record<string, unknown>;
  }

  function itemsOf(json: Record<string, unknown>): Array<Record<string, unknown>> {
    return (results(json).items ?? []) as Array<Record<string, unknown>>;
  }

  function accountsOf(json: Record<string, unknown>): Array<Record<string, unknown>> {
    return (results(json).accounts ?? []) as Array<Record<string, unknown>>;
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const groupRoutes = await import('../server/routes/groups.ts');

    const admin = dbMod.createUser({
      username: 'groupsfilteradmin',
      display_name: 'Groups Filter Admin',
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
      username: 'groupsfiltermanagerB',
      display_name: 'Groups Filter Manager B',
      role_id: managerRole.id,
      password: 'ManagerPass123',
      allowed_device_ids: [`${connBId}::d1`],
    });
    managerBToken = dbMod.createSession(managerB.id);

    const app = express();
    app.use(express.json());
    app.use(groupRoutes.registerGroupRoutes());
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

  it('filtering by a tagged B key shows B groups, not an empty list', async () => {
    const {status, json} = await api(
      `/api/unified/groups?deviceIds=${encodeURIComponent(`${connBId}::d1`)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(results(json).groups_count, 1, 'exactly one group, not an empty list');
    const groups = itemsOf(json).filter((item) => item.kind === 'group');
    assert.equal(groups.length, 1);
    const group = groups[0] as Record<string, unknown>;
    assert.equal(group.jid, GROUP_JID);
    assert.equal(group.name, 'Group on gateway-b');
    const accounts = (group.accounts ?? []) as Array<Record<string, unknown>>;
    assert.deepEqual(
      accounts.map((a) => `${a.connection_id as string}::${a.device_id as string}`),
      [`${connBId}::d1`],
      'the group is attributed to the filtered connection only',
    );
  });

  it('filtering by a tagged A key shows A groups', async () => {
    const {status, json} = await api(
      `/api/unified/groups?deviceIds=${encodeURIComponent(`${connAId}::d1`)}`,
      adminToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(results(json).groups_count, 1);
    const groups = itemsOf(json).filter((item) => item.kind === 'group');
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.name, 'Group on gateway-a');
  });

  it('a restricted manager filtering by his own pair gets 200, not a false 403', async () => {
    const {status, json} = await api(
      `/api/unified/groups?deviceIds=${encodeURIComponent(`${connBId}::d1`)}`,
      managerBToken,
    );
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(results(json).groups_count, 1);
    assert.equal(itemsOf(json).filter((item) => item.kind === 'group').length, 1);
  });

  it('a restricted manager filtering by a pair he does not hold gets 403', async () => {
    const {status} = await api(
      `/api/unified/groups?deviceIds=${encodeURIComponent(`${connAId}::d1`)}`,
      managerBToken,
    );
    assert.equal(status, 403);
  });

  it('the accounts list covers every connection, tagged per connection', async () => {
    const {status, json} = await api('/api/unified/groups', adminToken);
    assert.equal(status, 200, JSON.stringify(json));
    const d1Accounts = accountsOf(json).filter((a) => a.id === 'd1');
    assert.equal(d1Accounts.length, 2, 'd1 must appear once per connection');
    assert.deepEqual(
      d1Accounts.map((a) => a.connection_id as string).sort(),
      [connAId, connBId].sort(),
    );
    assert.ok(d1Accounts.every((a) => typeof a.connection_id === 'string' && a.connection_id));
  });
});
