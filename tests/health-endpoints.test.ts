import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-health-'));
const tempDbPath = path.join(tmpDir, 'health.db');
process.env.GOWA_LITE_DB_PATH = tempDbPath;

type DbModule = typeof import('../server/db.ts');

let dbMod: DbModule;
let mock: Server;
let mockBase: string;
let app: express.Express;
let httpServer: Server;
let base: string;

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

before(async () => {
  mock = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({code: 'SUCCESS', results: []}));
  });
  const mockPort = await listen(mock);
  mockBase = `http://127.0.0.1:${mockPort}`;

  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();

  const health = await import('../server/routes/health.ts');
  app = express();
  app.use(express.json());
  health.registerHealthRoutes(app);

  httpServer = app.listen(0, '127.0.0.1');
  const port = await new Promise<number>((resolve) => {
    httpServer.once('listening', () => resolve((httpServer.address() as AddressInfo).port));
  });
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => mock.close(() => resolve()));
  dbMod?.closeDatabaseSafely();
  fs.rmSync(tmpDir, {recursive: true, force: true});
});

describe('Task 4.2 (R6) — /health and /ready', () => {
  it('/health answers 200 with no auth and no secrets', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.status, 'ok');
    const text = JSON.stringify(body).toLowerCase();
    for (const secret of ['password', 'secret', 'token', 'api_key', 'apikey']) {
      assert.ok(!text.includes(secret), `health body leaks ${secret}`);
    }
  });

  it('/ready is ready when the DB answers and the enabled gateway answers /devices', async () => {
    const conn = dbMod.createGowaConnection({name: 'Live Gateway', url: mockBase});
    const res = await fetch(`${base}/ready`);
    assert.equal(res.status, 200, await res.clone().text());
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.status, 'ready');
    assert.equal(body.database, 'ok');
    const connections = body.connections as Array<Record<string, unknown>>;
    assert.equal(connections.length, 1);
    assert.equal(connections[0].connection_id, conn.id);
    assert.equal(connections[0].status, 'reachable');
  });

  it('/ready is not ready when an enabled gateway is down, while /health still answers', async () => {
    // Point a second connection at a dead port (nothing listens there).
    dbMod.createGowaConnection({name: 'Dead Gateway', url: 'http://127.0.0.1:1'});
    const ready = await fetch(`${base}/ready`);
    assert.equal(ready.status, 503, await ready.clone().text());
    const body = (await ready.json()) as Record<string, unknown>;
    assert.equal(body.status, 'not_ready');
    const connections = body.connections as Array<Record<string, unknown>>;
    const dead = connections.find((c) => c.connection_name === 'Dead Gateway');
    assert.ok(dead, 'dead connection must be listed');
    assert.equal(dead.status, 'unreachable');
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200, 'a down gateway must not take /health down with it');
  });

  it('/ready is not ready when the database check fails', async () => {
    const health = await import('../server/routes/health.ts');
    const failingApp = express();
    failingApp.use(express.json());
    health.registerHealthRoutes(failingApp, {
      databaseCheck: () => {
        throw new Error('database is locked');
      },
    });
    const failingServer = failingApp.listen(0, '127.0.0.1');
    const port = await new Promise<number>((resolve) => {
      failingServer.once('listening', () => resolve((failingServer.address() as AddressInfo).port));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.status, 'not_ready');
      assert.equal(body.database, 'error');
    } finally {
      await new Promise<void>((resolve) => failingServer.close(() => resolve()));
    }
  });
});
