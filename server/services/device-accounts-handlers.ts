/**
 * Device listing route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/devices.ts` — the register function
 * there only wires these handlers now. No behaviour change.
 */
import type {Response} from 'express';
import {getAccountAlias, getAccountAliases, listKnownDeviceIds} from '../db.ts';
import {handleRouteError} from '../middleware/auth.ts';
import {filterAllowedDevices} from '../rbac.ts';
import {resolveAccountDisplayName} from './chat-sync.ts';
import {listDevicesForAllConnections, flattenAllowedConnectionDevices} from './connection-device-list.ts';
import {getConnectionDisplayName} from './gateway-binding.ts';
import type {GowaDevice} from '../gowa-client.ts';
import type {AuthedRequest} from '../types.ts';

export async function listUnifiedAccounts(req: AuthedRequest, res: Response): Promise<void> {
  const aliases = getAccountAliases();
  try {
    // Phase 5: every enabled connection is listed live (Promise.allSettled
    // in listDevicesForAllConnections); a down connection falls back to
    // its cached devices, a disabled one contributes cached devices only.
    // The same device id on two connections appears twice, tagged.
    const {perConnection} = await listDevicesForAllConnections({includeDisabledCached: true});
    const summary = flattenAllowedConnectionDevices(req.user!, perConnection, (device, entry) => ({
      id: device.id,
      display_name: resolveAccountDisplayName(device, aliases, entry.connectionId),
      phone_number: device.phone_number ?? null,
      state: device.state,
      jid: device.jid ?? null,
      connection_id: entry.connectionId,
      connection_name: entry.connectionName,
      source: entry.source,
      connection_status: entry.connection_status,
    }));
    res.json({code: 'SUCCESS', message: 'ok', results: summary});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function listAssignableAccounts(req: AuthedRequest, res: Response): Promise<void> {
  const aliases = getAccountAliases();
  const knownIds = listKnownDeviceIds();

  // Phase 5: every enabled connection is listed live (isolated — one
  // down connection never fails the list); a down connection falls
  // back to its cached devices, a disabled one contributes cached
  // devices only. The same device id on two connections appears twice,
  // tagged per connection.
  const {perConnection, connectionErrors} = await listDevicesForAllConnections({
    timeoutMs: 5_000,
    includeDisabledCached: true,
  });
  const gowaReachable = perConnection.some((entry) => entry.source === 'live');
  const errorMessage = connectionErrors[0]?.message;

  const byKey = new Map<
    string,
    {
      id: string;
      display_name: string;
      phone_number: string | null;
      state: GowaDevice['state'];
      jid: string | null;
      source: 'live' | 'cached';
      connection_id: string;
      connection_name: string;
      connection_status: 'connected' | 'unreachable' | 'disabled';
    }
  >();

  for (const entry of perConnection) {
    for (const dev of entry.devices) {
      byKey.set(`${entry.connectionId}::${dev.id}`, {
        id: dev.id,
        display_name: resolveAccountDisplayName(dev, aliases, entry.connectionId),
        phone_number: dev.phone_number ?? null,
        state: dev.state,
        jid: dev.jid ?? null,
        source: entry.source,
        connection_id: entry.connectionId,
        connection_name: entry.connectionName,
        connection_status: entry.connection_status,
      });
    }
  }

  // Cached known devices with no live or fallback entry yet (a device
  // known locally but no longer listed by its gateway). Its connection
  // keeps the listing's status when known, else 'unreachable'.
  const statusByConnection = new Map(
    perConnection.map((entry) => [entry.connectionId, entry.connection_status]),
  );
  for (const {connectionId, deviceId: id} of knownIds) {
    const key = `${connectionId}::${id}`;
    if (byKey.has(key)) continue;
    // A '' (transitional) pair is connection-ambiguous: when the same
    // bare device id is already listed under a real connection, the ''
    // shadow row would duplicate it (dev-1 twice in the phase-9
    // regression). Skip it — the device is represented already. When
    // no real connection lists it, the '' row is still added below,
    // preserving the no-connection fallback.
    if (connectionId === '') {
      const represented = Array.from(byKey.keys()).some((k) => k.endsWith(`::${id}`));
      if (represented) continue;
    }
    byKey.set(key, {
      id,
      display_name: aliases[`${connectionId}::${id}`] ?? aliases[id] ?? id,
      phone_number: null,
      state: 'disconnected',
      jid: null,
      source: 'cached',
      connection_id: connectionId,
      connection_name: getConnectionDisplayName(connectionId),
      connection_status: statusByConnection.get(connectionId) ?? 'unreachable',
    });
  }

  const accounts = filterAllowedDevices(req.user!, Array.from(byKey.values()));
  res.json({
    code: 'SUCCESS',
    message: 'ok',
    results: {
      gowa_reachable: gowaReachable,
      error_message: errorMessage,
      connection_errors: connectionErrors,
      accounts,
    },
  });
}

export async function listDevices(req: AuthedRequest, res: Response): Promise<void> {
  try {
    const aliases = getAccountAliases();
    // Phase 5: every enabled connection is listed live (isolated —
    // one down connection never fails the list); a down connection
    // falls back to its cached devices, a disabled one contributes
    // cached devices only. The same device id on two connections
    // appears twice, tagged.
    const {perConnection, connectionErrors} = await listDevicesForAllConnections({
      includeDisabledCached: true,
    });
    const enriched = flattenAllowedConnectionDevices(req.user!, perConnection, (device, entry) => ({
      ...device,
      alias: getAccountAlias(device.id, entry.connectionId),
      resolved_name: resolveAccountDisplayName(device, aliases, entry.connectionId),
      connection_id: entry.connectionId,
      connection_name: entry.connectionName,
      source: entry.source,
      connection_status: entry.connection_status,
    }));
    res.json({code: 'SUCCESS', message: 'ok', results: enriched, connection_errors: connectionErrors});
  } catch (err) {
    handleRouteError(res, err);
  }
}
