import assert from 'node:assert/strict';
import type express from 'express';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gowa-logging-'));
const tempDbPath = path.join(tmpDir, 'gowa-logging.db');
process.env.GOWA_LITE_DB_PATH = tempDbPath;

type DbModule = typeof import('../server/db.ts');
type ErrorsModule = typeof import('../server/errors.ts');
type AuthMiddlewareModule = typeof import('../server/middleware/auth.ts');
type GowaModule = typeof import('../server/gowa-client.ts');

let dbMod: DbModule;
let errorsMod: ErrorsModule;
let authMod: AuthMiddlewareModule;
let gowaMod: GowaModule;
let mock: Server;
let mockBase: string;
let connId: string;

/** Captured console.error lines for one test. */
let captured: string[] = [];
const originalConsoleError = console.error;

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function fakeRes(): {readonly statusCode: number; readonly body: unknown; res: express.Response} {
  const holder = {statusCode: 0, body: undefined as unknown};
  const res = {
    status(code: number) {
      holder.statusCode = code;
      return res;
    },
    json(body: unknown) {
      holder.body = body;
    },
  };
  return {
    get statusCode() {
      return holder.statusCode;
    },
    get body() {
      return holder.body;
    },
    res: res as unknown as express.Response,
  };
}

before(async () => {
  mock = createServer((_req, res) => {
    res.writeHead(500, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({code: 'GATEWAY_DOWN', message: 'gateway down (test)'}));
  });
  const mockPort = await listen(mock);
  mockBase = `http://127.0.0.1:${mockPort}`;

  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();
  errorsMod = await import('../server/errors.ts');
  authMod = await import('../server/middleware/auth.ts');
  gowaMod = await import('../server/gowa-client.ts');
  connId = dbMod.createGowaConnection({name: 'Logging Gateway', url: mockBase}).id;

  console.error = (...args: unknown[]) => {
    captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
});

after(async () => {
  console.error = originalConsoleError;
  await new Promise<void>((resolve) => mock.close(() => resolve()));
  dbMod?.closeDatabaseSafely();
  fs.rmSync(tmpDir, {recursive: true, force: true});
});

describe('Task 4.3 (R7) — one structured log line per GowaError', () => {
  it('handleRouteError logs one line with the code and connection, and a re-throw of the same error logs nothing more', () => {
    captured = [];
    const {GowaError} = errorsMod;
    const err = new GowaError(502, 'GOWA_UNREACHABLE', 'تعذر الوصول إلى خادم gowa', undefined, 'conn-1');
    const first = fakeRes();
    authMod.handleRouteError(first.res, err);
    assert.equal(first.statusCode, 502);
    const gowaLines = captured.filter((line) => line.includes('[gowa-error]'));
    assert.equal(gowaLines.length, 1, `expected exactly 1 [gowa-error] line, got ${gowaLines.length}: ${captured.join(' | ')}`);
    assert.ok(gowaLines[0].includes('GOWA_UNREACHABLE'), 'line must carry the error code');
    assert.ok(gowaLines[0].includes('conn-1'), 'line must carry the connection id');
    // Same error object re-thrown through another route boundary: no second line.
    const second = fakeRes();
    authMod.handleRouteError(second.res, err);
    assert.equal(captured.filter((line) => line.includes('[gowa-error]')).length, 1);
  });

  it('a GowaError from gowaFetch is logged once at the fetch boundary with route and connection, and handleRouteError does not log it again', async () => {
    captured = [];
    let thrown: unknown;
    try {
      await gowaMod.gowaFetch('/devices', {connectionId: connId});
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof errorsMod.GowaError, 'expected a GowaError');
    const gowaLines = captured.filter((line) => line.includes('[gowa-error]'));
    assert.equal(gowaLines.length, 1, `expected exactly 1 [gowa-error] line, got ${gowaLines.length}: ${captured.join(' | ')}`);
    assert.ok(gowaLines[0].includes('/devices'), 'line must carry the gateway route');
    assert.ok(gowaLines[0].includes(connId), 'line must carry the connection id');
    const res = fakeRes();
    authMod.handleRouteError(res.res, thrown);
    assert.equal(captured.filter((line) => line.includes('[gowa-error]')).length, 1);
  });

  it('non-Gowa errors keep the existing single [server error] line and gain no [gowa-error] line', () => {
    captured = [];
    const res = fakeRes();
    authMod.handleRouteError(res.res, new Error('boom'));
    assert.equal(res.statusCode, 500);
    assert.equal(captured.filter((line) => line.includes('[gowa-error]')).length, 0);
    assert.equal(captured.filter((line) => line.includes('[server error]')).length, 1);
  });

  it('the log line never carries the error message — no secrets, no message content', () => {
    captured = [];
    const {GowaError} = errorsMod;
    const err = new GowaError(502, 'GOWA_UNREACHABLE', 'password hunter2 leaked in message', undefined, 'conn-1');
    const res = fakeRes();
    authMod.handleRouteError(res.res, err);
    const gowaLines = captured.filter((line) => line.includes('[gowa-error]'));
    assert.equal(gowaLines.length, 1);
    assert.ok(!gowaLines[0].includes('hunter2'), 'message content must never reach the log');
    assert.ok(!gowaLines[0].includes('password'), 'message content must never reach the log');
  });
});
