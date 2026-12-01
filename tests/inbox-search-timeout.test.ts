import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-search-timeout-'));
const tempDbPath = path.join(tmpDir, 'search-timeout.db');
process.env.GOWA_LITE_DB_PATH = tempDbPath;

type DbModule = typeof import('../server/db.ts');

let dbMod: DbModule;
let mock: Server;
let mockBase: string;
let httpServer: Server;
let base: string;
let token: string;
/** Per-request delay (ms) applied to mock /chats — the "slow gateway". */
let chatsDelayMs = 400;
/** Every /chats request the mock has served, in order. */
let chatsRequests: Array<{offset: number; search?: string}> = [];

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

before(async () => {
  mock = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sendJson = (results: unknown) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({code: 'SUCCESS', results}));
    };
    if (url.pathname === '/devices') {
      sendJson([{id: 'd1', jid: '201000000001@s.whatsapp.net', state: 'logged_in'}]);
      return;
    }
    if (url.pathname === '/chats' && req.method === 'GET') {
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 100);
      const search = url.searchParams.get('search') ?? undefined;
      chatsRequests.push({offset, search});
      const total = 1000;
      const now = new Date().toISOString();
      const data: Array<Record<string, unknown>> = [];
      for (let i = offset; i < Math.min(offset + limit, total); i += 1) {
        data.push({
          jid: `20100000${String(1000 + i)}@s.whatsapp.net`,
          name: `Chat ${i}`,
          last_message_time: now,
          ephemeral_expiration: 0,
          created_at: now,
          updated_at: now,
          archived: false,
        });
      }
      // Slow gateway: every page costs chatsDelayMs — without a total
      // deadline the 10-page scan alone would take 10 × delay.
      setTimeout(
        () => sendJson({data, pagination: {total, limit, offset}}),
        chatsDelayMs,
      );
      return;
    }
    res.writeHead(404, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no such route'}));
  });
  const mockPort = await listen(mock);
  mockBase = `http://127.0.0.1:${mockPort}`;

  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();
  const inboxRoutes = await import('../server/routes/unified-inbox.ts');

  const admin = dbMod.createUser({
    username: 'searchtimeoutadmin',
    display_name: 'Search Timeout Admin',
    role: 'admin',
    password: 'test-password-123',
  });
  token = dbMod.createSession(admin.id);
  dbMod.createGowaConnection({name: 'Slow Gateway', url: mockBase});

  const app = express();
  app.use(express.json());
  app.use(
    inboxRoutes.registerUnifiedInboxRoutes({
      broadcast: () => {},
      getDeviceOwnJid: () => '',
    } as never),
  );
  httpServer = app.listen(0, '127.0.0.1');
  const port = await new Promise<number>((resolve) => {
    httpServer.once('listening', () => resolve((httpServer.address() as AddressInfo).port));
  });
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  delete process.env.UNIFIED_CHATS_TOTAL_TIMEOUT_MS;
  if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => mock.close(() => resolve()));
  dbMod?.closeDatabaseSafely();
  fs.rmSync(tmpDir, {recursive: true, force: true});
});

async function searchInbox(search: string): Promise<{status: number; json: Record<string, unknown>}> {
  const res = await fetch(`${base}/api/unified/chats?search=${encodeURIComponent(search)}`, {
    headers: {Authorization: `Bearer ${token}`},
  });
  return {status: res.status, json: (await res.json()) as Record<string, unknown>};
}

describe('Task 4.1 (R2) — inbox search total timeout', () => {
  it('slow gateway: search ends within the total deadline with partial results flagged, and no gateway requests continue after it', async () => {
    chatsDelayMs = 400;
    chatsRequests = [];
    // Test override: 900 ms total deadline instead of the 20 s default —
    // the direct search (400 ms) + one scan page (400 ms) already spend
    // it; a full 10-page scan would take ~4 s.
    process.env.UNIFIED_CHATS_TOTAL_TIMEOUT_MS = '900';
    const startedAt = Date.now();
    const {status, json} = await searchInbox('zzz-no-match');
    const elapsedMs = Date.now() - startedAt;
    assert.equal(status, 200, JSON.stringify(json).slice(0, 500));
    const results = json.results as Record<string, unknown>;
    assert.equal(results.partial_results, true, 'slow search must be flagged partial');
    assert.ok(elapsedMs < 5000, `search took ${elapsedMs} ms — must end well under the old ~150 s worst case`);
    assert.ok(chatsRequests.length >= 1, 'at least the direct search ran');
    assert.ok(chatsRequests.length < 11, `scan was not stopped early: ${chatsRequests.length} /chats requests`);
    const requestsAfterResponse = chatsRequests.length;
    await sleep(1200);
    assert.equal(
      chatsRequests.length,
      requestsAfterResponse,
      'the server kept pounding the gateway after the client deadline',
    );
  });

  it('fast gateway: full scan completes and results are not flagged partial', async () => {
    chatsDelayMs = 0;
    chatsRequests = [];
    delete process.env.UNIFIED_CHATS_TOTAL_TIMEOUT_MS;
    const {status, json} = await searchInbox('Chat 5');
    assert.equal(status, 200, JSON.stringify(json).slice(0, 500));
    const results = json.results as Record<string, unknown>;
    assert.equal(results.partial_results, false, 'fast search must not be flagged partial');
    const data = results.data as Array<Record<string, unknown>>;
    assert.ok(data.length > 0, 'fast search should return matching chats');
    assert.ok(
      data.every((chat) => String(chat.name ?? '').includes('Chat 5')),
      'all returned chats must match the search',
    );
  });
});
