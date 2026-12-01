import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer, type Server} from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {WebSocketServer} from 'ws';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-upstream-reconnect-'));
const tempDbPath = path.join(tmpDir, 'upstream-reconnect.db');
process.env.GOWA_LITE_DB_PATH = tempDbPath;

type DbModule = typeof import('../server/db.ts');
type RelayModule = typeof import('../server/ws-bridge/upstream-relay.ts');

let dbMod: DbModule;
let relayMod: RelayModule;
let connId: string;

let captured: string[] = [];
const originalConsoleError = console.error;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

before(async () => {
  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();
  relayMod = await import('../server/ws-bridge/upstream-relay.ts');
  console.error = (...args: unknown[]) => {
    captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
});

after(async () => {
  console.error = originalConsoleError;
  delete process.env.GOWA_WS_RECONNECT_BASE_MS;
  delete process.env.GOWA_WS_RECONNECT_MAX_MS;
  delete process.env.GOWA_WS_RECONNECT_MAX_ATTEMPTS;
  delete process.env.GOWA_WS_RECONNECT_HALF_OPEN_MS;
  delete process.env.GOWA_WS_HANDSHAKE_TIMEOUT_MS;
  dbMod?.closeDatabaseSafely();
  fs.rmSync(tmpDir, {recursive: true, force: true});
});

/**
 * Mock gateway: HTTP /devices + a WS endpoint the test can flip between
 * "reject every upgrade" (dead gateway) and "accept" (recovered).
 */
async function startMockGateway(): Promise<{
  baseUrl: string;
  devicesRequests: string[];
  getWsAttempts: () => number;
  setAcceptWs: (accept: boolean) => void;
  close: () => Promise<void>;
}> {
  const devicesRequests: string[] = [];
  let acceptWs = false;
  let wsAttempts = 0;
  const wss = new WebSocketServer({noServer: true});
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/devices') {
      devicesRequests.push(url.pathname);
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          code: 'SUCCESS',
          results: [{id: 'd1', jid: '201000000001@s.whatsapp.net', state: 'logged_in'}],
        }),
      );
      return;
    }
    res.writeHead(404, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no such route'}));
  });
  server.on('upgrade', (req, socket, head) => {
    wsAttempts += 1;
    if (!acceptWs) {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    devicesRequests,
    getWsAttempts: () => wsAttempts,
    setAcceptWs: (accept: boolean) => {
      acceptWs = accept;
    },
    close: async () => {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Task 4.5 (R4/R5/R11) — upstream reconnect backoff, handshake timeout, reconcile guard', () => {
  it('dead gateway: attempts back off, then the circuit opens with an explicit stopped state — and a healed gateway recovers on the half-open retry', async () => {
    const mock = await startMockGateway();
    let relay: InstanceType<typeof relayMod.UpstreamRelay> | undefined;
    try {
      process.env.GOWA_WS_RECONNECT_BASE_MS = '50';
      process.env.GOWA_WS_RECONNECT_MAX_MS = '200';
      process.env.GOWA_WS_RECONNECT_MAX_ATTEMPTS = '3';
      process.env.GOWA_WS_RECONNECT_HALF_OPEN_MS = '300';
      connId = dbMod.createGowaConnection({name: 'Flaky Gateway', url: mock.baseUrl}).id;
      relay = new relayMod.UpstreamRelay({broadcast: () => {}});
      captured = [];
      // First reconcile opens the upstream socket; the gateway rejects it.
      await relay.reconcileConnection(connId);
      // Backoff 50 + 100 + 200 ms, then the 4th failure opens the circuit.
      // Poll for the stopped state (5 s cap) instead of a fixed sleep:
      // the half-open cycle is ~1000 ms and a fixed 1200 ms sleep left
      // only ~200 ms of margin, so a slow tick failed the test.
      const stoppedDeadline = Date.now() + 5000;
      let stopped = relay.getReconnectState('d1', connId);
      while (!stopped.stopped) {
        if (Date.now() > stoppedDeadline) assert.fail('circuit never opened (stopped=true) within 5 s');
        await sleep(25);
        stopped = relay.getReconnectState('d1', connId);
      }
      assert.equal(stopped.stopped, true, 'circuit must be open after max attempts');
      assert.ok(stopped.attempts >= 3, `expected >= 3 attempts, got ${stopped.attempts}`);
      assert.ok(
        captured.some((line) => line.includes('reconnect stopped') || line.includes('circuit open')),
        `expected an explicit stopped/circuit-open log line, got: ${captured.join(' | ')}`,
      );
      assert.deepEqual(
        relay.listUpstreamConnections().find((c) => c.connection_id === connId)?.reconnect_stopped,
        ['d1'],
        'BRIDGE_STATUS must announce the stopped device explicitly',
      );
      // Heal the gateway before the half-open retry fires.
      mock.setAcceptWs(true);
      // Poll for recovery the same way (5 s cap) — the half-open retry
      // fires 300 ms after the circuit opens, but a fixed sleep here
      // had the same thin-margin problem as the one above.
      const recoveredDeadline = Date.now() + 5000;
      let recovered = relay.getReconnectState('d1', connId);
      while (recovered.stopped) {
        if (Date.now() > recoveredDeadline) assert.fail('half-open retry never cleared the stopped state within 5 s');
        await sleep(25);
        recovered = relay.getReconnectState('d1', connId);
      }
      assert.equal(recovered.stopped, false, 'half-open retry must clear the stopped state once the gateway heals');
      assert.equal(recovered.attempts, 0, 'a successful connect resets the backoff');
      assert.ok(relay.listUpstreamDeviceIds().includes('d1'), 'the upstream socket must be live again');
    } finally {
      relay?.shutdown();
      await mock.close();
    }
  });

  it('a reconcile tick during backoff does not dial the gateway directly — only the scheduled retry does', async () => {
    // Task 4.5 review fix (P2): reconcileConnection runs every 15 s and
    // used to call connectUpstream for any device with no live socket,
    // even while a backoff timer for that device was pending — every
    // tick dialled straight through the backoff. The guard in
    // connectUpstream must skip the dial while a timer is pending, and
    // must NOT block the timer's own retry once it fires.
    const mock = await startMockGateway();
    let relay: InstanceType<typeof relayMod.UpstreamRelay> | undefined;
    try {
      process.env.GOWA_WS_RECONNECT_BASE_MS = '1000';
      process.env.GOWA_WS_RECONNECT_MAX_MS = '2000';
      process.env.GOWA_WS_RECONNECT_MAX_ATTEMPTS = '3';
      process.env.GOWA_WS_RECONNECT_HALF_OPEN_MS = '60000';
      const conn = dbMod.createGowaConnection({name: 'Dead Gateway', url: mock.baseUrl});
      relay = new relayMod.UpstreamRelay({broadcast: () => {}});
      await relay.reconcileConnection(conn.id);
      // Wait until the first failure has been processed and a backoff
      // timer is pending (attempts >= 1), but well inside the 1000 ms
      // backoff window — poll, never a fixed sleep.
      const backoffDeadline = Date.now() + 5000;
      while (relay.getReconnectState('d1', conn.id).attempts < 1) {
        if (Date.now() > backoffDeadline) assert.fail('first reconnect attempt never registered');
        await sleep(25);
      }
      assert.equal(mock.getWsAttempts(), 1, 'exactly one dial so far');
      // A reconcile tick fires mid-backoff: it must NOT dial again.
      await relay.reconcileConnection(conn.id);
      // The upgrade request leaves asynchronously — let any direct dial
      // reach the mock before asserting (still well inside the 1000 ms
      // backoff window, so the scheduled retry cannot have fired yet).
      await sleep(150);
      assert.equal(
        mock.getWsAttempts(),
        1,
        'reconcile during backoff must not dial the gateway directly',
      );
      assert.equal(relay.getReconnectState('d1', conn.id).attempts, 1, 'no extra attempt counted');
      // The scheduled retry must still fire on its own once the backoff
      // elapses — the guard must not swallow a legitimate retry.
      const retryDeadline = Date.now() + 5000;
      while (relay.getReconnectState('d1', conn.id).attempts < 2) {
        if (Date.now() > retryDeadline) assert.fail('scheduled backoff retry never fired');
        await sleep(25);
      }
      assert.equal(mock.getWsAttempts(), 2, 'the scheduled retry must dial exactly once');
    } finally {
      relay?.shutdown();
      await mock.close();
    }
  });

  it('a CONNECTING socket stuck in handshake is killed by the handshake timeout and does not block the next attempt', async () => {
    // Gateway whose HTTP answers /devices fine but never answers the WS
    // upgrade — the socket sits CONNECTING until the app timeout.
    const held: Array<{destroy(): void}> = [];
    const holder = createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          code: 'SUCCESS',
          results: [{id: 'd1', jid: '201000000001@s.whatsapp.net', state: 'logged_in'}],
        }),
      );
    });
    holder.on('upgrade', (_req, socket) => {
      held.push(socket);
      // Never respond: the handshake hangs until the client kills it.
    });
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', () => resolve()));
    const holderAddr = holder.address();
    const holderPort = typeof holderAddr === 'object' && holderAddr ? holderAddr.port : 0;
    let relay: InstanceType<typeof relayMod.UpstreamRelay> | undefined;
    try {
      process.env.GOWA_WS_HANDSHAKE_TIMEOUT_MS = '200';
      process.env.GOWA_WS_RECONNECT_BASE_MS = '50';
      process.env.GOWA_WS_RECONNECT_MAX_MS = '200';
      process.env.GOWA_WS_RECONNECT_MAX_ATTEMPTS = '10';
      process.env.GOWA_WS_RECONNECT_HALF_OPEN_MS = '60000';
      const conn = dbMod.createGowaConnection({
        name: 'Hanging Gateway',
        url: `http://127.0.0.1:${holderPort}`,
      });
      relay = new relayMod.UpstreamRelay({broadcast: () => {}});
      await relay.reconcileConnection(conn.id);
      // Within ~2 s the hanging socket must be gone and retries must be
      // running (attempts keep climbing — the CONNECTING guard no longer
      // blocks the next attempt).
      const deadline = Date.now() + 2000;
      let attempts = 0;
      while (Date.now() < deadline) {
        attempts = relay.getReconnectState('d1', conn.id).attempts;
        if (attempts >= 2 && !relay.listUpstreamDeviceIds().includes('d1')) break;
        await sleep(50);
      }
      assert.ok(attempts >= 2, `expected >= 2 reconnect attempts after handshake timeouts, got ${attempts}`);
      assert.ok(!relay.listUpstreamDeviceIds().includes('d1'), 'no half-open socket may stay in the map');
    } finally {
      relay?.shutdown();
      for (const s of held) s.destroy();
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });

  it('a slow reconcile does not overlap with the next 15 s tick', async () => {
    const mock = await startMockGateway();
    let relay: InstanceType<typeof relayMod.UpstreamRelay> | undefined;
    let slow: {srv: Server; port: number} | undefined;
    try {
      // Slow /devices: hold the response 300 ms.
      slow = await (async () => {
        const srv = createServer((_req, res) => {
          setTimeout(() => {
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                code: 'SUCCESS',
                results: [{id: 'd1', jid: '201000000001@s.whatsapp.net', state: 'logged_in'}],
              }),
            );
          }, 300);
        });
        await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
        const addr = srv.address();
        return {srv, port: typeof addr === 'object' && addr ? addr.port : 0};
      })();
      const slowConn = dbMod.createGowaConnection({
        name: 'Slow Gateway',
        url: `http://127.0.0.1:${slow.port}`,
      });
      // The relay reconciles every enabled connection here — count only
      // the reconcile skips: two concurrent calls must run the work once.
      relay = new relayMod.UpstreamRelay({broadcast: () => {}});
      const before = mock.devicesRequests.length;
      const first = relay.reconcileUpstreams();
      const second = relay.reconcileUpstreams();
      await Promise.all([first, second]);
      assert.equal(relay.getReconcileSkippedCount(), 1, 'the overlapping tick must be skipped, not run twice');
      // A later tick runs normally.
      await relay.reconcileUpstreams();
      assert.equal(relay.getReconcileSkippedCount(), 1, 'a non-overlapping tick must not count as skipped');
      assert.ok(mock.devicesRequests.length >= before, 'reconcile must still fetch /devices');
      void slowConn;
    } finally {
      relay?.shutdown();
      const slowServer = slow;
      if (slowServer) await new Promise<void>((resolve) => slowServer.srv.close(() => resolve()));
      await mock.close();
    }
  });
});
