// Phase 4 (arch-simplify + multi-gateway): upstream half of the WS
// bridge — one sub-relay per GOWA connection. Split out of
// server/ws-bridge.ts in arch-simplify phase 4; multi-gateway phase 4
// turns the single relay into a registry:
//   Map<connectionId, PerConnectionRelay>
// Each sub-relay owns its upstreamSockets, upstreamDevices,
// reconnectTimers and reconnect state, reconciles its own connection
// independently every 15s (via the client hub tick), and tracks its
// own status in memory. The relay reaches connected browsers only
// through the injected broadcast callback; it never touches client
// sockets directly.
//
// Status lifecycle (specs/registry.md — the registry row is a
// diagnostic record, BRIDGE_STATUS in memory is the live truth):
// the in-memory status is updated on every reconcile; the DB row is
// written ONLY on transition, via setGowaConnectionStatus (the sole
// DB writer). 'connecting' is transient memory and is never saved.
// A status transition also re-broadcasts the full BRIDGE_STATUS
// frame (via onStatusTransition) — no separate status event exists.
import {WebSocket} from 'ws';
import {resolveDeviceOwnJid, resolveIsFromMe} from '../../shared/whatsapp-identity.ts';
import {parseScopedDeviceKey, scopedDeviceKey, TRANSITIONAL_CONNECTION_ID} from '../../shared/gateway-identity.ts';
import {asRecord, unwrapGowaPayload} from '../../shared/gowa-payload.ts';
import {
  defaultConnectionNameForUrl,
  getGowaConnection,
  listGowaConnections,
  setGowaConnectionStatus,
  type GowaConnection,
  type GowaConnectionStatus,
} from '../db/gateway-registry-repo.ts';
import {GowaError, gowaFetch, resolveConnectionConfig, type GowaDevice} from '../gowa-client.ts';
import type {GowaConfig} from '../db.ts';
import {claimGatewayEvent} from '../db/gateway-events-repo.ts';
import {resolveDefaultConnectionId, resolveDeviceConnection} from '../services/gateway-binding.ts';
import {hasDeviceAccess} from '../rbac.ts';
import {buildUpstreamWsTarget, findEventDevice, type GowaUpstreamEvent} from './event-routing.ts';
import {maybeScheduleAwayReply} from '../services/business-hours-service.ts';
import {readGowaEventChatJid, readGowaIncomingMessageId} from '../services/chat-sync.ts';
import {parseTimestampMs} from '../db/connection.ts';
import {
  asReactionRecord,
  isGowaReactionEvent,
  readGowaReaction,
  recordMessageReaction,
} from '../services/message-reactions.ts';

export interface UpstreamRelayOptions {
  /** Client fan-out (ClientHub.broadcast). */
  broadcast: (payload: unknown) => void;
  onUpstreamEvent?: (deviceId: string, event: GowaUpstreamEvent) => boolean | void;
  // Test-only: skip the /devices reconcile entirely (no fetch, no
  // upstream sockets from it). The relay test seeds upstreamDevices
  // directly; a live /devices fetch would replace the seed and the
  // derived is_from_me flag with it (VPS failure #63, P1-18).
  // Defaults to false — production behavior is unchanged.
  disableReconcile?: boolean;
  /** Called on every in-memory status transition (BRIDGE_STATUS rebroadcast). */
  onStatusTransition?: () => void;
}

/** One connection's live snapshot, as carried in BRIDGE_STATUS. */
export interface UpstreamConnectionStatus {
  connection_id: string;
  connection_name: string;
  status: GowaConnectionStatus;
  /** Device ids with a live upstream socket right now. */
  upstream_devices: string[];
  /** Task 4.5 (R4): devices whose reconnect circuit is open — no more attempts until the half-open retry or a manual reset. */
  reconnect_stopped: string[];
}

/**
 * Per-user view of the BRIDGE_STATUS connections: each connection's
 * device list is filtered to what the user may see — stage 6 (F2):
 * the composite (connection_id, device_id) pair, never the bare id.
 * Lives here so client-hub.ts never names the legacy flat field — the
 * only `upstream_devices` in a BRIDGE_STATUS frame is the per-connection
 * one, built by the relay.
 */
export function filterUpstreamConnectionsForUser(
  user: {allowed_device_ids: string[]; allowed_device_pairs?: string[]},
  connections: UpstreamConnectionStatus[],
): UpstreamConnectionStatus[] {
  return connections.map((conn) => ({
    ...conn,
    upstream_devices: conn.upstream_devices.filter((id) =>
      id ? hasDeviceAccess(user, id, conn.connection_id || undefined) : true,
    ),
  }));
}

/** Filtered BRIDGE_STATUS entries + whether any device is visible. */
export function buildBridgeStatusConnections(
  user: {allowed_device_ids: string[]; allowed_device_pairs?: string[]},
  connections: UpstreamConnectionStatus[],
): {connections: UpstreamConnectionStatus[]; anyDeviceVisible: boolean} {
  const filtered = filterUpstreamConnectionsForUser(user, connections);
  return {
    connections: filtered,
    anyDeviceVisible: filtered.some((conn) => conn.upstream_devices.length > 0),
  };
}

interface PerConnectionRelay {
  connectionId: string;
  name: string;
  upstreamSockets: Map<string, WebSocket>;
  upstreamDevices: GowaDevice[];
  reconnectTimers: Map<string, ReturnType<typeof setTimeout>>;
  /** Live status in memory — the truth BRIDGE_STATUS reports. */
  status: GowaConnectionStatus;
  lastError: string;
  /** Last status known written in the registry row (null = no row). */
  persistedStatus: GowaConnectionStatus | null;
  /** Task 4.5 (R4): reconnect attempts since the last live socket, per device. */
  reconnectAttempts: Map<string, number>;
  /** Task 4.5 (R4): devices whose reconnect circuit is open. */
  reconnectStopped: Set<string>;
}

/**
 * Task 4.5 (R4/R5) — upstream reconnect policy. A dead gateway used to
 * be retried every 10 s forever, per device; now attempts back off
 * exponentially (base × 2^n, capped) and stop after `maxAttempts`
 * retries, opening a circuit breaker that announces the device as
 * stopped (BRIDGE_STATUS `reconnect_stopped` + a log line). Recovery:
 * one half-open retry after `halfOpenMs`, or an operator reset
 * (`resetConnection`, e.g. toggling the connection in Settings).
 * All four knobs are env-overridable for tests and ops.
 */
export const RECONNECT_BASE_DELAY_MS = 1_000;
export const RECONNECT_MAX_DELAY_MS = 60_000;
export const RECONNECT_MAX_ATTEMPTS = 10;
export const RECONNECT_HALF_OPEN_MS = 5 * 60_000;
/** Task 4.5 (R5): a CONNECTING socket that never completes its handshake is killed after this long. */
export const WS_HANDSHAKE_TIMEOUT_MS = 10_000;

export interface ReconnectBackoffConfig {
  baseMs: number;
  maxMs: number;
  maxAttempts: number;
  halfOpenMs: number;
}

export function resolveReconnectBackoff(env: NodeJS.ProcessEnv = process.env): ReconnectBackoffConfig {
  const num = (key: string, fallback: number): number => {
    const value = Number(env[key] ?? '');
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  };
  return {
    baseMs: num('GOWA_WS_RECONNECT_BASE_MS', RECONNECT_BASE_DELAY_MS),
    maxMs: num('GOWA_WS_RECONNECT_MAX_MS', RECONNECT_MAX_DELAY_MS),
    maxAttempts: num('GOWA_WS_RECONNECT_MAX_ATTEMPTS', RECONNECT_MAX_ATTEMPTS),
    halfOpenMs: num('GOWA_WS_RECONNECT_HALF_OPEN_MS', RECONNECT_HALF_OPEN_MS),
  };
}

/** Backoff delay for the n-th retry (0-based): base × 2^n, capped. */
export function reconnectDelayMs(attemptIndex: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attemptIndex));
}

export function resolveWsHandshakeTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.GOWA_WS_HANDSHAKE_TIMEOUT_MS ?? '');
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : WS_HANDSHAKE_TIMEOUT_MS;
}

export class UpstreamRelay {
  private relays = new Map<string, PerConnectionRelay>();
  // Test-only guard: when true, reconcileUpstreams()/reconcileConnection()
  // are no-ops (see options). Production bridges never set this — they
  // always reconcile /devices.
  private readonly reconcileDisabled: boolean;
  private readonly broadcastFn: (payload: unknown) => void;
  private onUpstreamEvent?: (deviceId: string, event: GowaUpstreamEvent) => boolean | void;
  private onStatusTransition?: () => void;
  /** Task 4.5 (R11): the 15 s tick must never run two reconciles at once. */
  private reconcileRunning = false;
  private reconcileSkipped = 0;

  constructor(options: UpstreamRelayOptions) {
    this.broadcastFn = options.broadcast;
    this.onUpstreamEvent = options.onUpstreamEvent;
    this.reconcileDisabled = options.disableReconcile ?? false;
    this.onStatusTransition = options.onStatusTransition;
  }

  // -- registry -------------------------------------------------------

  private ensureRelay(connectionId: string, name: string): PerConnectionRelay {
    let sub = this.relays.get(connectionId);
    if (!sub) {
      sub = {
        connectionId,
        name,
        upstreamSockets: new Map(),
        upstreamDevices: [],
        reconnectTimers: new Map(),
        status: 'unknown',
        lastError: '',
        persistedStatus: null,
        reconnectAttempts: new Map(),
        reconnectStopped: new Set(),
      };
      this.relays.set(connectionId, sub);
    }
    return sub;
  }

  /**
   * '' is TRANSITIONAL_CONNECTION_ID: "connection unrecorded", not a
   * real gateway — everywhere else it routes to the default
   * connection (resolveConnectionConfig('') reads through to the
   * first enabled connection). A caller that resolved its connection
   * through the local binding can therefore hand us '' after the
   * first fetch wrote '' rows (phase-3 deviation: lifecycle/sync
   * writers still stamp ''), and it must still find the device in
   * the DEFAULT sub-relay — not in a '' relay that syncRelays
   * dropped once a registry connection existed. Without this,
   * getDeviceOwnJid('dev-1', '') returns '' on the second fetch
   * while the first (resolved to the real id) worked.
   */
  private normalizeConnectionId(connectionId: string): string {
    const clean = connectionId.trim();
    if (clean !== TRANSITIONAL_CONNECTION_ID) return clean;
    return resolveDefaultConnectionId();
  }

  /** The relay for the default (first enabled / transitional) connection. */
  private defaultRelay(): PerConnectionRelay {
    const id = resolveDefaultConnectionId();
    return this.relays.get(id) ?? this.relays.get(TRANSITIONAL_CONNECTION_ID) ?? this.ensureRelay(id, 'الخادم الرئيسي');
  }

  /**
   * Test seams (kept so existing tests need no changes): the default
   * connection's live state, reached via cast by
   * tests/phase3-is-from-me-relay.test.ts (upstreamDevices),
   * tests/phase8-hardening.test.ts (upstreamSockets, reconnectTimers,
   * scheduleReconnect) and re-exposed by GowaWsBridge. The getters
   * return the default sub-relay's live collections, so test mutations
   * affect the relay.
   */
  get upstreamDevices(): GowaDevice[] {
    return this.defaultRelay().upstreamDevices;
  }

  set upstreamDevices(devices: GowaDevice[]) {
    this.defaultRelay().upstreamDevices = devices;
  }

  get upstreamSockets(): Map<string, WebSocket> {
    return this.defaultRelay().upstreamSockets;
  }

  get reconnectTimers(): Map<string, ReturnType<typeof setTimeout>> {
    return this.defaultRelay().reconnectTimers;
  }

  /** Socket ids currently held upstream on the default connection. */
  listUpstreamDeviceIds(): string[] {
    return [...this.defaultRelay().upstreamSockets.keys()];
  }

  /** Live per-connection snapshot for the client's BRIDGE_STATUS frame. */
  listUpstreamConnections(): UpstreamConnectionStatus[] {
    return [...this.relays.values()].map((sub) => ({
      connection_id: sub.connectionId,
      connection_name: sub.name,
      status: sub.status,
      upstream_devices: [...sub.upstreamSockets.keys()],
      reconnect_stopped: [...sub.reconnectStopped],
    }));
  }

  /** Task 4.5 (R4): reconnect state of one device (attempts since the last live socket, circuit open?). */
  getReconnectState(deviceId: string, connectionId?: string): {attempts: number; stopped: boolean} {
    const sub =
      connectionId !== undefined
        ? this.relays.get(this.normalizeConnectionId(connectionId))
        : this.defaultRelay();
    if (!sub) return {attempts: 0, stopped: false};
    return {
      attempts: sub.reconnectAttempts.get(deviceId) ?? 0,
      stopped: sub.reconnectStopped.has(deviceId),
    };
  }

  /** Task 4.5 (R4): is this device's reconnect circuit open? */
  isReconnectStopped(deviceId: string, connectionId?: string): boolean {
    return this.getReconnectState(deviceId, connectionId).stopped;
  }

  /** Task 4.5 (R11): how many 15 s ticks were skipped because a reconcile was already running. */
  getReconcileSkippedCount(): number {
    return this.reconcileSkipped;
  }

  /**
   * Task 4.5 (R4): clear one device's reconnect state (attempts +
   * circuit) so the next trigger retries immediately. Called by
   * resetConnection; the half-open retry does the same on its own timer.
   */
  resetReconnect(deviceId: string, connectionId?: string): void {
    const sub =
      connectionId !== undefined
        ? this.relays.get(this.normalizeConnectionId(connectionId))
        : this.defaultRelay();
    if (!sub) return;
    sub.reconnectAttempts.delete(deviceId);
    if (sub.reconnectStopped.delete(deviceId)) this.notifyStatusTransition();
    const timer = sub.reconnectTimers.get(deviceId);
    if (timer) {
      clearTimeout(timer);
      sub.reconnectTimers.delete(deviceId);
    }
  }

  private notifyStatusTransition(): void {
    this.onStatusTransition?.();
  }

  /**
   * Apply a derived status to one sub-relay: update memory (and notify
   * so BRIDGE_STATUS is re-broadcast) on any change, and write the DB
   * row ONLY when the derived status differs from the stored one —
   * never a periodic write on a stable status. 'connecting' is never
   * persisted.
   */
  private applyDerivedStatus(
    sub: PerConnectionRelay,
    derived: GowaConnectionStatus,
    error: string,
    row: GowaConnection | null,
  ): void {
    if (sub.status !== derived) {
      sub.status = derived;
      sub.lastError = error;
      this.notifyStatusTransition();
    } else {
      sub.lastError = error;
    }
    if (row && derived !== 'connecting' && sub.persistedStatus !== derived) {
      setGowaConnectionStatus(sub.connectionId, derived, error);
      sub.persistedStatus = derived;
    }
  }

  private closeRelay(sub: PerConnectionRelay): void {
    sub.upstreamDevices = [];
    for (const timer of sub.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    sub.reconnectTimers.clear();
    // Task 4.5 (R4): a closed relay restarts fresh — no stale backoff
    // or open circuit survives a reset/disable/delete.
    sub.reconnectAttempts.clear();
    sub.reconnectStopped.clear();
    for (const sock of sub.upstreamSockets.values()) {
      sock.close();
    }
    sub.upstreamSockets.clear();
    sub.status = 'unknown';
    sub.lastError = '';
  }

  /**
   * Align the relay set with the registry: one sub-relay per registry
   * row (disabled rows keep an entry with status 'disabled' and no
   * sockets, so BRIDGE_STATUS still lists them), plus the transitional
   * '' relay only when no connection is enabled — that is the legacy
   * single-gateway path. Relays for deleted connections are closed
   * and dropped, so their tick stops entirely.
   */
  private syncRelays(): GowaConnection[] {
    const rows = listGowaConnections();
    const enabledCount = rows.filter((row) => row.enabled).length;
    const wanted = new Set<string>(rows.map((row) => row.id));
    if (enabledCount === 0) wanted.add(TRANSITIONAL_CONNECTION_ID);
    for (const [id, sub] of [...this.relays]) {
      if (!wanted.has(id)) {
        this.closeRelay(sub);
        this.relays.delete(id);
      }
    }
    for (const row of rows) {
      const sub = this.ensureRelay(row.id, row.name);
      sub.name = row.name;
      sub.persistedStatus = row.status;
      if (!row.enabled) {
        this.closeRelay(sub);
        this.applyDerivedStatus(sub, 'disabled', '', row);
      }
    }
    if (wanted.has(TRANSITIONAL_CONNECTION_ID)) {
      const sub = this.ensureRelay(TRANSITIONAL_CONNECTION_ID, 'الخادم الرئيسي');
      sub.persistedStatus = null;
    }
    return rows;
  }

  // -- identity resolution ---------------------------------------------

  async resolveWebhookDevice(
    source: string,
    sessionId: string,
    connectionId?: string,
  ): Promise<string | undefined> {
    if (connectionId !== undefined) {
      connectionId = this.normalizeConnectionId(connectionId);
      const sub = this.relays.get(connectionId);
      const cached = findEventDevice(sub?.upstreamDevices ?? [], source, sessionId);
      if (cached) return cached;
      // Live fallback, scoped to THIS connection — never the global config.
      const live =
        (await gowaFetch<GowaDevice[]>('/devices', {connectionId, timeoutMs: 6_000})) ?? [];
      return findEventDevice(live, source, sessionId);
    }
    // Legacy path: match across ALL connections; ambiguous (same device
    // on two connections) returns undefined — never a silent pick.
    const pairs = new Set<string>();
    for (const sub of this.relays.values()) {
      const hit = findEventDevice(sub.upstreamDevices, source, sessionId);
      if (hit) pairs.add(scopedDeviceKey(sub.connectionId, hit));
    }
    if (pairs.size === 1) return parseScopedDeviceKey([...pairs][0])?.deviceId;
    if (pairs.size > 1) return undefined;
    // No cached candidate anywhere — live fallback on the default
    // connection only (the pre-phase-4 behaviour).
    const live =
      (await gowaFetch<GowaDevice[]>('/devices', {
        connectionId: resolveDefaultConnectionId(),
        timeoutMs: 6_000,
      })) ?? [];
    return findEventDevice(live, source, sessionId);
  }

  /**
   * The device's own WhatsApp JID, resolved from the last `/devices` list
   * (reconciled every 15s). '' when the device is unknown or carries no
   * usable JID/phone — callers then fall back to the gateway flag alone.
   *
   * With a connection, the search stays inside that connection's list.
   * Without one, a device known on two connections returns '' (no
   * guessing); a device known on exactly one connection is looked up
   * in that connection's live list.
   */
  getDeviceOwnJid(deviceId: string, connectionId?: string): string {
    if (connectionId !== undefined) {
      connectionId = this.normalizeConnectionId(connectionId);
      const sub = this.relays.get(connectionId);
      if (!sub) return '';
      return this.ownJidFromList(sub.upstreamDevices, deviceId);
    }
    try {
      const resolved = this.normalizeConnectionId(resolveDeviceConnection(deviceId));
      const sub = this.relays.get(resolved);
      if (sub) return this.ownJidFromList(sub.upstreamDevices, deviceId);
    } catch (err) {
      if (err instanceof GowaError && err.code === 'DEVICE_CONNECTION_AMBIGUOUS') return '';
    }
    return this.ownJidFromList(this.defaultRelay().upstreamDevices, deviceId);
  }

  private ownJidFromList(devices: GowaDevice[], deviceId: string): string {
    const device = devices.find((dev) => dev.id === deviceId);
    if (device) {
      const resolved = resolveDeviceOwnJid(device);
      if (resolved) return resolved;
    }
    return resolveDeviceOwnJid({id: deviceId});
  }

  // -- event relay ------------------------------------------------------

  /**
   * P1-18 (decision 19): stamp the derived `is_from_me` flag on broadcast
   * MESSAGE / MESSAGE_RECEIVED frames. The persisted row is already derived
   * in handleUpstreamGowaEvent, but the raw broadcast is what browsers patch
   * the message list from — a wrong gateway flag rendered the wrong "أنت"
   * label live until the next refetch. The flag is always stamped when the
   * device JID is known (explicit false included, so frames are
   * self-describing); unknown device → fall back to the gateway flag
   * (no rewrite). Never mutates the upstream event — clones the result.
   */
  private withDerivedIsFromMe(
    deviceId: string,
    event: GowaUpstreamEvent,
    connectionId: string,
  ): GowaUpstreamEvent {
    const code = (event.code || '').toUpperCase();
    if (code !== 'MESSAGE' && code !== 'MESSAGE_RECEIVED') return event;
    const ownJid = this.getDeviceOwnJid(deviceId, connectionId);
    if (!ownJid) return event;
    const outer = asRecord(event.result);
    if (!outer) return event;
    const payload = unwrapGowaPayload(event.result);
    const source = payload ?? outer;
    const gatewayFlag = source.is_from_me ?? source.from_me;
    const derived = resolveIsFromMe(
      String(source.sender_jid || source.from || ''),
      ownJid,
      typeof gatewayFlag === 'boolean' ? gatewayFlag : undefined,
    );
    const nextResult: Record<string, unknown> = {...outer, is_from_me: derived};
    if (payload && payload !== outer) {
      if (asRecord(outer.payload) === payload) {
        nextResult.payload = {...payload, is_from_me: derived};
      } else if (asRecord(outer.message) === payload) {
        nextResult.message = {...payload, is_from_me: derived};
      }
    }
    return {...event, result: nextResult};
  }

  /**
   * Relay one upstream event to browsers, stamped with the connection
   * that received it (from the sub-relay — never inferred from the
   * payload). `connectionId` defaults to the default connection, so
   * legacy callers keep working. Dedup is per (connection, device,
   * chat, message) — the same message id on two connections is two
   * different messages.
   */
  relayScopedEvent(deviceId: string, event: GowaUpstreamEvent, connectionId?: string): void {
    const sub =
      connectionId !== undefined
        ? this.relays.get(this.normalizeConnectionId(connectionId))
        : this.defaultRelay();
    if (!sub) return;
    const connId = sub.connectionId;
    const scoped: GowaUpstreamEvent = {
      ...event,
      device_id: deviceId,
      ...(connId ? {connection_id: connId} : {}),
    };
    const code = scoped.code.toUpperCase();
    const id = code === 'MESSAGE' || code === 'MESSAGE_RECEIVED' ? readGowaIncomingMessageId(event.result) : '';
    const chatJid = id ? readGowaEventChatJid(event.result) : '';
    if (id && !chatJid) return;
    const key = id ? `${connId}::${deviceId}::${chatJid}::${id}` : '';
    // Task 4.12 (D14): durable dedup — claim the fingerprint BEFORE
    // any side effect runs. A redelivery (gateway retry, or a restart
    // followed by a replay) finds the row and is dropped here, so
    // persist + broadcast + away reply run exactly once per message.
    // The in-memory 30 s map this replaces forgot everything on
    // restart. Events without a message id keep the old behaviour:
    // no key, no dedup.
    if (key && !claimGatewayEvent(key)) return;

    const consumed = this.onUpstreamEvent?.(deviceId, scoped);
    if (code === 'MESSAGE' || code === 'MESSAGE_RECEIVED') {
      this.maybeScheduleBusinessHoursReply(deviceId, scoped, consumed, sub);
    }
    if (!consumed) this.broadcastFn(this.withDerivedIsFromMe(deviceId, scoped, connId));
  }

  /**
   * Track E1: business-hours auto-reply hook. Runs for every 1:1 inbound
   * MESSAGE frame (WS and webhook alike — both flow through
   * relayScopedEvent, after handleUpstreamGowaEvent persisted the
   * message). Skipped when the frame was consumed upstream (a close-rating
   * reply, not a new customer message). The service owns every remaining
   * check and fails silent; this method only extracts the sender/flag and
   * the library's own JIDs (internal numbers never get a reply). The
   * event timestamp is passed through so the service can drop a late
   * event for a deleted chat before claiming a reply (re-review round
   * 3, fix 1); an absent timestamp reads as 0 there, i.e. late.
   */
  private maybeScheduleBusinessHoursReply(
    deviceId: string,
    event: GowaUpstreamEvent,
    consumed: boolean | void,
    sub: PerConnectionRelay,
  ): void {
    if (consumed) return;
    try {
      const payload = unwrapGowaPayload(event.result) ?? asRecord(event.result);
      if (!payload) return;
      const chatJid = readGowaEventChatJid(event.result);
      if (!chatJid) return;
      const senderRaw = String(payload.sender_jid ?? payload.from ?? '');
      const gatewayFlag = payload.is_from_me ?? payload.from_me;
      const internalJids = new Set<string>();
      for (const dev of sub.upstreamDevices) {
        const own = resolveDeviceOwnJid(dev);
        if (own) internalJids.add(own);
      }
      void maybeScheduleAwayReply(
        {
          deviceId,
          chatJid,
          connectionId: sub.connectionId,
          senderJid: senderRaw,
          gatewayIsFromMe: typeof gatewayFlag === 'boolean' ? gatewayFlag : undefined,
          deviceOwnJid: this.getDeviceOwnJid(deviceId, sub.connectionId),
          internalJids,
          eventTimestampMs: parseTimestampMs(
            typeof payload.timestamp === 'string' ? payload.timestamp : '',
          ),
        },
        {broadcast: (evt) => this.broadcastFn(evt)},
      ).catch((err) => console.error('[business-hours] schedule failed', err));
    } catch (err) {
      console.error('[business-hours] hook failed', err);
    }
  }

  // -- reconcile ---------------------------------------------------------

  async reconcileUpstreams(): Promise<void> {
    // Test-only guard (disableReconcile): the bridge under test owns its
    // upstreamDevices list (seeded by the test). Fetching /devices here
    // would let an outside gateway replace that list — on the VPS the live
    // .env's GOWA_URL did exactly that and wiped the relay test's fake
    // device (P1-18 failure #63). Skipping the fetch changes nothing in
    // production: the flag defaults to false and every production bridge
    // reconciles as before.
    if (this.reconcileDisabled) return;
    // Task 4.5 (R11): the 15 s client-hub tick fires reconcileUpstreams
    // without awaiting the previous run — a slow /devices fetch used to
    // let two reconciles overlap and race the socket set. Now the tick
    // is skipped (and counted) while one is in flight.
    if (this.reconcileRunning) {
      this.reconcileSkipped += 1;
      return;
    }
    this.reconcileRunning = true;
    try {
      const rows = this.syncRelays();
      const enabledIds = rows.filter((row) => row.enabled).map((row) => row.id);
      const ids =
        enabledIds.length > 0 ? enabledIds : [TRANSITIONAL_CONNECTION_ID];
      await Promise.all(ids.map((id) => this.reconcileConnection(id)));
    } finally {
      this.reconcileRunning = false;
    }
  }

  /**
   * Reconcile ONE connection: fetch its /devices, refresh its device
   * list, prune dead sockets, open missing ones. A disabled or unknown
   * connection closes its sockets and is never fetched. Status is
   * derived per connection (success → connected; 401/403 →
   * auth_failed; network/timeout → unreachable) and written to the DB
   * only on transition.
   */
  async reconcileConnection(connectionId: string): Promise<void> {
    if (this.reconcileDisabled) return;
    const id = this.normalizeConnectionId(connectionId);
    const row: GowaConnection | null =
      id === TRANSITIONAL_CONNECTION_ID ? null : getGowaConnection(id);
    if (id !== TRANSITIONAL_CONNECTION_ID && !row) {
      const stale = this.relays.get(id);
      if (stale) {
        this.closeRelay(stale);
        this.relays.delete(id);
      }
      return;
    }
    if (row && !row.enabled) {
      const sub = this.ensureRelay(id, row.name);
      sub.persistedStatus = row.status;
      this.closeRelay(sub);
      this.applyDerivedStatus(sub, 'disabled', '', row);
      return;
    }
    const sub = this.ensureRelay(id, row?.name ?? 'الخادم الرئيسي');
    if (row) {
      sub.name = row.name;
      sub.persistedStatus = row.status;
    }

    let config: GowaConfig;
    try {
      config = resolveConnectionConfig(id);
    } catch {
      // Unconfigured connection (no URL anywhere): nothing to open.
      return;
    }
    if (!config.url) return;
    if (id === TRANSITIONAL_CONNECTION_ID) {
      sub.name = defaultConnectionNameForUrl(config.url);
    }

    if (sub.status === 'unknown') {
      // Transient memory only — 'connecting' is never persisted.
      sub.status = 'connecting';
      this.notifyStatusTransition();
    }

    let devices: GowaDevice[] = [];
    try {
      devices =
        (await gowaFetch<GowaDevice[]>('/devices', {
          connectionId: id,
          timeoutMs: 6_000,
        })) ?? [];
    } catch (err) {
      const derived: GowaConnectionStatus =
        err instanceof GowaError && err.code === 'GOWA_UNAUTHORIZED'
          ? 'auth_failed'
          : 'unreachable';
      this.applyDerivedStatus(
        sub,
        derived,
        err instanceof Error ? err.message : 'تعذر الوصول إلى خادم gowa',
        row,
      );
      return;
    }
    if (!Array.isArray(devices)) return;
    sub.upstreamDevices = devices;
    this.applyDerivedStatus(sub, 'connected', '', row);

    const desiredIds = new Set<string>();
    if (devices.length === 0) {
      desiredIds.add('');
    } else {
      for (const dev of devices) {
        desiredIds.add(dev.id);
      }
    }

    for (const [deviceId, sock] of [...sub.upstreamSockets.entries()]) {
      if (!desiredIds.has(deviceId)) {
        sock.close();
        sub.upstreamSockets.delete(deviceId);
      }
    }

    for (const deviceId of desiredIds) {
      if (!sub.upstreamSockets.has(deviceId)) {
        this.connectUpstream(deviceId, sub);
      }
    }
  }

  /** Reset ONE connection only: close its sockets, then reconcile it. */
  resetConnection(connectionId: string): void {
    const id = this.normalizeConnectionId(connectionId);
    if (id !== TRANSITIONAL_CONNECTION_ID && !getGowaConnection(id)) return;
    const sub = this.relays.get(id);
    if (sub) this.closeRelay(sub);
    void this.reconcileConnection(id);
  }

  resetAndReconnect(): void {
    for (const sub of this.relays.values()) {
      this.closeRelay(sub);
    }
    void this.reconcileUpstreams();
  }

  private connectUpstream(deviceId: string, sub: PerConnectionRelay): void {
    let config: GowaConfig;
    try {
      config = resolveConnectionConfig(sub.connectionId);
    } catch {
      return;
    }
    const target = buildUpstreamWsTarget(config, deviceId, {
      allowQueryAuth: process.env.GOWA_WS_QUERY_AUTH === 'true',
    });
    if (!target) return;

    const existing = sub.upstreamSockets.get(deviceId);
    if (existing) return;
    // Task 4.5 (R4): a device whose circuit is open is never re-dialled
    // by reconcile — only the half-open timer or a manual reset retries.
    if (sub.reconnectStopped.has(deviceId)) return;
    // Task 4.5 review fix (P2): a reconcile tick must not dial straight
    // through a pending backoff — reconcileConnection runs every 15 s
    // and used to call this for any device with no live socket, so each
    // tick dialled again while the backoff timer was waiting. Both
    // timers delete themselves from reconnectTimers before calling
    // here (scheduleReconnect), and closeRelay clears them, so this
    // guard can never swallow a legitimate retry — only a premature
    // one from reconcile (or a manual reset, which clears timers first).
    if (sub.reconnectTimers.has(deviceId)) return;

    try {
      // Task 4.5 (R5): handshakeTimeout kills a CONNECTING socket that
      // never completes its handshake — without it the socket sat in
      // the map until the TCP timeout and the `if (existing) return`
      // guard above blocked every new attempt for minutes.
      const upstream = new WebSocket(target.url, {
        headers: target.headers,
        handshakeTimeout: resolveWsHandshakeTimeoutMs(),
      });
      sub.upstreamSockets.set(deviceId, upstream);

      upstream.on('open', () => {
        // A live socket resets the backoff and closes the circuit.
        sub.reconnectAttempts.delete(deviceId);
        if (sub.reconnectStopped.delete(deviceId)) this.notifyStatusTransition();
      });

      upstream.on('message', (data) => {
        const raw = data.toString();
        try {
          const parsed = JSON.parse(raw) as {
            code?: string;
            message?: string;
            result?: unknown;
            device_id?: string;
            session_id?: string;
          };
          if (parsed && typeof parsed.code === 'string') {
            if (sub.upstreamSockets.get(deviceId) !== upstream) return;
            if (parsed.code === 'LIST_DEVICES') {
              if (sub.upstreamSockets.keys().next().value === deviceId && Array.isArray(parsed.result)) {
                // Stamp this connection on the frame and on every device
                // in it, so browsers filter per (connection, device).
                const stamped = {
                  code: parsed.code,
                  ...(sub.connectionId ? {connection_id: sub.connectionId} : {}),
                  result: parsed.result.map((item) =>
                    typeof item === 'object' && item !== null && sub.connectionId
                      ? {...(item as Record<string, unknown>), connection_id: sub.connectionId}
                      : item,
                  ),
                };
                this.broadcastFn(stamped);
              }
              return;
            }
            const result = asReactionRecord(parsed.result);
            const source = parsed.device_id ?? result?.device_id;
            const session = parsed.session_id ?? result?.session_id;
            const resolved = findEventDevice(
              sub.upstreamDevices,
              typeof source === 'string' ? source.trim() : '',
              typeof session === 'string' ? session.trim() : '',
            );
            // GOWA can publish the same frame on every socket. The socket URL does not identify its source.
            if (!deviceId || resolved !== deviceId) return;
            if (isGowaReactionEvent(parsed.code)) {
              const change = readGowaReaction(parsed.result);
              if (change) {
                const event = recordMessageReaction(deviceId, change.chatJid, change.messageId, change.reaction, sub.connectionId);
                if (event) {
                  this.broadcastFn(
                    sub.connectionId ? {...event, connection_id: sub.connectionId} : event,
                  );
                }
              }
              return;
            }
            this.relayScopedEvent(
              deviceId,
              {
                code: parsed.code,
                message: parsed.message ?? '',
                result: parsed.result ?? null,
              },
              sub.connectionId,
            );
          }
        } catch (err) {
          if (raw.trim().startsWith('{')) {
            console.warn('[ws-bridge] malformed upstream JSON frame', deviceId || 'default', err);
          }
        }
      });

      upstream.on('close', () => {
        if (sub.upstreamSockets.get(deviceId) === upstream) {
          sub.upstreamSockets.delete(deviceId);
          this.scheduleReconnect(deviceId, sub.connectionId);
        }
      });

      upstream.on('error', (err) => {
        console.error('[ws-bridge] upstream socket error', deviceId || 'default', err.message);
        if (sub.upstreamSockets.get(deviceId) === upstream) {
          sub.upstreamSockets.delete(deviceId);
          this.scheduleReconnect(deviceId, sub.connectionId);
          try {
            upstream.terminate();
          } catch {
            // ignore terminate failure
          }
        }
      });
    } catch (err) {
      console.error('[ws-bridge] upstream connect failed', deviceId || 'default', err);
      this.scheduleReconnect(deviceId, sub.connectionId);
    }
  }

  // Test seam (tests/phase8-hardening.test.ts): the test drives the
  // upstream-error reconnect path through this method directly.
  // Without a connection it targets the default connection's sub-relay.
  //
  // Task 4.5 (R4): exponential backoff with a cap and a hard attempt
  // limit, then a circuit breaker. Delays: base, 2×base, 4×base, …
  // capped at maxMs. After maxAttempts retries the circuit opens: no
  // more attempts are scheduled, the device is announced stopped
  // (BRIDGE_STATUS `reconnect_stopped` + the log line below), and a
  // single half-open retry follows after halfOpenMs — if the gateway
  // healed, the socket opens and the backoff resets; if not, the
  // cycle starts over from attempt 1 and opens again.
  scheduleReconnect(deviceId: string, connectionId?: string): void {
    const sub =
      connectionId !== undefined
        ? this.relays.get(this.normalizeConnectionId(connectionId))
        : this.defaultRelay();
    if (!sub) return;
    if (sub.reconnectStopped.has(deviceId)) return;
    if (sub.reconnectTimers.has(deviceId)) return;
    const backoff = resolveReconnectBackoff();
    const attempts = (sub.reconnectAttempts.get(deviceId) ?? 0) + 1;
    sub.reconnectAttempts.set(deviceId, attempts);
    if (attempts > backoff.maxAttempts) {
      sub.reconnectStopped.add(deviceId);
      console.error(
        `[ws-bridge] upstream reconnect stopped for device ${deviceId || 'default'} on connection ${sub.connectionId} after ${backoff.maxAttempts} attempts — circuit open; a single half-open retry follows in ${Math.round(backoff.halfOpenMs / 1000)}s, or reset the connection to retry now`,
      );
      this.notifyStatusTransition();
      const timer = setTimeout(() => {
        sub.reconnectTimers.delete(deviceId);
        sub.reconnectStopped.delete(deviceId);
        sub.reconnectAttempts.delete(deviceId);
        this.connectUpstream(deviceId, sub);
      }, backoff.halfOpenMs);
      sub.reconnectTimers.set(deviceId, timer);
      return;
    }
    const delay = reconnectDelayMs(attempts - 1, backoff.baseMs, backoff.maxMs);
    const timer = setTimeout(() => {
      sub.reconnectTimers.delete(deviceId);
      this.connectUpstream(deviceId, sub);
    }, delay);
    sub.reconnectTimers.set(deviceId, timer);
  }

  shutdown(): void {
    for (const sub of this.relays.values()) {
      this.closeRelay(sub);
    }
  }
}
