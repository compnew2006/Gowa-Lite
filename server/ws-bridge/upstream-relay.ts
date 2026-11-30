// Phase 4 (arch-simplify): upstream half of the WS bridge — GOWA
// sockets per device, /devices reconcile, event routing into
// relayScopedEvent, and the business-hours hook. Split out of
// server/ws-bridge.ts; behaviour unchanged. The relay reaches connected
// browsers only through the injected broadcast callback; it never touches
// client sockets directly.
import {WebSocket} from 'ws';
import {resolveDeviceOwnJid, resolveIsFromMe} from '../../shared/whatsapp-identity.ts';
import {asRecord, unwrapGowaPayload} from '../../shared/gowa-payload.ts';
import {getGowaConfig} from '../db.ts';
import {GowaError, gowaFetch, type GowaDevice} from '../gowa-client.ts';
import {resolveDefaultConnectionId, resolveDeviceConnection} from '../services/gateway-binding.ts';
import {buildUpstreamWsTarget, findEventDevice, type GowaUpstreamEvent} from './event-routing.ts';
import {maybeScheduleAwayReply} from '../services/business-hours-service.ts';
import {readGowaEventChatJid, readGowaIncomingMessageId} from '../services/chat-sync.ts';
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
}

const MESSAGE_REPLAY_WINDOW_MS = 30_000;
const MAX_RECENT_MESSAGES = 2_048;

export class UpstreamRelay {
  // Test seam (tests/phase8-hardening.test.ts): the test registers a fake
  // upstream socket directly and drives scheduleReconnect through it;
  // GowaWsBridge re-exposes the live maps for that seam.
  upstreamSockets = new Map<string, WebSocket>();
  // Test seam (tests/phase3-is-from-me-relay.test.ts): the relay test
  // seeds this list directly; GowaWsBridge re-exposes it for that seam.
  upstreamDevices: GowaDevice[] = [];
  private recentMessages = new Map<string, number>();
  reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Test-only guard: when true, reconcileUpstreams() is a no-op (see below).
  // Production bridges never set this — they always reconcile /devices.
  private readonly reconcileDisabled: boolean;
  private readonly broadcastFn: (payload: unknown) => void;
  private onUpstreamEvent?: (deviceId: string, event: GowaUpstreamEvent) => boolean | void;

  constructor(options: UpstreamRelayOptions) {
    this.broadcastFn = options.broadcast;
    this.onUpstreamEvent = options.onUpstreamEvent;
    this.reconcileDisabled = options.disableReconcile ?? false;
  }

  /** Socket ids currently held upstream, for the client's BRIDGE_STATUS frame. */
  listUpstreamDeviceIds(): string[] {
    return [...this.upstreamSockets.keys()];
  }

  async resolveWebhookDevice(source: string, sessionId: string): Promise<string | undefined> {
    return findEventDevice(this.upstreamDevices, source, sessionId) ??
      findEventDevice(
        (await gowaFetch<GowaDevice[]>('/devices', {
          connectionId: resolveDefaultConnectionId(),
        })) ?? [],
        source,
        sessionId,
      );
  }

  /**
   * The device's own WhatsApp JID, resolved from the last `/devices` list
   * (reconciled every 15s). '' when the device is unknown or carries no
   * usable JID/phone — callers then fall back to the gateway flag alone.
   *
   * Phase 3: the relay holds only the default connection's device list.
   * A request scoped to another connection cannot be answered from it
   * (Phase 4 gives the relay a per-connection index), and a connection-
   * less request for a device known on two connections must not guess —
   * both return ''. A device with no local binding falls through to the
   * list lookup as before (the gateway is the authority for it).
   */
  getDeviceOwnJid(deviceId: string, connectionId?: string): string {
    if (connectionId) {
      if (connectionId !== resolveDefaultConnectionId()) return '';
    } else {
      try {
        resolveDeviceConnection(deviceId);
      } catch (err) {
        if (err instanceof GowaError && err.code === 'DEVICE_CONNECTION_AMBIGUOUS') return '';
      }
    }
    const device = this.upstreamDevices.find((dev) => dev.id === deviceId);
    if (device) {
      const resolved = resolveDeviceOwnJid(device);
      if (resolved) return resolved;
    }
    return resolveDeviceOwnJid({id: deviceId});
  }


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
  private withDerivedIsFromMe(deviceId: string, event: GowaUpstreamEvent): GowaUpstreamEvent {
    const code = (event.code || '').toUpperCase();
    if (code !== 'MESSAGE' && code !== 'MESSAGE_RECEIVED') return event;
    const ownJid = this.getDeviceOwnJid(deviceId);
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


  relayScopedEvent(deviceId: string, event: GowaUpstreamEvent): void {
    const scoped = {...event, device_id: deviceId};
    const code = scoped.code.toUpperCase();
    const id = code === 'MESSAGE' || code === 'MESSAGE_RECEIVED' ? readGowaIncomingMessageId(event.result) : '';
    const chatJid = id ? readGowaEventChatJid(event.result) : '';
    if (id && !chatJid) return;
    const key = id ? JSON.stringify([deviceId, chatJid, id]) : '';
    const now = Date.now();
    if (key && (this.recentMessages.get(key) ?? 0) > now) return;

    const consumed = this.onUpstreamEvent?.(deviceId, scoped);
    if (key) {
      this.recentMessages.delete(key);
      this.recentMessages.set(key, now + MESSAGE_REPLAY_WINDOW_MS);
      if (this.recentMessages.size > MAX_RECENT_MESSAGES) {
        const oldest = this.recentMessages.keys().next().value;
        if (oldest !== undefined) this.recentMessages.delete(oldest);
      }
    }
    if (code === 'MESSAGE' || code === 'MESSAGE_RECEIVED') {
      this.maybeScheduleBusinessHoursReply(deviceId, scoped, consumed);
    }
    if (!consumed) this.broadcastFn(this.withDerivedIsFromMe(deviceId, scoped));
  }


  /**
   * Track E1: business-hours auto-reply hook. Runs for every 1:1 inbound
   * MESSAGE frame (WS and webhook alike — both flow through
   * relayScopedEvent, after handleUpstreamGowaEvent persisted the
   * message). Skipped when the frame was consumed upstream (a close-rating
   * reply, not a new customer message). The service owns every remaining
   * check and fails silent; this method only extracts the sender/flag and
   * the library's own JIDs (internal numbers never get a reply).
   */
  private maybeScheduleBusinessHoursReply(
    deviceId: string,
    event: GowaUpstreamEvent,
    consumed: boolean | void,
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
      for (const dev of this.upstreamDevices) {
        const own = resolveDeviceOwnJid(dev);
        if (own) internalJids.add(own);
      }
      void maybeScheduleAwayReply(
        {
          deviceId,
          chatJid,
          senderJid: senderRaw,
          gatewayIsFromMe: typeof gatewayFlag === 'boolean' ? gatewayFlag : undefined,
          deviceOwnJid: this.getDeviceOwnJid(deviceId),
          internalJids,
        },
        {broadcast: (evt) => this.broadcastFn(evt)},
      ).catch((err) => console.error('[business-hours] schedule failed', err));
    } catch (err) {
      console.error('[business-hours] hook failed', err);
    }
  }


  async reconcileUpstreams(): Promise<void> {
    // Test-only guard (disableReconcile): the bridge under test owns its
    // upstreamDevices list (seeded by the test). Fetching /devices here
    // would let an outside gateway replace that list — on the VPS the live
    // .env's GOWA_URL did exactly that and wiped the relay test's fake
    // device (P1-18 failure #63). Skipping the fetch changes nothing in
    // production: the flag defaults to false and every production bridge
    // reconciles as before.
    if (this.reconcileDisabled) return;
    const config = getGowaConfig();
    if (!config.url) {
      this.closeAllUpstreams();
      return;
    }

    let devices: GowaDevice[] = [];
    try {
      devices =
        (await gowaFetch<GowaDevice[]>('/devices', {
          connectionId: resolveDefaultConnectionId(),
          timeoutMs: 6_000,
        })) ?? [];
    } catch {
      return;
    }
    if (!Array.isArray(devices)) return;
    this.upstreamDevices = devices;

    const desiredIds = new Set<string>();
    if (devices.length === 0) {
      desiredIds.add('');
    } else {
      for (const dev of devices) {
        desiredIds.add(dev.id);
      }
    }

    for (const [id, sock] of this.upstreamSockets.entries()) {
      if (!desiredIds.has(id)) {
        sock.close();
        this.upstreamSockets.delete(id);
      }
    }

    for (const deviceId of desiredIds) {
      if (!this.upstreamSockets.has(deviceId)) {
        this.connectUpstream(deviceId);
      }
    }
  }

  resetAndReconnect(): void {
    this.closeAllUpstreams();
    void this.reconcileUpstreams();
  }

  private closeAllUpstreams(): void {
    this.upstreamDevices = [];
    this.recentMessages.clear();
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    for (const sock of this.upstreamSockets.values()) {
      sock.close();
    }
    this.upstreamSockets.clear();
  }

  private connectUpstream(deviceId: string): void {
    const config = getGowaConfig();
    const target = buildUpstreamWsTarget(config, deviceId, {
      allowQueryAuth: process.env.GOWA_WS_QUERY_AUTH === 'true',
    });
    if (!target) return;

    const existing = this.upstreamSockets.get(deviceId);
    if (existing) return;

    try {
      const upstream = new WebSocket(target.url, {headers: target.headers});
      this.upstreamSockets.set(deviceId, upstream);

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
            if (this.upstreamSockets.get(deviceId) !== upstream) return;
            if (parsed.code === 'LIST_DEVICES') {
              if (this.upstreamSockets.keys().next().value === deviceId && Array.isArray(parsed.result)) {
                this.broadcastFn({code: parsed.code, result: parsed.result});
              }
              return;
            }
            const result = asReactionRecord(parsed.result);
            const source = parsed.device_id ?? result?.device_id;
            const session = parsed.session_id ?? result?.session_id;
            const resolved = findEventDevice(this.upstreamDevices,
              typeof source === 'string' ? source.trim() : '', typeof session === 'string' ? session.trim() : '');
            // GOWA can publish the same frame on every socket. The socket URL does not identify its source.
            if (!deviceId || resolved !== deviceId) return;
            if (isGowaReactionEvent(parsed.code)) {
              const change = readGowaReaction(parsed.result);
              if (change) {
                const event = recordMessageReaction(deviceId, change.chatJid, change.messageId, change.reaction);
                if (event) this.broadcastFn(event);
              }
              return;
            }
            this.relayScopedEvent(deviceId, {
              code: parsed.code,
              message: parsed.message ?? '',
              result: parsed.result ?? null,
            });
          }
        } catch (err) {
          if (raw.trim().startsWith('{')) {
            console.warn('[ws-bridge] malformed upstream JSON frame', deviceId || 'default', err);
          }
        }
      });

      upstream.on('close', () => {
        if (this.upstreamSockets.get(deviceId) === upstream) {
          this.upstreamSockets.delete(deviceId);
          this.scheduleReconnect(deviceId);
        }
      });

      upstream.on('error', (err) => {
        console.error('[ws-bridge] upstream socket error', deviceId || 'default', err.message);
        if (this.upstreamSockets.get(deviceId) === upstream) {
          this.upstreamSockets.delete(deviceId);
          this.scheduleReconnect(deviceId);
          try {
            upstream.terminate();
          } catch {
            // ignore terminate failure
          }
        }
      });
    } catch (err) {
      console.error('[ws-bridge] upstream connect failed', deviceId || 'default', err);
      this.scheduleReconnect(deviceId);
    }
  }

  // Test seam (tests/phase8-hardening.test.ts): the test drives the
  // upstream-error reconnect path through this method directly.
  scheduleReconnect(deviceId: string): void {
    if (this.reconnectTimers.has(deviceId)) return;
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(deviceId);
      this.connectUpstream(deviceId);
    }, 10_000);
    this.reconnectTimers.set(deviceId, timer);
  }


  shutdown(): void {
    this.closeAllUpstreams();
  }
}
