import type {Express, Request, Response} from 'express';
import {db} from '../db/connection.ts';
import {listGowaConnections} from '../db/gateway-registry-repo.ts';
import {gowaFetch} from '../gowa-client.ts';

/**
 * Task 4.2 (R6) — health/readiness endpoints for external monitors.
 *
 * - GET /health: the process is alive. No auth, no secrets, no DB touch —
 *   a monitor uses it to tell "process alive" apart from "ready to serve".
 * - GET /ready: the DB answers AND every enabled gateway answers
 *   /devices within a short timeout. A locked DB or a down gateway
 *   returns 503 with the per-connection status, so the monitor can tell
 *   which leg is down. Disabled connections are listed as `disabled`
 *   and do not affect readiness (they are off by choice).
 */
export const HEALTH_GATEWAY_TIMEOUT_MS = 3_000;

export function checkDatabaseHealth(): boolean {
  try {
    db.prepare('SELECT 1 AS ok').get();
    return true;
  } catch {
    return false;
  }
}

export type GatewayHealthStatus = 'reachable' | 'unreachable' | 'disabled';

export interface ConnectionHealth {
  connection_id: string;
  connection_name: string;
  status: GatewayHealthStatus;
}

async function checkGatewayHealth(connectionId: string): Promise<boolean> {
  try {
    await gowaFetch<unknown[]>('/devices', {connectionId, timeoutMs: HEALTH_GATEWAY_TIMEOUT_MS});
    return true;
  } catch {
    return false;
  }
}

export interface HealthRouteOptions {
  /** Test seam: replace the DB probe (default: SELECT 1 on the live DB). */
  databaseCheck?: () => boolean;
  /** Test seam: replace the per-gateway /devices probe. */
  gatewayCheck?: (connectionId: string) => Promise<boolean>;
}

export function registerHealthRoutes(app: Express, options: HealthRouteOptions = {}): void {
  const databaseCheck = options.databaseCheck ?? checkDatabaseHealth;
  const gatewayCheck = options.gatewayCheck ?? checkGatewayHealth;

  app.get('/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({status: 'ok', uptime_sec: Math.floor(process.uptime())});
  });

  app.get('/ready', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    let databaseOk = false;
    try {
      databaseOk = databaseCheck();
    } catch {
      databaseOk = false;
    }
    const connections: ConnectionHealth[] = [];
    for (const conn of listGowaConnections()) {
      if (!conn.enabled) {
        connections.push({connection_id: conn.id, connection_name: conn.name, status: 'disabled'});
        continue;
      }
      let reachable = false;
      try {
        reachable = await gatewayCheck(conn.id);
      } catch {
        reachable = false;
      }
      connections.push({
        connection_id: conn.id,
        connection_name: conn.name,
        status: reachable ? 'reachable' : 'unreachable',
      });
    }
    const gatewaysOk = connections.every((c) => c.status !== 'unreachable');
    const ready = databaseOk && gatewaysOk;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      database: databaseOk ? 'ok' : 'error',
      connections,
    });
  });
}
