// Phase 4 (arch-simplify): compatibility facade for the WS bridge.
// server/ws-bridge.ts (969 lines) is split into:
//   ./ws-bridge/tickets.ts        — /ws ticket issue/consume
//   ./ws-bridge/event-routing.ts  — upstream event routing + per-user
//                                   filtering/redaction (wire contract in
//                                   src/lib/events.ts, WsEventCode)
//   ./ws-bridge/client-hub.ts     — /ws upgrade, sessions, client fan-out,
//                                   presence (CHAT_VIEWERS)
//   ./ws-bridge/upstream-relay.ts — one sub-relay per GOWA connection
//                                   (sockets, /devices reconcile, relay +
//                                   business-hours hook, per-connection
//                                   status lifecycle; see specs/ws.md)
// Public surface: GowaWsBridge, issueWsTicket,
// shouldDeliverWsEventToUser, buildUpstreamWsTarget, WS_BATCH_*,
// GowaUpstreamEvent — plus the phase-4 scoped surface
// (resetConnection / reconcileConnection / listUpstreamConnections).
// stay bound to the HTTP session (ticket) and events are accepted only
// with an identified GOWA account.
import type {Server as HttpServer} from 'node:http';
import type {WebSocket} from 'ws';
import type {GowaDevice} from './gowa-client.ts';
import {ClientHub, WS_BATCH_CODE, WS_BATCH_FLUSH_MS, WS_BATCH_MAX_EVENTS} from './ws-bridge/client-hub.ts';
import {buildUpstreamWsTarget, shouldDeliverWsEventToUser, type GowaUpstreamEvent} from './ws-bridge/event-routing.ts';
import {issueWsTicket} from './ws-bridge/tickets.ts';
import {UpstreamRelay, type UpstreamConnectionStatus} from './ws-bridge/upstream-relay.ts';

export {WS_BATCH_CODE, WS_BATCH_FLUSH_MS, WS_BATCH_MAX_EVENTS, issueWsTicket, shouldDeliverWsEventToUser, buildUpstreamWsTarget};
export type {GowaUpstreamEvent};

export class GowaWsBridge {
  private hub: ClientHub;
  private relay: UpstreamRelay;

  constructor(
    httpServer: HttpServer,
    options?: {
      onUpstreamEvent?: (deviceId: string, event: GowaUpstreamEvent) => boolean | void;
      viewerTtlMs?: number;
      presenceSweepMs?: number;
      // Test-only: skip the /devices reconcile entirely (no fetch, no
      // upstream sockets from it). The relay test seeds upstreamDevices
      // directly; a live /devices fetch would replace the seed and the
      // derived is_from_me flag with it (VPS failure #63, P1-18).
      // Defaults to false — production behavior is unchanged.
      disableReconcile?: boolean;
    },
  ) {
    this.relay = new UpstreamRelay({
      broadcast: (payload) => this.hub.broadcast(payload),
      onUpstreamEvent: options?.onUpstreamEvent,
      disableReconcile: options?.disableReconcile,
      // Every per-connection status transition re-broadcasts the full
      // BRIDGE_STATUS frame (no separate status event — specs/ws.md).
      onStatusTransition: () => this.hub.broadcastBridgeStatus(),
    });
    this.hub = new ClientHub(httpServer, {
      listUpstreamConnections: () => this.relay.listUpstreamConnections(),
      onSyncTick: () => {
        void this.relay.reconcileUpstreams();
      },
      viewerTtlMs: options?.viewerTtlMs,
      presenceSweepMs: options?.presenceSweepMs,
    });
    void this.reconcileUpstreams();
  }

  /**
   * Test seams, kept so existing tests need no changes:
   * - upstreamDevices: seeded directly by tests/phase3-is-from-me-relay.test.ts
   * - syncTimer: asserted non-null by tests/ws-batching.test.ts
   * - upstreamSockets / reconnectTimers / scheduleReconnect: driven directly
   *   by tests/phase8-hardening.test.ts (fake upstream socket + simulated
   *   error); the getters return the relay's live maps, so test mutations
   *   affect the relay.
   * (all were private fields of the pre-split class, reached via cast).
   */
  get upstreamDevices(): GowaDevice[] {
    return this.relay.upstreamDevices;
  }

  set upstreamDevices(devices: GowaDevice[]) {
    this.relay.upstreamDevices = devices;
  }

  get upstreamSockets(): Map<string, WebSocket> {
    return this.relay.upstreamSockets;
  }

  get reconnectTimers(): Map<string, ReturnType<typeof setTimeout>> {
    return this.relay.reconnectTimers;
  }

  scheduleReconnect(deviceId: string, connectionId?: string): void {
    this.relay.scheduleReconnect(deviceId, connectionId);
  }

  get syncTimer(): ReturnType<typeof setInterval> | null {
    return this.hub.syncTimer;
  }

  broadcast(payload: unknown): void {
    this.hub.broadcast(payload);
  }

  sendToUser(userId: number, payload: unknown): void {
    this.hub.sendToUser(userId, payload);
  }

  disconnectSession(token: string): void {
    this.hub.disconnectSession(token);
  }

  resolveWebhookDevice(source: string, sessionId: string, connectionId?: string): Promise<string | undefined> {
    return this.relay.resolveWebhookDevice(source, sessionId, connectionId);
  }

  getDeviceOwnJid(deviceId: string, connectionId?: string): string {
    return this.relay.getDeviceOwnJid(deviceId, connectionId);
  }

  relayScopedEvent(deviceId: string, event: GowaUpstreamEvent, connectionId?: string): void {
    this.relay.relayScopedEvent(deviceId, event, connectionId);
  }

  /** Live per-connection snapshot for BRIDGE_STATUS. */
  listUpstreamConnections(): UpstreamConnectionStatus[] {
    return this.relay.listUpstreamConnections();
  }

  reconcileUpstreams(): Promise<void> {
    return this.relay.reconcileUpstreams();
  }

  reconcileConnection(connectionId: string): Promise<void> {
    return this.relay.reconcileConnection(connectionId);
  }

  /** Reset ONE connection only — the scoped reset (phase 4). */
  resetConnection(connectionId: string): void {
    this.relay.resetConnection(connectionId);
  }

  resetAndReconnect(): void {
    this.relay.resetAndReconnect();
  }

  shutdown(): void {
    this.hub.shutdown();
    this.relay.shutdown();
  }
}
