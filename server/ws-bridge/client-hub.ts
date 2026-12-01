// Phase 4 (arch-simplify): client-facing half of the WS bridge —
// /ws upgrade + session binding, per-client fan-out (batched, with the
// MESSAGE_REACTION immediate path), and presence (CHAT_VIEWERS).
// Split out of server/ws-bridge.ts; behaviour unchanged. The upstream
// side lives in ./upstream-relay.ts and reaches this hub only through
// the broadcast callback it receives; the hub reaches the relay only
// through the listUpstreamDeviceIds / onSyncTick callbacks below.
import crypto from 'node:crypto';
import type {Server as HttpServer} from 'node:http';
import {WebSocket, WebSocketServer} from 'ws';
import {
  VIEWER_TTL_MS,
  buildChatViewersPayload,
  createPresenceRegistry,
  getChatViewers,
  pruneExpiredViewers,
  registerChatViewing,
  removeChatViewing,
  removeViewersForConnection,
  type PresenceRegistry,
  type PresenceViewer,
} from '../../shared/presence.ts';
import {getUserById, getUserCacheVersion, hasActiveSession, hashSessionToken, type PublicUser} from '../db.ts';
import {hasChatReadPermission, hasDeviceAccess} from '../rbac.ts';
import {shouldDeliverWsEventToUser} from './event-routing.ts';
import {
  buildBridgeStatusConnections,
  type UpstreamConnectionStatus,
} from './upstream-relay.ts';
import {isGowaReactionEvent} from '../services/message-reactions.ts';
import {consumeWsTicket, revokeWsTickets, type TicketEntry} from './tickets.ts';

export interface ClientHubOptions {
  /** Live per-connection snapshot, for the BRIDGE_STATUS frame. */
  listUpstreamConnections: () => UpstreamConnectionStatus[];
  /** 15s tick: refresh client auth (here) and reconcile upstreams (relay). */
  onSyncTick: () => void;
  viewerTtlMs?: number;
  presenceSweepMs?: number;
}

// WS event batching (P2): upstream events arriving in bursts are buffered per
// client and flushed together instead of one frame per event. Exception:
// MESSAGE_REACTION bypasses the queue and is sent synchronously (see
// broadcast/sendImmediate) — reactions are order- and latency-sensitive, and
// a queued stale reaction must never overtake the fresh one a client is
// already waiting for.
// Batch frame format (server + frontend client agree; both ship in one deploy):
//   {code: 'WS_BATCH', message: '', result: {events: [<WsEvent>, ...]}}
// Events inside a batch keep arrival order. A flush holding exactly one event
// sends that event unwrapped (today's wire format) so single events — and any
// raw WS consumer — see no change; only bursts become a batch frame.
// Per-client queues preserve per-user filtering/redaction and ordering: an
// event is filtered for a client when it is enqueued, and only that client's
// allowed events ever enter its queue.
export const WS_BATCH_CODE = 'WS_BATCH';
export const WS_BATCH_FLUSH_MS = 100;
export const WS_BATCH_MAX_EVENTS = 50;

interface BridgeClient {
  socket: WebSocket;
  userId: number;
  sessionHash: string;
  connectionId: string;
  pending: unknown[];
}

export class ClientHub {
  private wss: WebSocketServer;
  private clients = new Set<BridgeClient>();
  private userCache = new Map<number, {user: PublicUser | null; version: number; fetchedAt: number}>();
  // P2-1 presence (first bidirectional channel): in-memory viewers registry.
  // TTL defaults to VIEWER_TTL_MS (45s, heartbeat every 15s); both are
  // overridable for tests so TTL expiry is observable without waiting 45s.
  private presence: PresenceRegistry = createPresenceRegistry();
  private viewerTtlMs: number;
  private presenceSweepTimer: ReturnType<typeof setInterval> | null = null;
  private syncTimerHandle: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listUpstreamConnections: () => UpstreamConnectionStatus[];

  /**
   * Test seam (tests/ws-batching.test.ts): the 15s reconcile loop must
   * still be scheduled. Read-only; the hub owns the timer.
   */
  get syncTimer(): ReturnType<typeof setInterval> | null {
    return this.syncTimerHandle;
  }

  constructor(httpServer: HttpServer, options: ClientHubOptions) {
    const {listUpstreamConnections, onSyncTick} = options;
    this.listUpstreamConnections = listUpstreamConnections;
    this.viewerTtlMs = options?.viewerTtlMs ?? VIEWER_TTL_MS;
    this.wss = new WebSocketServer({noServer: true});

    httpServer.on('upgrade', (request, socket, head) => {
      const rawUrl = request.url || '';
      const parsed = new URL(rawUrl, 'http://localhost');
      if (parsed.pathname !== '/ws') {
        return;
      }
      const ticket = parsed.searchParams.get('ticket') || '';
      const session = consumeWsTicket(ticket);
      if (!session) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.wss.emit('connection', ws, session);
      });
    });

    this.wss.on('connection', (ws: WebSocket, session: TicketEntry) => {
      const liveUser = getUserById(session.userId);
      if (!liveUser || !liveUser.is_active) {
        ws.close(4001, 'Session revoked');
        return;
      }

      const client: BridgeClient = {
        socket: ws,
        userId: liveUser.id,
        sessionHash: session.sessionHash,
        connectionId: crypto.randomUUID(),
        pending: [],
      };
      this.clients.add(client);

      // Phase 4 (multi-gateway): the full per-connection status frame.
      // Devices are filtered per user exactly as the old flat list was
      // (bare-device check; phase 6 makes it the composite pair).
      ws.send(JSON.stringify(this.buildBridgeStatusFrame(liveUser)));

      // P2-1: first client→server channel. Only presence messages are
      // accepted here; anything else is ignored (never trusted, never
      // routed to the gateway or to lifecycle logic).
      ws.on('message', (data) => {
        this.handleClientMessage(client, data.toString());
      });
      ws.on('close', () => {
        this.removeClientPresence(client);
        this.clients.delete(client);
      });
      ws.on('error', () => {
        this.removeClientPresence(client);
        this.clients.delete(client);
      });
    });

    this.syncTimerHandle = setInterval(() => {
      for (const client of this.clients) this.getAuthenticatedClientUser(client);
      onSyncTick();
    }, 15_000);
    // Presence sweep: drop viewers whose heartbeat stopped and tell the
    // remaining viewers of each affected chat. Runs on its own cadence so a
    // test can observe TTL expiry quickly (presenceSweepMs option).
    this.presenceSweepTimer = setInterval(() => {
      for (const affected of pruneExpiredViewers(this.presence, Date.now(), this.viewerTtlMs)) {
        this.broadcastChatViewers(affected.deviceId, affected.chatJid);
      }
    }, options?.presenceSweepMs ?? 15_000);
  }


  /**
   * Phase 4 (multi-gateway): the BRIDGE_STATUS frame — one entry per
   * connection ({connection_id, connection_name, status, live socket
   * ids}), devices filtered to what this user may see. The old flat
   * device-list field is gone (it could not say which connection a
   * device belonged to); the frontend reads only the frame code, and
   * per-connection entries carry the same device lists.
   */
  buildBridgeStatusFrame(user: PublicUser): {
    code: string;
    message: string;
    result: {upstream_connections: UpstreamConnectionStatus[]};
  } {
    const {connections, anyDeviceVisible} = buildBridgeStatusConnections(
      user,
      this.listUpstreamConnections(),
    );
    return {
      code: 'BRIDGE_STATUS',
      message: anyDeviceVisible ? 'connected' : 'idle',
      result: {upstream_connections: connections},
    };
  }

  /**
   * Re-broadcast the FULL BRIDGE_STATUS frame to every connected
   * client — called on every per-connection status transition, and
   * only then (no periodic broadcast without a change). Sent
   * immediately, outside the batch queue, and never through
   * shouldDeliverWsEventToUser: the frame carries no message content,
   * only per-connection status + the device ids this user may see.
   * There is no separate gateway-status event: the frame itself is
   * the single status contract (specs/ws.md).
   */
  broadcastBridgeStatus(): void {
    for (const client of [...this.clients]) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      const liveUser = this.getAuthenticatedClientUser(client);
      if (!liveUser) continue;
      client.socket.send(JSON.stringify(this.buildBridgeStatusFrame(liveUser)));
    }
  }

  /**
   * P2-1 presence, client→server. Accepted frames:
   *   {code: 'CHAT_VIEWING' | 'CHAT_VIEWING_HEARTBEAT', device_id, chat_jid}
   *   {code: 'CHAT_LEAVING', device_id, chat_jid}
   * The sender must be signed in, allowed on the device, and allowed to read
   * the chat; anything else (bad JSON, unknown code, missing fields, no
   * access) is silently ignored. A successful view/heartbeat/leaving
   * broadcasts the updated CHAT_VIEWERS list to the viewers of that chat.
   */
  private handleClientMessage(client: BridgeClient, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const frame = parsed as Record<string, unknown>;
    const code = typeof frame.code === 'string' ? frame.code : '';
    if (code !== 'CHAT_VIEWING' && code !== 'CHAT_VIEWING_HEARTBEAT' && code !== 'CHAT_LEAVING') {
      return;
    }
    const deviceId = typeof frame.device_id === 'string' ? frame.device_id.trim() : '';
    const chatJid = typeof frame.chat_jid === 'string' ? frame.chat_jid.trim() : '';
    if (!deviceId || !chatJid) return;
    const liveUser = this.getAuthenticatedClientUser(client);
    if (!liveUser) return;
    // Stage 6 (F2): presence is per (connection, device) — the frame
    // carries connection_id when the browser knows it.
    const frameConnectionId =
      typeof frame.connection_id === 'string' && frame.connection_id.trim()
        ? frame.connection_id.trim()
        : undefined;
    if (!hasDeviceAccess(liveUser, deviceId, frameConnectionId)) return;
    if (!hasChatReadPermission(liveUser, chatJid)) return;
    const displayName = liveUser.display_name?.trim() || liveUser.username;

    if (code === 'CHAT_LEAVING') {
      removeChatViewing(this.presence, {
        deviceId,
        chatJid,
        userId: liveUser.id,
        connectionId: client.connectionId,
        gatewayConnectionId: frameConnectionId,
      });
    } else {
      registerChatViewing(this.presence, {
        userId: liveUser.id,
        displayName,
        deviceId,
        chatJid,
        connectionId: client.connectionId,
        // Task 2.9 (U8): the socket UUID stays the tab identity above;
        // the gateway id is stored separately so the same device id on
        // two gateways keeps two viewer lists.
        gatewayConnectionId: frameConnectionId ?? '',
      });
    }
    this.broadcastChatViewers(deviceId, chatJid);
  }


  /**
   * Send the current viewer list of one chat to every connected client that
   * is viewing that chat. Delivered immediately (not through the batch
   * queue) and never through shouldDeliverWsEventToUser: the payload carries
   * only viewer names, no message content, so lifecycle redaction does not
   * apply — but the recipients are exactly the chat's viewers, each of whom
   * already passed the device + chats:read check when they announced.
   *
   * Task 2.9 (U8): one broadcast per gateway — the same (device, chat) on
   * two gateways is two different chats, so each gateway's viewers get
   * only their own list, and only on their own sockets.
   */
  private broadcastChatViewers(deviceId: string, chatJid: string): void {
    const normalizedDevice = deviceId.trim();
    const normalizedJid = chatJid.trim().toLowerCase();
    // Group the chat's viewers by gateway; each group gets its own
    // payload, delivered only to that gateway's sockets.
    const groups = new Map<string, {socketIds: Set<string>; viewers: PresenceViewer[]}>();
    for (const viewer of this.presence.values()) {
      if (viewer.deviceId !== normalizedDevice || viewer.chatJid !== normalizedJid) {
        continue;
      }
      const gateway = viewer.gatewayConnectionId ?? '';
      let group = groups.get(gateway);
      if (!group) {
        group = {
          socketIds: new Set<string>(),
          viewers: getChatViewers(this.presence, deviceId, chatJid, gateway),
        };
        groups.set(gateway, group);
      }
      group.socketIds.add(viewer.connectionId);
    }
    for (const [gateway, group] of groups) {
      const payload = buildChatViewersPayload(deviceId, chatJid, group.viewers, gateway);
      const serialized = JSON.stringify(payload);
      for (const client of this.clients) {
        if (!group.socketIds.has(client.connectionId)) continue;
        if (client.socket.readyState !== WebSocket.OPEN) continue;
        if (!this.getAuthenticatedClientUser(client)) continue;
        client.socket.send(serialized);
      }
    }
  }


  private removeClientPresence(client: BridgeClient): void {
    for (const affected of removeViewersForConnection(this.presence, client.connectionId)) {
      this.broadcastChatViewers(affected.deviceId, affected.chatJid);
    }
  }

  disconnectSession(token: string): void {
    const sessionHash = hashSessionToken(token);
    revokeWsTickets(sessionHash);
    for (const client of this.clients) {
      if (client.sessionHash === sessionHash) this.disconnectClient(client);
    }
  }

  private disconnectClient(client: BridgeClient): void {
    this.removeClientPresence(client);
    client.pending = [];
    client.socket.close(4001, 'Session revoked');
    this.clients.delete(client);
  }

  private getAuthenticatedClientUser(client: BridgeClient): PublicUser | null {
    const user = this.getCachedLiveUser(client.userId);
    if (user?.is_active && hasActiveSession(client.sessionHash, client.userId)) return user;
    this.disconnectClient(client);
    return null;
  }

  private getCachedLiveUser(userId: number): PublicUser | null {
    const version = getUserCacheVersion();
    const now = Date.now();
    const hit = this.userCache.get(userId);
    if (hit && hit.version === version && now - hit.fetchedAt < 10_000) {
      return hit.user;
    }
    const fresh = getUserById(userId);
    this.userCache.set(userId, {user: fresh, version, fetchedAt: now});
    return fresh;
  }

  broadcast(payload: unknown): void {
    // MESSAGE_REACTION bypasses the batch queue (see sendImmediate): a
    // reaction is order- and latency-sensitive — its sender already gated it
    // by timestamp, and a client waiting for the next reaction must never
    // observe an older queued reaction first. Every other event is buffered
    // below and flushed together.
    const code =
      typeof (payload as {code?: unknown} | null)?.code === 'string'
        ? ((payload as {code: string}).code as string)
        : '';
    if (isGowaReactionEvent(code)) {
      for (const client of this.clients) {
        if (client.socket.readyState !== WebSocket.OPEN) continue;
        const liveUser = this.getAuthenticatedClientUser(client);
        if (!liveUser) continue;
        const decision = shouldDeliverWsEventToUser(liveUser, payload);
        if (!decision.allowed) continue;
        this.sendImmediate(
          client,
          decision.filteredPayload !== undefined ? decision.filteredPayload : payload,
        );
      }
      return;
    }
    for (const client of this.clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      const liveUser = this.getAuthenticatedClientUser(client);
      if (!liveUser) continue;
      const decision = shouldDeliverWsEventToUser(liveUser, payload);
      if (!decision.allowed) continue;
      client.pending.push(decision.filteredPayload !== undefined ? decision.filteredPayload : payload);
      if (client.pending.length >= WS_BATCH_MAX_EVENTS) {
        this.flushClient(client);
      }
    }
    this.scheduleFlush();
  }

  // Deliver one event synchronously, exactly as broadcast() did before
  // batching: flush anything already queued for this client first so the
  // immediate event never overtakes an earlier one, then send it without
  // waiting for the flush window. Used for MESSAGE_REACTION, where the
  // 100ms queue delay let a stale reaction from an earlier action be
  // delivered after the next action had already started waiting for its own
  // reaction (tests/message-reactions.test.ts: first-match waiters resolved

  private sendImmediate(client: BridgeClient, payload: unknown): void {
    this.flushClient(client);
    if (client.socket.readyState !== WebSocket.OPEN) return;
    if (!this.getAuthenticatedClientUser(client)) return;
    client.socket.send(JSON.stringify(payload));
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    if (![...this.clients].some((client) => client.pending.length > 0)) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushAll();
    }, WS_BATCH_FLUSH_MS);
  }

  private flushAll(): void {
    for (const client of [...this.clients]) this.flushClient(client);
  }

  private flushClient(client: BridgeClient): void {
    if (client.pending.length === 0) return;
    const events = client.pending;
    client.pending = [];
    if (client.socket.readyState !== WebSocket.OPEN) return;
    // Re-check the session at flush time so a revocation between enqueue and
    // flush drops the batch instead of delivering it.
    if (!this.getAuthenticatedClientUser(client)) return;
    if (events.length === 1) {
      client.socket.send(JSON.stringify(events[0]));
    } else {
      client.socket.send(JSON.stringify({code: WS_BATCH_CODE, message: '', result: {events}}));
    }
  }

  sendToUser(userId: number, payload: unknown): void {
    const serialized = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.userId !== userId || client.socket.readyState !== WebSocket.OPEN) continue;
      if (this.getAuthenticatedClientUser(client)) client.socket.send(serialized);
    }
  }

  shutdown(): void {
    if (this.syncTimerHandle) {
      clearInterval(this.syncTimerHandle);
      this.syncTimerHandle = null;
    }
    if (this.presenceSweepTimer) {
      clearInterval(this.presenceSweepTimer);
      this.presenceSweepTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushAll();
    this.wss.close();
  }
}
