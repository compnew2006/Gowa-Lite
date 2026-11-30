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
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    requests.push({method: req.method ?? 'GET', path: url.pathname});
    if (url.pathname === '/devices') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({code: 'SUCCESS', results: devices}));
      return;
    }
    if (url.pathname === '/app/info') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          code: 'SUCCESS',
          results: {version: '9.9.9-' + connectionId, os: 'mock-' + name, name},
        }),
      );
      return;
    }
    res.writeHead(404).end();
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
