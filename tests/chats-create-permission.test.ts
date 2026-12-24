import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {ALL_PERMISSION_KEYS, PERMISSION_GROUPS, SYSTEM_ROLE_DEFINITIONS} from '../server/rbac.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';
import {hasUserPermission} from '../src/stores/auth.ts';
import type {User} from '../src/api/types.ts';

/**
 * chats:create — starting a new chat is its own permission, split off
 * chats:write (replying). Covers: catalog + i18n labels, system roles,
 * the one-time back-compat grant to pre-existing chats:write roles
 * (and that a later deliberate removal sticks), the server gate on the
 * interactive send paths (text / media / forward target / schedule
 * creation), replies to existing chats staying write-only, and the
 * new-chat button gate in the chat-list panel.
 *
 * Only node/express/rbac/frontend modules are imported statically;
 * server modules load dynamically in before(), AFTER
 * GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-chats-create-'));
process.env.GOWA_LITE_DB_PATH = path.join(tmpDir, 'chats-create.db');
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE = 'd1';
const EXISTING = '201000000001@s.whatsapp.net';
const NEW_CHAT = '201000000002@s.whatsapp.net';
const NEW_CHAT_2 = '201000000003@s.whatsapp.net';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('chats:create catalog, labels and system roles', () => {
  it('defines chats:create in the chats permission group', () => {
    const chats = PERMISSION_GROUPS.find((group) => group.resource === 'chats')!;
    assert.ok(chats.permissions.some((perm) => perm.key === 'chats:create'));
    assert.ok(ALL_PERMISSION_KEYS.includes('chats:create'));
  });

  it('labels it in Arabic and English', async () => {
    assert.equal(arabicTranslations.rbac.actions['chats:create'], 'بدء محادثة جديدة');
    const en = await loadEnglishTranslations();
    assert.equal(en.rbac.actions['chats:create'], 'Start new chats');
  });

  it('seeds manager and agent (and admin) with chats:create', () => {
    for (const slug of ['admin', 'manager', 'agent'] as const) {
      const def = SYSTEM_ROLE_DEFINITIONS.find((role) => role.slug === slug)!;
      assert.ok(def.permissions.includes('chats:create'), `${slug} gets chats:create`);
      assert.ok(def.permissions.includes('chats:write'), `${slug} keeps chats:write`);
    }
  });

  it('gates the new-chat button/dialog on create AND write in the panel source', () => {
    const panel = fs.readFileSync('src/features/chat/inbox-chat-list-panel.tsx', 'utf8');
    assert.match(panel, /canStartNewChat = canWriteChats && hasUserPermission\(user, 'chats:create'\)/);
    assert.match(panel, /onOpenNewChat=\{canStartNewChat \?/);
    assert.match(panel, /\{canStartNewChat && newChatOpen && \(/);

    const writeOnly = {role: 'agent', permissions: ['chats:read', 'chats:write']} as User;
    const creator = {
      role: 'agent',
      permissions: ['chats:read', 'chats:write', 'chats:create'],
    } as User;
    const createOnly = {role: 'agent', permissions: ['chats:read', 'chats:create']} as User;
    const admin = {role: 'admin', role_slug: 'admin', permissions: []} as unknown as User;
    const canStart = (user: User) =>
      hasUserPermission(user, 'chats:write') && hasUserPermission(user, 'chats:create');
    assert.equal(canStart(writeOnly), false, 'write-only: no button');
    assert.equal(canStart(creator), true, 'write+create: button');
    assert.equal(canStart(createOnly), false, 'create without write: no button');
    assert.equal(canStart(admin), true, 'admin: button');
  });
});

describe('chats:create back-compat grant and server gate', () => {
  let dbMod: typeof import('../server/db.ts');
  let mockServer: Server;
  let httpServer: Server;
  let base: string;
  let connId: string;
  let writeOnlyToken: string;
  let creatorToken: string;
  let gatewaySends = 0;
  let messageSeq = 0;

  function mockHandler(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const json = (body: unknown) => {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === `/devices/${DEVICE}/status`) {
      json({code: 'SUCCESS', results: {is_logged_in: true, id: DEVICE}});
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/send/')) {
      gatewaySends += 1;
      req.resume();
      req.on('end', () => {
        messageSeq += 1;
        json({
          code: 'SUCCESS',
          results: {message_id: `msg-${messageSeq}`, id: `sched-${messageSeq}`, status: 'sent'},
        });
      });
      return;
    }
    res.writeHead(404, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no mock route'}));
  }

  async function api(
    pathName: string,
    method: string,
    body: unknown,
    token: string,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: res.status, json: (await res.json()) as Record<string, unknown>};
  }

  const sendPath = (jid: string) =>
    `/api/unified/chats/${DEVICE}/${encodeURIComponent(jid)}/send`;

  before(async () => {
    mockServer = createServer(mockHandler);
    const mockPort = await listen(mockServer);

    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const messageRoutes = await import('../server/routes/inbox-messages.ts');
    const scheduleRoutes = await import('../server/routes/schedules.ts');

    connId = dbMod.createGowaConnection({name: 'Gateway A', url: `http://127.0.0.1:${mockPort}`}).id;
    dbMod.setAccountAlias(DEVICE, 'Line A', connId);

    const writeOnlyRole = dbMod.createRole({
      name: 'Reply only',
      permissions: ['chats:read', 'chats:write', 'chats:view_all', 'schedules:read', 'schedules:write'],
    });
    const creatorRole = dbMod.createRole({
      name: 'Can start chats',
      permissions: ['chats:read', 'chats:write', 'chats:create', 'chats:view_all', 'schedules:read', 'schedules:write'],
    });
    const writeOnly = dbMod.createUser({
      username: 'replyonly',
      display_name: 'Reply Only',
      role_id: writeOnlyRole.id,
      password: 'test-password-1',
    });
    const creator = dbMod.createUser({
      username: 'creator',
      display_name: 'Creator',
      role_id: creatorRole.id,
      password: 'test-password-1',
    });
    writeOnlyToken = dbMod.createSession(writeOnly.id);
    creatorToken = dbMod.createSession(creator.id);

    // One existing conversation on record for the reply cases.
    dbMod.upsertCachedMessages(
      DEVICE,
      EXISTING,
      [
        {
          id: 'existing-1',
          chat_jid: EXISTING,
          sender_jid: EXISTING,
          content: 'hello from customer',
          timestamp: new Date().toISOString(),
          is_from_me: false,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ],
      {connectionId: connId},
    );

    const app = express();
    app.use(express.json());
    const router = express.Router();
    const bridge = {broadcast: () => {}, getDeviceOwnJid: () => ''} as never;
    messageRoutes.registerInboxMessageRoutes(router, bridge);
    app.use(scheduleRoutes.registerScheduleRoutes(bridge));
    app.use(router);
    httpServer = createServer(app);
    base = `http://127.0.0.1:${await listen(httpServer)}`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('rejects a first text send without chats:create and never calls the gateway', async () => {
    const before = gatewaySends;
    const res = await api(sendPath(NEW_CHAT), 'POST', {message: 'first hello'}, writeOnlyToken);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.json.code, 'CHATS_CREATE_FORBIDDEN');
    assert.equal(gatewaySends, before, 'gateway must not be called');
  });

  it('allows a first text send with chats:create', async () => {
    const res = await api(sendPath(NEW_CHAT), 'POST', {message: 'first hello'}, creatorToken);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });

  it('allows replying to an existing chat with chats:write only', async () => {
    const res = await api(sendPath(EXISTING), 'POST', {message: 'reply'}, writeOnlyToken);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });

  it('rejects a first media send without chats:create', async () => {
    const before = gatewaySends;
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([1, 2, 3])], {type: 'image/png'}), 'x.png');
    const res = await fetch(
      `${base}/api/unified/chats/${DEVICE}/${encodeURIComponent(NEW_CHAT_2)}/send-media`,
      {method: 'POST', headers: {Authorization: `Bearer ${writeOnlyToken}`}, body: form},
    );
    const json = (await res.json()) as Record<string, unknown>;
    assert.equal(res.status, 403, JSON.stringify(json));
    assert.equal(json.code, 'CHATS_CREATE_FORBIDDEN');
    assert.equal(gatewaySends, before, 'gateway must not be called');
  });

  it('rejects forwarding to a new chat without chats:create, allows to existing', async () => {
    const forwardPath = `/api/unified/chats/${DEVICE}/${encodeURIComponent(EXISTING)}/messages/existing-1/forward`;
    const before = gatewaySends;
    const denied = await api(
      forwardPath,
      'POST',
      {target_device_id: DEVICE, target_jid: NEW_CHAT_2},
      writeOnlyToken,
    );
    assert.equal(denied.status, 403, JSON.stringify(denied.json));
    assert.equal(denied.json.code, 'CHATS_CREATE_FORBIDDEN');
    assert.equal(gatewaySends, before, 'gateway must not be called');

    const allowed = await api(
      forwardPath,
      'POST',
      {target_device_id: DEVICE, target_jid: EXISTING},
      writeOnlyToken,
    );
    assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
  });

  it('rejects scheduling a first message to a new number without chats:create', async () => {
    const before = gatewaySends;
    const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
    const denied = await api(
      `/api/devices/${DEVICE}/schedules`,
      'POST',
      {phone: NEW_CHAT_2, message: 'scheduled hello', scheduled_at: scheduledAt},
      writeOnlyToken,
    );
    assert.equal(denied.status, 403, JSON.stringify(denied.json));
    assert.equal(denied.json.code, 'CHATS_CREATE_FORBIDDEN');
    assert.equal(gatewaySends, before, 'gateway must not be called');

    const allowed = await api(
      `/api/devices/${DEVICE}/schedules`,
      'POST',
      {phone: EXISTING, message: 'scheduled reply', scheduled_at: scheduledAt},
      writeOnlyToken,
    );
    assert.equal(allowed.status, 201, JSON.stringify(allowed.json));
  });
  it('back-compat: pre-existing chats:write roles gain chats:create exactly once', () => {
    // Simulate a database from before chats:create existed: a custom
    // role with chats:write and no backfill marker yet.
    const legacyRole = dbMod.createRole({
      name: 'Legacy writers',
      permissions: ['chats:read', 'chats:write'],
    });
    const readOnlyRole = dbMod.createRole({
      name: 'Legacy readers',
      permissions: ['chats:read'],
    });
    dbMod.db.prepare("DELETE FROM settings WHERE key = 'chats_create_permission_backfill_v1'").run();

    dbMod.seedAndMigrateRbac();
    assert.ok(
      dbMod.getRoleById(legacyRole.id)!.permissions.includes('chats:create'),
      'legacy write role is granted chats:create',
    );
    assert.ok(
      !dbMod.getRoleById(readOnlyRole.id)!.permissions.includes('chats:create'),
      'read-only role is not granted chats:create',
    );

    // A deliberate removal after the one-time grant sticks: re-seeding
    // (every boot) must not re-grant it.
    dbMod.updateRole(legacyRole.id, {permissions: ['chats:read', 'chats:write']});
    dbMod.seedAndMigrateRbac();
    assert.ok(
      !dbMod.getRoleById(legacyRole.id)!.permissions.includes('chats:create'),
      'deliberately removed chats:create stays removed',
    );
  });

});
