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
 * Review fix 8 (Low) — the QR login link must carry the connection
 * SIGNED inside the link (like the media links in media-access.ts),
 * not as an unsigned `&connection_id=` appendage. The serving route
 * must verify the signature AND the pair: a link retargeted at the
 * wrong gateway (forged signature, or a valid signature with a
 * different `connection_id=` query) is refused with 403.
 *
 * Written RED before the fix. Only node/express/test modules are
 * imported statically; server modules are imported dynamically in
 * before(), AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-qr-signed-'));
const dbPath = path.join(tmpDir, 'qr-signed.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.ADMIN_PASSCODE;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('qr-signed-connection (review fix 8)', () => {
  let dbMod: typeof import('../server/db.ts');
  let httpServer: Server;
  let base: string;
  let pair: MockGowaPair;
  let connAId: string;
  let connBId: string;
  let managerToken: string;

  async function api(
    pathName: string,
    token: string,
  ): Promise<{status: number; json: Record<string, unknown>}> {
    const res = await fetch(`${base}${pathName}`, {
      headers: {Authorization: `Bearer ${token}`},
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {status: res.status, json};
  }

  before(async () => {
    pair = await startMockGowaPair();
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    const authRoutes = await import('../server/routes/auth.ts');
    const deviceRoutes = await import('../server/routes/devices.ts');

    const admin = dbMod.createUser({
      username: 'qradmin',
      display_name: 'QR Admin',
      role: 'admin',
      password: 'password-123',
    });
    void admin;
    connAId = dbMod.createGowaConnection({name: 'Gateway A', url: pair.a.baseUrl}).id;
    connBId = dbMod.createGowaConnection({name: 'Gateway B', url: pair.b.baseUrl}).id;
    dbMod.setAccountAlias('d1', 'Line A', connAId);
    dbMod.setAccountAlias('d1', 'Line B', connBId);

    const managerRole = dbMod.getRoleBySlug('manager');
    assert.ok(managerRole, 'manager role must exist');
    const manager = dbMod.createUser({
      username: 'qrmanager',
      display_name: 'QR Manager',
      role_id: managerRole.id,
      password: 'password-123',
      allowed_device_ids: [`${connAId}::d1`, `${connBId}::d1`],
    });
    managerToken = dbMod.createSession(manager.id);

    const bridgeStub = {
      broadcast: () => {},
      sendToUser: () => {},
      getDeviceOwnJid: () => '',
      disconnectSession: (_token: string) => {},
      resetConnection: (_id: string) => {},
      listUpstreamConnections: () => [],
    };
    const app = express();
    app.use(express.json());
    app.use(authRoutes.registerAuthRoutes(bridgeStub as never));
    app.use(deviceRoutes.registerDeviceRoutes(bridgeStub as never));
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
    await pair?.close();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  async function issueQrLink(): Promise<string> {
    const res = await api(`/api/devices/d1/login?connection_id=${connAId}`, managerToken);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const qrLink = (res.json.results as Record<string, unknown>).qr_link as string;
    assert.ok(qrLink.startsWith('/api/devices/d1/qr-image?'), `unexpected qr_link: ${qrLink}`);
    assert.ok(!qrLink.includes('connection_id='), `qr_link must not carry an unsigned connection_id: ${qrLink}`);
    assert.ok(qrLink.includes(`connectionId=${encodeURIComponent(connAId)}`), `qr_link must carry the signed connection: ${qrLink}`);
    return qrLink;
  }

  it('issued qr link serves gateway A bytes', async () => {
    const qrLink = await issueQrLink();
    const res = await fetch(`${base}${qrLink}`, {
      headers: {Authorization: `Bearer ${managerToken}`},
    });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(body.includes('asset-bytes-conn-a'), `expected gateway A bytes, got: ${body}`);
  });

  it('qr link with a forged signed connection is refused', async () => {
    const qrLink = await issueQrLink();
    const forged = qrLink.replace(
      `connectionId=${encodeURIComponent(connAId)}`,
      `connectionId=${encodeURIComponent(connBId)}`,
    );
    const res = await fetch(`${base}${forged}`, {
      headers: {Authorization: `Bearer ${managerToken}`},
    });
    assert.equal(res.status, 403, `forged link must be refused, got ${res.status}: ${await res.text()}`);
  });

  it('qr link retargeted with an unsigned connection_id=B is refused', async () => {
    const qrLink = await issueQrLink();
    const retargeted = `${qrLink}&connection_id=${encodeURIComponent(connBId)}`;
    const res = await fetch(`${base}${retargeted}`, {
      headers: {Authorization: `Bearer ${managerToken}`},
    });
    assert.equal(res.status, 403, `retargeted link must be refused, got ${res.status}: ${await res.text()}`);
  });
});
