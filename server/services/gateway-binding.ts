import {listKnownDeviceIds} from '../db/config-repo.ts';
import {listGowaConnections} from '../db/gateway-registry-repo.ts';
import {GowaError} from '../errors.ts';
// The scoped-key shape is defined once in shared/gateway-identity.ts
// (importable by the frontend too); this module re-exports it.
export {parseScopedDeviceKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';

// Phase 1 (multi-gateway) — binding: the single resolver from a bare
// device id to its connection.
//
// Identity rule (specs/binding.md): the legal identity is the composite
// (connection_id, device_id). Nothing in this module guesses: an
// unspecified connection for a device known on several connections is a
// 400, never a silent pick of the first one.
//
// NOTE (phase 1 limit): the connection registry (gowa_connections) lands
// in phase 2, so "known on a connection" here means "present in the local
// device binding" (listKnownDeviceIds: aliases + user_device_access +
// chat_assignments + chat_sync_state). There is no enabled/disabled check
// yet — a disabled connection cannot exist until the registry exists.
// The transitional connection id is '' (pre-migration rows, see
// ARCH-PHASES.md).

export type DeviceConnectionCode =
  | 'DEVICE_CONNECTION_UNKNOWN'
  | 'DEVICE_CONNECTION_AMBIGUOUS'
  | 'CONNECTION_DEVICE_UNKNOWN';

/** Distinct connections that know this device, from the local binding. */
export function listDeviceConnections(deviceId: string): string[] {
  const clean = deviceId.trim();
  if (!clean) return [];
  const found = new Set<string>();
  for (const pair of listKnownDeviceIds()) {
    if (pair.deviceId === clean) found.add(pair.connectionId);
  }
  return Array.from(found).sort();
}

/**
 * Resolve which connection a device belongs to.
 *
 * - Explicit connectionId: the device must be known on that connection,
 *   else 404 CONNECTION_DEVICE_UNKNOWN.
 * - No connectionId: exactly one known connection resolves it; zero known
 *   is 404 DEVICE_CONNECTION_UNKNOWN; more than one is 400
 *   DEVICE_CONNECTION_AMBIGUOUS (the caller must specify the connection).
 */
export function resolveDeviceConnection(deviceId: string, connectionId?: string): string {
  const cleanDevice = deviceId.trim();
  if (connectionId !== undefined) {
    const cleanConnection = connectionId.trim();
    const known = listDeviceConnections(cleanDevice);
    if (!known.includes(cleanConnection)) {
      throw new GowaError(
        404,
        'CONNECTION_DEVICE_UNKNOWN',
        `الجهاز ${cleanDevice || '؟'} غير معروف على الاتصال ${cleanConnection || '؟'}`,
      );
    }
    return cleanConnection;
  }

  const known = listDeviceConnections(cleanDevice);
  if (known.length === 0) {
    throw new GowaError(
      404,
      'DEVICE_CONNECTION_UNKNOWN',
      `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
    );
  }
  if (known.length > 1) {
    throw new GowaError(
      400,
      'DEVICE_CONNECTION_AMBIGUOUS',
      `الجهاز ${cleanDevice} معروف على أكثر من اتصال — حدد الاتصال`,
      {connections: known},
    );
  }
  return known[0];
}

/**
 * Phase 2 (multi-gateway, transitional) — which connection's local rows
 * to clean when a device is deleted through DELETE /api/devices/:id,
 * which still carries no connection_id (phase 6 adds it).
 *
 * - Unknown device → null: no local rows exist by construction
 *   ("known" is derived from exactly those sources), so there is
 *   nothing to clean and the gateway delete still succeeds.
 * - Exactly one known connection → it.
 * - Several → the earliest-created one. The gateway client is still
 *   single-config in phase 2 (i.e. the first/migrated connection), so
 *   the device being deleted from the gateway is that connection's
 *   device. This is a documented transitional guess, NOT the strict
 *   rule of resolveDeviceConnection (which throws on ambiguity) — the
 *   strict rule returns in phase 6 when the route takes connection_id.
 */
export function resolveConnectionForDeviceDelete(deviceId: string): string | null {
  const known = listDeviceConnections(deviceId.trim());
  if (known.length === 0) return null;
  if (known.length === 1) return known[0];
  const createdAt = new Map(listGowaConnections().map((c) => [c.id, c.created_at]));
  const sorted = [...known].sort((a, b) =>
    (createdAt.get(a) ?? '').localeCompare(createdAt.get(b) ?? ''),
  );
  return sorted[0] ?? known[0];
}
