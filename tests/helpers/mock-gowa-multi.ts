// Two distinguishable mock GOWA gateways (A/B) for multi-gateway tests.
//
// Follows the mock pattern used across tests/*.test.ts (node:http server on
// an ephemeral 127.0.0.1 port, JSON {code: 'SUCCESS', results: ...}).
// The pair deliberately shares the device id `d1` on BOTH gateways while
// answering with a different identity (own JID, own /app/info), so a test
// can prove that Lite keeps the two `d1` devices apart instead of merging
// them by bare device id.
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {WebSocket, WebSocketServer} from 'ws';

export interface MockGowaDevice {
  id: string;
  jid: string;
  state: string;
}

export interface MockGowaRequest {
  method: string;
  path: string;
  /** Raw request body ('' for GETs); JSON string for /send/message etc. */
  body?: string;
  /** Value of the X-Device-Id header the client sent, if any. */
  deviceId?: string;
  /** Value of the Authorization header the client sent, if any. */
  auth?: string;
}

/** One upstream WS socket the relay opened on this mock. */
export interface MockUpstreamSocket {
  socket: WebSocket;
  /** device_id query param the relay asked for. */
  deviceId: string;
}

export interface MockGowaServer {
  /** Test-side connection id ('conn-a' / 'conn-b'). */
  connectionId: string;
  /** Human label used in /app/info and in failure messages. */
  name: string;
  baseUrl: string;
  port: number;
  devices: MockGowaDevice[];
  requests: MockGowaRequest[];
  /** Upstream WS sockets currently held by the relay (live). */
  upstreamSockets: MockUpstreamSocket[];
  /** Upstream WS sockets closed since start (relay- or mock-side). */
  closedUpstreamCount: number;
  /** Fail GET /devices with 500 until cleared (phase 5 outage switch). */
  setDevicesDown: (down: boolean) => void;
  /** Current value of the /devices outage switch. */
  isDevicesDown: () => boolean;
  /** Send a JSON frame to the upstream sockets for one device (all when omitted). */
  sendUpstream: (frame: unknown, deviceId?: string) => void;
  /** Terminate every upstream socket (simulates the gateway dropping). */
  closeUpstreamSockets: () => void;
  /** Number of live upstream sockets (all, or for one device). */
  upstreamSocketCount: (deviceId?: string) => number;
  close: () => Promise<void>;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

async function startOne(
  connectionId: string,
  name: string,
  ownJid: string,
): Promise<MockGowaServer> {
  const requests: MockGowaRequest[] = [];
  const devices: MockGowaDevice[] = [
    // Deliberately identical id on both gateways — the collision case.
    {id: 'd1', jid: ownJid, state: 'logged_in'},
    {id: 'd2-' + connectionId, jid: ownJid.replace('@', '-second@'), state: 'logged_in'},
  ];
  let messageSeq = 0;
  // Phase 5: a test-controlled outage switch — when set, GET /devices
  // fails with 500 so a test can prove the unified inbox isolates a down
  // connection (connection_errors) instead of failing the whole list.
  let devicesDown = false;
  // Phase 4: the relay opens one upstream WS socket per device
  // (GET /ws?device_id=...). Track them so a test can inject frames
  // "from gateway B" and can drop one gateway live without touching
  // the other.
  const upstreamSockets: MockUpstreamSocket[] = [];
  let closedUpstreamCount = 0;
  const wssUpstream = new WebSocketServer({noServer: true});
  const sendUpstream = (frame: unknown, deviceId?: string): void => {
    const text = JSON.stringify(frame);
    for (const entry of upstreamSockets) {
      if (deviceId !== undefined && entry.deviceId !== deviceId) continue;
      if (entry.socket.readyState === WebSocket.OPEN) entry.socket.send(text);
    }
  };
  const closeUpstreamSockets = (): void => {
    for (const entry of [...upstreamSockets]) entry.socket.terminate();
  };
  const upstreamSocketCount = (deviceId?: string): number =>
    upstreamSockets.filter(
      (entry) =>
        entry.socket.readyState === WebSocket.OPEN &&
        (deviceId === undefined || entry.deviceId === deviceId),
    ).length;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method ?? 'GET',
        path: url.pathname,
        body,
        deviceId: req.headers['x-device-id'] as string | undefined,
        auth: req.headers.authorization as string | undefined,
      });
      const sendJson = (results: unknown) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({code: 'SUCCESS', results}));
      };
      if (url.pathname === '/devices') {
        if (req.method === 'POST') {
          let parsed: {device_id?: unknown} = {};
          try {
            parsed = JSON.parse(body || '{}') as {device_id?: unknown};
          } catch {
            parsed = {};
          }
          const deviceId = typeof parsed.device_id === 'string' && parsed.device_id
            ? parsed.device_id
            : `d-new-${connectionId}`;
          const created = {id: deviceId, jid: ownJid, state: 'logged_in'};
          devices.push(created as MockGowaDevice);
          sendJson(created);
          return;
        }
        if (devicesDown) {
          res.writeHead(500, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({code: 'GATEWAY_DOWN', message: `gateway ${name} down (test switch)`}));
          return;
        }
        sendJson(devices);
        return;
      }
      // Phase 5: GET /chats — one chat shared by both gateways (same jid,
      // gateway-tagged name) plus one gateway-private chat, so a test can
      // prove the unified inbox keeps the two copies apart by connection.
      if (url.pathname === '/chats' && req.method === 'GET') {
        const now = new Date().toISOString();
        const mkChat = (jid: string, chatName: string) => ({
          jid,
          name: chatName,
          last_message_time: now,
          ephemeral_expiration: 0,
          created_at: now,
          updated_at: now,
          archived: false,
        });
        sendJson({
          data: [
            mkChat('201000000001@s.whatsapp.net', `Chat on ${name}`),
            mkChat(
              `2010000000${connectionId === 'conn-a' ? '11' : '22'}@s.whatsapp.net`,
              `Only on ${name}`,
            ),
          ],
          pagination: {total: 2, limit: 100, offset: 0},
        });
        return;
      }
      const deviceDelete = /^\/devices\/([^/]+)$/.exec(url.pathname);
      if (deviceDelete && req.method === 'DELETE') {
        const deviceId = decodeURIComponent(deviceDelete[1]);
        const idx = devices.findIndex((dev) => dev.id === deviceId);
        if (idx === -1) {
          res.writeHead(404, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({code: 'NOT_FOUND', message: 'no such device'}));
          return;
        }
        devices.splice(idx, 1);
        sendJson({});
        return;
      }
      if (url.pathname === '/app/info') {
        sendJson({version: '9.9.9-' + connectionId, os: 'mock-' + name, name});
        return;
      }
      if (url.pathname === '/send/message' && req.method === 'POST') {
        messageSeq += 1;
        // Review fixes 2/3: a schedule id in the create response lets
        // the caller record ownership without a list scan — the id is
        // gateway-scoped (`sched-<connection>-<n>`), so a test can
        // prove which gateway the schedule was created on.
        sendJson({
          message_id: `msg-${connectionId}-${messageSeq}`,
          status: 'sent',
          schedule_id: `sched-${connectionId}-${messageSeq}`,
        });
        return;
      }
      const chatMessages = /^\/chat\/([^/]+)\/messages$/.exec(url.pathname);
      if (chatMessages && req.method === 'GET') {
        const jid = decodeURIComponent(chatMessages[1]);
        sendJson({
          data: [
            {
              id: `m-${connectionId}-1`,
              chat_jid: jid,
              sender_jid: ownJid,
              content: `hello from ${name}`,
              timestamp: new Date().toISOString(),
            },
          ],
          pagination: {total: 1, limit: 50, offset: 0},
          chat_info: {jid, name: `Chat on ${name}`},
        });
        return;
      }
      const chatHistory = /^\/chat\/([^/]+)\/history$/.exec(url.pathname);
      if (chatHistory && req.method === 'POST') {
        sendJson({data: [], pagination: {total: 0, limit: 0, offset: 0}});
        return;
      }
      const deviceLogin = /^\/devices\/([^/]+)\/login$/.exec(url.pathname);
      if (deviceLogin && req.method === 'GET') {
        sendJson({
          device_id: decodeURIComponent(deviceLogin[1]),
          qr_link: `/assets/qr-${connectionId}.png`,
          qr_duration: 30,
        });
        return;
      }
      const loginCode = /^\/devices\/([^/]+)\/login\/code$/.exec(url.pathname);
      if (loginCode && req.method === 'POST') {
        sendJson({device_id: decodeURIComponent(loginCode[1]), pair_code: `CODE-${connectionId}`});
        return;
      }
      const deviceLogout = /^\/devices\/([^/]+)\/logout$/.exec(url.pathname);
      if (deviceLogout && req.method === 'POST') {
        sendJson({});
        return;
      }
      const deviceReconnect = /^\/devices\/([^/]+)\/reconnect$/.exec(url.pathname);
      if (deviceReconnect && req.method === 'POST') {
        sendJson({});
        return;
      }
      const deviceStatus = /^\/devices\/([^/]+)\/status$/.exec(url.pathname);
      if (deviceStatus && req.method === 'GET') {
        sendJson({
          device_id: decodeURIComponent(deviceStatus[1]),
          is_logged_in: true,
          state: 'logged_in',
        });
        return;
      }
      if (url.pathname.startsWith('/assets/') && req.method === 'GET') {
        // Gateway-tagged bytes, so a Binary test can prove which gateway
        // served the asset.
        res.setHeader('Content-Type', 'application/octet-stream');
        res.end(`asset-bytes-${connectionId}:${url.pathname}`);
        return;
      }
      // Task 1.5 (S2) — gateway-tagged handlers for the bare-device
      // routes, so a test can prove WHICH gateway served a request for
      // a device id that exists on both gateways. Every response
      // carries `gateway: <connectionId>` (or the tag inside each
      // item). Write paths just acknowledge with the tag.
      if (url.pathname === '/user/my/privacy' && req.method === 'GET') {
        sendJson({privacy: {read_receipts: 'all'}, gateway: connectionId});
        return;
      }
      if (url.pathname === '/user/my/contacts' && req.method === 'GET') {
        sendJson({data: [{jid: ownJid, name: `Contact on ${name}`, gateway: connectionId}]});
        return;
      }
      if (url.pathname === '/user/avatar') {
        if (req.method === 'GET') {
          sendJson({url: `https://avatar.invalid/${connectionId}.jpg`, gateway: connectionId});
          return;
        }
        sendJson({gateway: connectionId});
        return;
      }
      if (url.pathname === '/user/info' && req.method === 'GET') {
        sendJson({jid: ownJid, name: `Info on ${name}`, gateway: connectionId});
        return;
      }
      if (url.pathname === '/user/check' && req.method === 'GET') {
        sendJson({exists: true, jid: ownJid, gateway: connectionId});
        return;
      }
      if (url.pathname === '/user/business-profile' && req.method === 'GET') {
        sendJson({jid: ownJid, description: `Business on ${name}`, gateway: connectionId});
        return;
      }
      if (url.pathname === '/user/pushname' && req.method === 'POST') {
        sendJson({gateway: connectionId});
        return;
      }
      if (url.pathname === '/user/my/newsletters' && req.method === 'GET') {
        sendJson({data: [{id: 'nl-1@newsletter', name: `Channel on ${name}`, gateway: connectionId}]});
        return;
      }
      if (url.pathname === '/user/my/groups' && req.method === 'GET') {
        sendJson({data: [{JID: '120363000000000001@g.us', Name: `Group on ${name}`, gateway: connectionId}]});
        return;
      }
      // Task 2.7 (U13): gateway-tagged group workspace endpoints, so a
      // test can prove info / participants / requests / invite-link were
      // fetched from exactly one gateway.
      if (url.pathname === '/group/info' && req.method === 'GET') {
        sendJson({JID: '120363000000000001@g.us', Name: `Group on ${name}`, gateway: connectionId});
        return;
      }
      if (url.pathname === '/group/participants' && req.method === 'GET') {
        sendJson({
          group_id: '120363000000000001@g.us',
          name: `Group on ${name}`,
          participants: [{jid: '111@s.whatsapp.net', name: `Member on ${name}`, gateway: connectionId}],
        });
        return;
      }
      if (url.pathname === '/group/participant-requests' && req.method === 'GET') {
        sendJson({
          data: [{jid: '222@s.whatsapp.net', name: `Requester on ${name}`, gateway: connectionId}],
        });
        return;
      }
      if (url.pathname === '/group/invite-link' && req.method === 'GET') {
        sendJson({
          invite_link: `https://chat.whatsapp.com/invite-${connectionId}`,
          gateway: connectionId,
        });
        return;
      }
      if (url.pathname === '/send/schedules' && req.method === 'GET') {
        sendJson({data: [], gateway: connectionId});
        return;
      }
      // Review fix 4: gateway-tagged pause/resume/cancel + PATCH, so a
      // test can prove a manage action reached exactly one gateway.
      const scheduleAction = /^\/send\/schedules\/([^/]+)\/(pause|resume|cancel)$/.exec(
        url.pathname,
      );
      if (scheduleAction && req.method === 'POST') {
        sendJson({
          gateway: connectionId,
          id: decodeURIComponent(scheduleAction[1]),
          action: scheduleAction[2],
        });
        return;
      }
      const schedulePatch = /^\/send\/schedules\/([^/]+)$/.exec(url.pathname);
      if (schedulePatch && req.method === 'PATCH') {
        sendJson({gateway: connectionId, id: decodeURIComponent(schedulePatch[1])});
        return;
      }
      const messageDownload = /^\/message\/([^/]+)\/download$/.exec(url.pathname);
      if (messageDownload && req.method === 'GET') {
        sendJson({file_path: `/statics/dl-${connectionId}.bin`, file_url: '', gateway: connectionId});
        return;
      }
      res.writeHead(404).end();
    });
  });
  const port = await listen(server);
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wssUpstream.handleUpgrade(req, socket, head, (ws) => {
      const deviceId = url.searchParams.get('device_id') ?? '';
      const entry: MockUpstreamSocket = {socket: ws, deviceId};
      upstreamSockets.push(entry);
      ws.on('close', () => {
        closedUpstreamCount += 1;
        const idx = upstreamSockets.indexOf(entry);
        if (idx !== -1) upstreamSockets.splice(idx, 1);
      });
      wssUpstream.emit('connection', ws);
    });
  });
  return {
    connectionId,
    name,
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    devices,
    requests,
    upstreamSockets,
    get closedUpstreamCount() {
      return closedUpstreamCount;
    },
    sendUpstream,
    closeUpstreamSockets,
    upstreamSocketCount,
    setDevicesDown: (down: boolean) => {
      devicesDown = down;
    },
    isDevicesDown: () => devicesDown,
    close: () =>
      new Promise<void>((resolve) => {
        for (const entry of [...upstreamSockets]) entry.socket.terminate();
        wssUpstream.close();
        server.close(() => resolve());
      }),
  };
}

export interface MockGowaPair {
  a: MockGowaServer;
  b: MockGowaServer;
  close: () => Promise<void>;
}

/** Start gateways A and B; both list device `d1` with a different JID. */
export async function startMockGowaPair(): Promise<MockGowaPair> {
  const a = await startOne('conn-a', 'gateway-a', '201000000101@s.whatsapp.net');
  const b = await startOne('conn-b', 'gateway-b', '201000000202@s.whatsapp.net');
  return {
    a,
    b,
    close: async () => {
      await a.close();
      await b.close();
    },
  };
}
