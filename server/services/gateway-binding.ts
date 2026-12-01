import {
  getGowaConfig,
  listKnownDeviceIds,
  defaultConnectionNameForUrl,
  getFirstEnabledConnectionId,
  getGowaConnection,
  listGowaConnections,
} from '../db.ts';
import type {PublicUser} from '../db.ts';

import {GowaError} from '../errors.ts';
import {hasDeviceAccess} from '../rbac.ts';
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
 * Phase 5, task 5.6 (A8): this '' target is part of the isolated legacy
 * path — drop date and rule live on TRANSITIONAL_CONNECTION_ID in
 * `shared/gateway-identity.ts`; do not add new '' targets.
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
export function resolveRoutingConnectionId(
  deviceId: string,
  connectionId?: string,
  // Stage 6 (F7): when supplied, the relay's live device index is
  // consulted before the default fallback — a device live on exactly
  // one connection routes there; live on several is ambiguous; live
  // nowhere falls through to the default (the gateway is the authority
  // for a first-use device). Send paths use resolveSendConnectionId
  // instead, which fails closed when the index says "nowhere".
  liveIndex?: LiveDeviceIndex,
): string {
  const cleanDevice = deviceId.trim();
  if (connectionId !== undefined && connectionId.trim() !== '') {
    return resolveDeviceConnection(cleanDevice, connectionId);
  }
  const known = listDeviceConnections(cleanDevice);
  if (known.length === 1) return known[0];
  if (known.length > 1) return resolveDeviceConnection(cleanDevice);
  if (liveIndex) {
    const live = liveConnectionsForDevice(cleanDevice, liveIndex);
    if (live.length === 1) return live[0];
    if (live.length > 1) return resolveDeviceConnection(cleanDevice);
  }
  // Task 1.5 (S2): the tail no longer guesses the default gateway for
  // an unknown device. With fewer than two enabled connections the
  // single one resolves it (the spec's documented exception — a
  // first-use device has no local rows yet); with two or more enabled
  // the caller must name the connection.
  const enabledCount = listGowaConnections().filter((c) => c.enabled).length;
  if (enabledCount >= 2) {
    throw new GowaError(
      404,
      'DEVICE_CONNECTION_UNKNOWN',
      `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
    );
  }
  return resolveDefaultConnectionId();
}

/**
 * Task 1.5 (S2) — the OWNED resolver for bare-device routes (account,
 * misc, schedules, groups, inbox-media): the connection a request is
 * served from is decided by what the CALLER holds, never by guessing.
 *
 * - Explicit connectionId: strict — the device must be known on it
 *   (404 CONNECTION_DEVICE_UNKNOWN) AND the caller must hold the pair
 *   (else 404 DEVICE_CONNECTION_UNKNOWN: the device is unknown *to
 *   this user* — its existence on another connection is never leaked).
 * - Bare request: resolve only to the single connection where the
 *   device is known AND the caller holds the pair. Zero or several
 *   candidates → 404 DEVICE_CONNECTION_UNKNOWN (never a guess, never
 *   400-ambiguous on these routes — the caller must name the
 *   connection, or hold exactly one pair for the device).
 * - Unknown device (no local rows at all): the spec's only exception —
 *   with fewer than two enabled connections the single one resolves
 *   it (first-use devices have no local rows yet); with two or more
 *   enabled, 404. Zero enabled → resolveDefaultConnectionId() (the
 *   legacy '' scope, pre-migration behaviour).
 *
 * Callers keep their `assertDeviceAccess` (403 when the caller holds
 * no pair for the device at all); this resolver decides WHICH of the
 * held connections serves the request.
 */
export function resolveOwnedDeviceConnection(
  user: Pick<PublicUser, 'allowed_device_ids' | 'allowed_device_pairs'>,
  deviceId: string,
  connectionId?: string,
): string {
  const cleanDevice = deviceId.trim();
  if (connectionId !== undefined && connectionId.trim() !== '') {
    const cleanConnection = resolveDeviceConnection(cleanDevice, connectionId);
    if (!hasDeviceAccess(user, cleanDevice, cleanConnection)) {
      throw new GowaError(
        404,
        'DEVICE_CONNECTION_UNKNOWN',
        `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
      );
    }
    return cleanConnection;
  }

  const known = listDeviceConnections(cleanDevice);
  const candidates = known.filter((conn) => hasDeviceAccess(user, cleanDevice, conn));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    throw new GowaError(
      404,
      'DEVICE_CONNECTION_UNKNOWN',
      `الجهاز ${cleanDevice} معروف على أكثر من اتصال — حدد الاتصال`,
      {connections: [...candidates].sort()},
    );
  }
  // Zero candidates: either the device is unknown locally (first-use)
  // or it is known only on connections the caller does not hold.
  if (known.length > 0) {
    throw new GowaError(
      404,
      'DEVICE_CONNECTION_UNKNOWN',
      `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
    );
  }
  const enabledCount = listGowaConnections().filter((c) => c.enabled).length;
  if (enabledCount >= 2) {
    throw new GowaError(
      404,
      'DEVICE_CONNECTION_UNKNOWN',
      `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
    );
  }
  return resolveDefaultConnectionId();
}

/**
 * Stage 6 (F7) — the relay's live per-connection device index: which
 * device ids each connection currently has a live upstream socket for.
 * Built from `wsBridge.listUpstreamConnections()` (no DB, no gateway
 * call). A device the relay sees live is real even when it has no local
 * rows yet; a device on no live connection and with no local rows is
 * unknown, and send paths must fail closed on it.
 */
export type LiveDeviceIndex = Map<string, Set<string>>;

export function buildLiveDeviceIndex(
  connections: Array<{connection_id: string; upstream_devices: string[]}>,
): LiveDeviceIndex {
  const index: LiveDeviceIndex = new Map();
  for (const conn of connections) {
    if (!conn.connection_id) continue;
    index.set(conn.connection_id, new Set(conn.upstream_devices.filter(Boolean)));
  }
  return index;
}

/**
 * Stage 6 (F7 follow-up): an index that lists NO device on any connection
 * carries no information at all — the upstream WS has not announced any
 * device yet (or the mock never does) — so it must NOT fail closed. Only a
 * populated index (at least one device listed somewhere) can say "this
 * device is nowhere".
 */
export function liveIndexHasAnyDevice(liveIndex?: LiveDeviceIndex): boolean {
  if (!liveIndex) return false;
  for (const devices of liveIndex.values()) {
    if (devices.size > 0) return true;
  }
  return false;
}

/** Connections in the live index that currently carry this device. */
export function liveConnectionsForDevice(deviceId: string, liveIndex?: LiveDeviceIndex): string[] {
  if (!liveIndex) return [];
  const clean = deviceId.trim();
  if (!clean) return [];
  const found: string[] = [];
  for (const [connectionId, devices] of liveIndex) {
    if (devices.has(clean)) found.push(connectionId);
  }
  return found.sort();
}

/**
 * Stage 6 (F7) — fail-closed routing for SEND paths (and other
 * device-scoped writes that must never guess a gateway).
 *
 * - Explicit connectionId: strict (`resolveDeviceConnection`).
 * - Exactly one locally-known connection: it.
 * - Several locally-known without one specified: 400 AMBIGUOUS.
 * - Zero locally-known: consult the live index — exactly one live
 *   connection carries it → that one; several → 400 AMBIGUOUS;
 *   none → 404 DEVICE_CONNECTION_UNKNOWN (never the default gateway).
 *   With NO live index available — or an index that lists no device at
 *   all (no information yet) — the caller cannot distinguish "unknown"
 *   from "not yet seen", so it falls back to the legacy default — BUT
 *   only when the registry holds fewer than two enabled connections.
 *   With two or more enabled connections an empty index fails closed
 *   (404): guessing the default gateway would send on the wrong
 *   gateway. The gateway itself is then the authority (see
 *   resolveRoutingConnectionId) only in the single-connection case.
 */
export function resolveSendConnectionId(
  deviceId: string,
  connectionId?: string,
  liveIndex?: LiveDeviceIndex,
): string {
  const cleanDevice = deviceId.trim();
  if (connectionId !== undefined && connectionId.trim() !== '') {
    return resolveDeviceConnection(cleanDevice, connectionId);
  }
  const known = listDeviceConnections(cleanDevice);
  if (known.length === 1) return known[0];
  if (known.length > 1) return resolveDeviceConnection(cleanDevice);
  if (!liveIndexHasAnyDevice(liveIndex)) {
    // Stage 6 convergence (F7): an empty live index carries no
    // information — but with two or more enabled connections the
    // default gateway is a GUESS, not a fallback. Fail closed.
    // Task 1.5 (S2): this is the same single-resolution rule as
    // resolveOwnedDeviceConnection — behaviour unchanged here, the
    // rule is now stated once in the S2 terms (fewer than two enabled
    // connections may resolve; two or more must 404).
    const enabledCount = listGowaConnections().filter((c) => c.enabled).length;
    if (enabledCount >= 2) {
      throw new GowaError(
        404,
        'DEVICE_CONNECTION_UNKNOWN',
        `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
      );
    }
    return resolveDefaultConnectionId();
  }
  const live = liveConnectionsForDevice(cleanDevice, liveIndex);
  if (live.length === 1) return live[0];
  if (live.length > 1) {
    throw new GowaError(
      400,
      'DEVICE_CONNECTION_AMBIGUOUS',
      `الجهاز ${cleanDevice} معروف على أكثر من اتصال — حدد الاتصال`,
      {connections: live},
    );
  }
  throw new GowaError(
    404,
    'DEVICE_CONNECTION_UNKNOWN',
    `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
  );
}

/**
 * Stage 6 (F3) — the connection a device-scoped LOCAL DB write goes to,
 * STRICT: unlike `resolveWriteConnectionId` (phase 5, never throws) this
 * throws 400 DEVICE_CONNECTION_AMBIGUOUS when the device is known on
 * several connections and none was given — a state write must never land
 * under a guessed scope. Explicit connectionId is strict (404 when the
 * device is unknown on it).
 *
 * Contract (review fix, phase 3, item 7 — the old header still claimed
 * a device with no local rows "writes under ''", which is no longer
 * true since Task 3.2 (D5) added the connection FK):
 *
 * - Explicit connectionId given → `resolveDeviceConnection` (404
 *   DEVICE_CONNECTION_UNKNOWN when the device is unknown on it).
 * - No connection given, device known on exactly one REAL connection
 *   → that connection.
 * - No connection given, device known on 2+ real connections → 400
 *   DEVICE_CONNECTION_AMBIGUOUS.
 * - No connection given, device known nowhere:
 *   - a legacy '' row exists for it → '' (the backfill stamps those
 *     rows to the migrated connection; a WRITE under '' fails loudly
 *     via the FK — that is the backfill's job, not this resolver's);
 *   - otherwise, exactly one ENABLED connection → it (first-use
 *     exception: a fresh device is gateway-real but locally
 *     unrecorded — business-hours defaults for a new device, notes on
 *     a fresh chat, a lifecycle claim, and the assign-chat setup all
 *     legitimately arrive with zero local rows);
 *   - otherwise, 2+ enabled connections → 404
 *     DEVICE_CONNECTION_UNKNOWN (the caller must name one);
 *   - otherwise, ZERO connections at all → '' so reads (notes,
 *     lifecycle) keep working on a gateway-less install; a write
 *     under it fails loudly via the FK.
 *
 * Callers that MUST fail closed on an unknown device — sends — do not
 * use this resolver: they use resolveSendConnectionId, which consults
 * the live per-connection device index and 404s when the device is
 * nowhere.
 */
export function resolveWriteConnectionIdStrict(
  deviceId: string,
  connectionId?: string,
): string {
  const cleanDevice = deviceId.trim();
  if (connectionId !== undefined && connectionId.trim() !== '') {
    return resolveDeviceConnection(cleanDevice, connectionId);
  }
  const known = listDeviceConnections(cleanDevice);
  const real = known.filter((id) => id !== '');
  if (real.length === 1) return real[0];
  if (real.length > 1) {
    throw new GowaError(
      400,
      'DEVICE_CONNECTION_AMBIGUOUS',
      `الجهاز ${cleanDevice} معروف على أكثر من اتصال — حدد الاتصال`,
      {connections: real},
    );
  }
  // A legacy '' entry means the device's existing state lives under the
  // transitional scope — keep returning '' for reads (the backfill
  // stamps it at boot when the owner is unambiguous). A write there
  // fails loudly via the FK (task 3.2, D5); that is the backfill's job,
  // not this resolver's.
  if (known.includes('')) return '';
  // Task 3.2 (D5): the device is known nowhere — there is no scope to
  // write under. Returning '' here used to land the write under the
  // transitional scope, but the FK now refuses new '' rows, so the old
  // fallback only produced a 500 whenever a gateway existed. Fail
  // closed instead when there IS a gateway to name: with a single
  // enabled connection it resolves there (the first-use exception,
  // mirroring resolveRoutingConnectionId); with two or more the caller
  // must name one (404). With NO connection at all there is nothing to
  // name — '' stays the scope so reads (notes, lifecycle) keep working
  // on a gateway-less install; a write under it fails loudly via the FK.
  const enabled = listGowaConnections().filter((c) => c.enabled);
  if (enabled.length === 1) return enabled[0].id;
  if (enabled.length === 0) return '';
  throw new GowaError(
    404,
    'DEVICE_CONNECTION_UNKNOWN',
    `لا يوجد اتصال معروف للجهاز ${cleanDevice || '؟'}`,
  );
}
/**
 * Phase 5 (multi-gateway) — the lenient write resolver, kept for
 * callers that cannot fail the request on ambiguity (it never throws:
 * ambiguous → '' transitional scope). New state routes use
 * `resolveWriteConnectionIdStrict` instead.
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
 * Stage 6 convergence — which connection's local rows to clean when a
 * device is deleted through DELETE /api/devices/:id.
 *
 * - Unknown device → null: no local rows exist by construction
 *   ("known" is derived from exactly those sources), so there is
 *   nothing to clean and the gateway delete still succeeds.
 * - Exactly one known connection → it.
 * - Several, with no explicit connection → 400
 *   DEVICE_CONNECTION_AMBIGUOUS. The phase-2 earliest-created guess is
 *   gone: deleting the wrong connection's copy is not a transitional
 *   behaviour, it is data loss. The route takes ?connection_id=.
 * - An explicit connection is strict (404 when the device is unknown
 *   on it); the live index is consulted before any local guess, and a
 *   device on no live connection and with no local rows is unknown
 *   (null) — the route then 404s instead of deleting from the default
 *   gateway.
 */
export function resolveConnectionForDeviceDelete(
  deviceId: string,
  connectionId?: string,
  liveIndex?: LiveDeviceIndex,
): string | null {
  const cleanDevice = deviceId.trim();
  // Stage 6 (F7): an explicit connection is strict; otherwise the live
  // index is consulted before any local guess, and a device on no live
  // connection and with no local rows is unknown (null) — the route
  // then 404s instead of deleting from the default gateway.
  if (connectionId !== undefined && connectionId.trim() !== '') {
    return resolveDeviceConnection(cleanDevice, connectionId);
  }
  const known = listDeviceConnections(cleanDevice);
  if (known.length === 0) {
    if (!liveIndex) return null;
    const live = liveConnectionsForDevice(cleanDevice, liveIndex);
    if (live.length === 1) return live[0];
    if (live.length > 1) {
      throw new GowaError(
        400,
        'DEVICE_CONNECTION_AMBIGUOUS',
        `الجهاز ${cleanDevice} معروف على أكثر من اتصال — حدد الاتصال`,
        {connections: live},
      );
    }
    return null;
  }
  if (known.length === 1) return known[0];
  throw new GowaError(
    400,
    'DEVICE_CONNECTION_AMBIGUOUS',
    `الجهاز ${cleanDevice} معروف على أكثر من اتصال — حدد الاتصال`,
    {connections: [...known].sort()},
  );
}
