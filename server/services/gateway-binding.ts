import {getGowaConfig, listKnownDeviceIds} from '../db/config-repo.ts';
import {
  defaultConnectionNameForUrl,
  getFirstEnabledConnectionId,
  getGowaConnection,
  listGowaConnections,
} from '../db/gateway-registry-repo.ts';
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
  // Phase 3: '' is TRANSITIONAL_CONNECTION_ID — "connection
  // unrecorded", not a real gateway. Runtime writers that have not
  // been migrated yet (lifecycle auto-claim, sync state) still stamp
  // '' rows, so a device routinely ends up known on '' AND on its real
  // connection (the send flow itself does this: the guard resolves the
  // real connection, then the policy auto-claim writes a '' assignment
  // row, then the send fetch re-resolves). A '' row carries no
  // information about WHICH gateway the device is on, so it must never
  // make the device ambiguous against — or shadow — a real connection.
  // It only counts when it is the ONLY thing known (the legacy
  // single-gateway case, which routes through the legacy config).
  const real = Array.from(found).filter((id) => id !== '');
  return (real.length > 0 ? real : Array.from(found)).sort();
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
 * Phase 3 (multi-gateway) — the default connection for device-less
 * calls (device lists, directory scans, the WS relay's reconcile):
 * the first ENABLED connection in insertion order, or '' (the
 * transitional/legacy id) when the registry holds no enabled
 * connection. '' routes through the legacy `getGowaConfig()` read,
 * which is exactly the pre-phase-3 behaviour.
 *
 * TRANSITIONAL until phase 5: the unified inbox / device lists merge
 * every enabled connection there (Promise.allSettled); until then a
 * list call reads the default connection only, by explicit choice —
 * never by an implicit global config.
 */
export function resolveDefaultConnectionId(): string {
  return getFirstEnabledConnectionId() ?? '';
}

/**
 * Phase 5 (multi-gateway) — the display name of one connection for lists
 * and error bars: the registry name, or the legacy default name for the
 * transitional '' connection (hostname of the legacy URL, else '').
 */
export function getConnectionDisplayName(connectionId: string): string {
  if (!connectionId) {
    const url = getGowaConfig().url?.trim() ?? '';
    return url ? defaultConnectionNameForUrl(url) : '';
  }
  return getGowaConnection(connectionId)?.name ?? connectionId;
}

/**
 * Phase 5 (multi-gateway) — every ENABLED connection as a fetch target for
 * the unified inbox / device lists, in registry order. Disabled
 * connections are never targets (their chats are hidden, their devices
 * come from the local cache only — see connection-device-list.ts).
 *
 * Legacy fallback: when the registry holds NO connection at all (a
 * pre-migration database), the single legacy config is the one target
 * (id ''), so the old single-gateway behaviour is preserved. When the
 * registry exists but every connection is disabled, the list is empty —
 * the caller reports "no enabled connections" instead of fetching.
 */
export function listEnabledConnectionTargets(): Array<{id: string; name: string}> {
  const all = listGowaConnections();
  const enabled = all.filter((c) => c.enabled);
  if (enabled.length > 0) return enabled.map((c) => ({id: c.id, name: c.name}));
  if (all.length > 0) return [];
  const legacyUrl = getGowaConfig().url?.trim() ?? '';
  if (!legacyUrl) return [];
  return [{id: '', name: defaultConnectionNameForUrl(legacyUrl)}];
}

/**
 * Phase 3 (multi-gateway) — which connection a device-scoped gateway
 * call goes to. Every device-scoped `gowaFetch` call site resolves
 * through this helper (or the strict `resolveDeviceConnection` when it
 * already holds an explicit connection id).
 *
 * - Explicit connectionId: strict — the device must be known on it
 *   (`resolveDeviceConnection`, 404/400 as pinned in phase 1).
 * - Exactly one locally-known connection: it (a '' result is the
 *   transitional id and routes to the legacy/first-enabled config).
 * - Known on several without one specified: 400
 *   DEVICE_CONNECTION_AMBIGUOUS — never a silent pick.
 * - Not known locally at all: '' (the default/legacy connection).
 *   DEVIATION from specs/binding.md (recorded in ARCH-PHASES.md):
 *   the spec says zero known → 404 DEVICE_CONNECTION_UNKNOWN, but a
 *   strict 404 here would break every first-use flow — a fresh device
 *   has no local rows (no alias, assignment or sync state) until it is
 *   used, so QR/login/status/send on it would 404 before the gateway
 *   is ever asked. The gateway itself is the authority for an
 *   unbound device: it answers 404 when the id does not exist there.
 *   Phase 6 makes connection_id explicit on device creation and on
 *   the routes, and phase 4 gives the relay a live per-connection
 *   device index; either can tighten this fallback to a live probe.
 */
export function resolveRoutingConnectionId(deviceId: string, connectionId?: string): string {
  const cleanDevice = deviceId.trim();
  if (connectionId !== undefined && connectionId.trim() !== '') {
    return resolveDeviceConnection(cleanDevice, connectionId);
  }
  const known = listDeviceConnections(cleanDevice);
  if (known.length === 1) return known[0];
  if (known.length > 1) return resolveDeviceConnection(cleanDevice);
  return resolveDefaultConnectionId();
}

/**
 * Phase 5 (multi-gateway) — the connection a device-scoped LOCAL DB
 * write goes to. The chat-state routes (clear/delete/pin/archive/block/
 * favourite/mute/read/unread) carry no connection in the URL, but their
 * writers stamp rows under a connection id and the scoped readers only
 * match that id (or the '' fallback): writing under '' while the live
 * row sits under a real connection id silently misses it (clear left
 * `has_messages=1` in the empty-conversation regression).
 *
 * Unlike `resolveRoutingConnectionId`, this NEVER throws: a write must
 * not fail the request when the device is ambiguous (known on two
 * connections) — it falls back to '' (the transitional scope), which
 * the readers treat as the fallback for every connection.
 */
export function resolveWriteConnectionId(deviceId: string): string {
  try {
    return resolveRoutingConnectionId(deviceId);
  } catch {
    return '';
  }
}

/**
 * Phase 3.4 — fail fast on a connection that is already known to be
 * down, WITHOUT any network call to it. The registry status is the
 * diagnostic record of the last probe/reconciliation
 * (specs/registry.md lifecycle): a connection only becomes
 * 'unreachable'/'auth_failed' after a real failed check, and returns
 * to 'connected'/'unknown' on the next successful probe or on
 * re-enable — a user can clear a stale status by re-testing the
 * connection from Settings. '' (legacy/transitional) has no registry
 * row to consult, so it never blocks here; the live check that
 * follows is the authority for it.
 */
export function assertConnectionReachable(connectionId: string): void {
  const clean = connectionId.trim();
  if (!clean) return;
  const conn = getGowaConnection(clean);
  if (!conn) {
    throw new GowaError(404, 'CONNECTION_NOT_FOUND', `الاتصال ${clean} غير موجود`, undefined, clean);
  }
  if (!conn.enabled) {
    throw new GowaError(503, 'CONNECTION_DISABLED', `الاتصال «${conn.name}» معطّل`, undefined, clean);
  }
  if (conn.status === 'unreachable' || conn.status === 'auth_failed') {
    throw new GowaError(
      502,
      'CONNECTION_UNREACHABLE',
      `الاتصال «${conn.name}» غير متاح حالياً${conn.last_error ? ` — ${conn.last_error}` : ''}؛ أعد اختبار الاتصال من الإعدادات`,
      undefined,
      clean,
    );
  }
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
