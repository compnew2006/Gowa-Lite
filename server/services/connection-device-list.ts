import {listKnownDeviceIds} from '../db.ts';
import {listGowaConnections} from '../db/gateway-registry-repo.ts';
import {GowaError, gowaFetch, type GowaDevice} from '../gowa-client.ts';
import {getAccountAlias} from '../db/config-repo.ts';
import {listEnabledConnectionTargets} from './gateway-binding.ts';
/**
 * Per-connection device listing (multi-gateway, phase 5).
 *
 * One `/devices` fetch per ENABLED connection, isolated with
 * `Promise.allSettled`: a down connection produces a `connection_errors`
 * entry and never fails the whole list. Disabled connections are never
 * fetched live — their devices come from the local cache only, marked
 * `disconnected` (`source: 'cached'`, `connection_status: 'disabled'`).
 * An enabled connection whose live fetch fails also falls back to its
 * cached known devices (`source: 'cached'`, `connection_status:
 * 'unreachable'`), so the accounts surface keeps showing the device
 * instead of dropping it silently.
 */

export interface ConnectionErrorEntry {
  connection_id: string;
  connection_name: string;
  message: string;
}

export interface ConnectionDevicesResult {
  connectionId: string;
  connectionName: string;
  /**
   * Live devices, or the cached known devices when the live fetch failed /
   * the connection is disabled. Every device is tagged with the connection
   * it came from (Stage 6, F2) so filterAllowedDevices enforces
   * (connection, device) pairs instead of bare device ids.
   */
  devices: Array<GowaDevice & {connection_id: string}>;
  source: 'live' | 'cached';
  connection_status: 'connected' | 'unreachable' | 'disabled';
  /** Live-fetch failure message, when the live fetch was attempted and failed. */
  error?: string;
}

export interface ConnectionDevicesListing {
  perConnection: ConnectionDevicesResult[];
  /** One entry per enabled connection whose live `/devices` fetch failed. */
  connectionErrors: ConnectionErrorEntry[];
}

function cachedDevicesForConnection(connectionId: string): GowaDevice[] {
  const known = listKnownDeviceIds().filter((p) => p.connectionId === connectionId);
  return known.map((p) => ({
    id: p.deviceId,
    state: 'disconnected',
    created_at: '',
    display_name: getAccountAlias(p.deviceId, connectionId) || undefined,
  }));
}

function fetchErrorMessage(err: unknown): string {
  if (err instanceof GowaError) return err.message;
  if (err instanceof Error) return err.message;
  return 'تعذر الاتصال بالبوابة';
}

/**
 * Fetch `/devices` for every enabled connection (plus the cached-only
 * devices of disabled connections when `includeDisabledCached` is set).
 * Never throws for a single down connection — failures land in
 * `connectionErrors` and in the per-connection `error` field.
 */
export async function listDevicesForAllConnections(options?: {
  timeoutMs?: number;
  includeDisabledCached?: boolean;
}): Promise<ConnectionDevicesListing> {
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const targets = listEnabledConnectionTargets();
  const settled = await Promise.allSettled(
    targets.map(async (target) => ({
      target,
      devices:
        (await gowaFetch<GowaDevice[]>('/devices', {
          connectionId: target.id,
          timeoutMs,
        })) ?? [],
    })),
  );

  const perConnection: ConnectionDevicesResult[] = [];
  const connectionErrors: ConnectionErrorEntry[] = [];
  // Promise.allSettled preserves input order, so index i is targets[i].
  for (let i = 0; i < settled.length; i += 1) {
    const entry = settled[i]!;
    const target = targets[i]!;
    if (entry.status === 'fulfilled') {
      perConnection.push({
        connectionId: target.id,
        connectionName: target.name,
        devices: entry.value.devices.map((d) => ({...d, connection_id: target.id})),
        source: 'live',
        connection_status: 'connected',
      });
    } else {
      const message = fetchErrorMessage(entry.reason);
      connectionErrors.push({
        connection_id: target.id,
        connection_name: target.name,
        message,
      });
      perConnection.push({
        connectionId: target.id,
        connectionName: target.name,
        devices: cachedDevicesForConnection(target.id).map((d) => ({...d, connection_id: target.id})),
        source: 'cached',
        connection_status: 'unreachable',
        error: message,
      });
    }
  }

  if (options?.includeDisabledCached) {
    for (const conn of listGowaConnections().filter((c) => !c.enabled)) {
      perConnection.push({
        connectionId: conn.id,
        connectionName: conn.name,
        devices: cachedDevicesForConnection(conn.id).map((d) => ({...d, connection_id: conn.id})),
        source: 'cached',
        connection_status: 'disabled',
      });
    }
  }

  return {perConnection, connectionErrors};
}
