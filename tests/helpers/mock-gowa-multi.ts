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

export interface MockGowaServer {
  /** Test-side connection id ('conn-a' / 'conn-b'). */
  connectionId: string;
  /** Human label used in /app/info and in failure messages. */
  name: string;
  baseUrl: string;
  port: number;
  devices: MockGowaDevice[];
  requests: MockGowaRequest[];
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
        sendJson(devices);
        return;
      }
      if (url.pathname === '/app/info') {
        sendJson({version: '9.9.9-' + connectionId, os: 'mock-' + name, name});
        return;
      }
      if (url.pathname === '/send/message' && req.method === 'POST') {
        messageSeq += 1;
        sendJson({message_id: `msg-${connectionId}-${messageSeq}`, status: 'sent'});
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
      res.writeHead(404).end();
    });
  });
  const port = await listen(server);
  return {
    connectionId,
    name,
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    devices,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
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
