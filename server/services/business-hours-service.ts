import {
  isGroupJid,
  isNewsletterJid,
  isStatusBroadcastJid,
  normalizeWhatsAppJid,
  resolveIsFromMe,
} from '../../shared/whatsapp-identity.ts';
import {
  isWithinBusinessHours,
  nextOpeningTime,
  pickVariantIndex,
  renderAwayMessage,
  sampleDelayMs,
} from '../../shared/business-hours.ts';
import {
  claimPendingAwayReply,
  getAwayReplyLog,
  getBusinessHoursSettings,
  getDeletedChat,
  getPendingAwayReply,
  hasAgentRepliedSince,
  isChatBlocked,
  listPendingAwayReplies,
  deletePendingAwayReply,
  updateAwayReplyLog,
  upsertCachedMessages,
  type PendingAwayReply,
} from '../db.ts';
import {gowaFetch} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';

// Re-export the pure rules so the service is the single server-side surface
// for business-hours logic (the pure functions live in shared/).
export {
  isWithinBusinessHours,
  nextOpeningTime,
  pickVariantIndex,
  renderAwayMessage,
  sampleDelayMs,
  windowsOverlap,
} from '../../shared/business-hours.ts';

export type AwayReplyOutcome = 'sent' | 'cancelled' | 'failed' | 'gone';

export interface BusinessHoursDeps {
  /** Defaults to Date.now. Injectable so tests never wait real minutes. */
  now?: () => number;
  /** Defaults to Math.random. Injectable for deterministic tests. */
  random?: () => number;
  /** Defaults to gowaFetch('/send/message'). Injectable for tests. */
  sendMessage?: (deviceId: string, jid: string, text: string) => Promise<{message_id?: string}>;
  /** Broadcast a live event to connected clients (the ws-bridge). */
  broadcast?: (event: unknown) => void;
  /** Defaults to setTimeout. Injectable so tests capture timers. */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  /** Defaults to clearTimeout. */
  clearTimeoutFn?: (handle: unknown) => void;
}

export interface InboundMessageInput {
  deviceId: string;
  chatJid: string;
  senderJid: string;
  // Stage 6 (F1): the connection the inbound message arrived on.
  connectionId?: string;
  /** The gateway is_from_me flag, when present. */
  gatewayIsFromMe?: boolean | null;
  /** The device's own JID, for is_from_me derivation. */
  deviceOwnJid?: string;
  /** JIDs of the library's own accounts (internal numbers never get a reply). */
  internalJids?: Iterable<string>;
  nowMs?: number;
  /**
   * The inbound event's timestamp in ms (from the relay). A late event
   * for a deleted chat is dropped before any write — the same rule as
   * the inbound path (re-review round 3, fix 1): no timestamp proves
   * nothing, so an absent one reads as 0 and is dropped too.
   */
  eventTimestampMs?: number;
}

interface ResolvedDeps {
  now: () => number;
  random: () => number;
  sendMessage: (deviceId: string, jid: string, text: string, connectionId?: string) => Promise<{message_id?: string}>;
  broadcast?: (event: unknown) => void;
  setTimeoutFn: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn: (handle: unknown) => void;
}

function resolveDeps(deps?: BusinessHoursDeps): ResolvedDeps {
  return {
    now: deps?.now ?? Date.now,
    random: deps?.random ?? Math.random,
    sendMessage:
      deps?.sendMessage ??
      ((deviceId: string, jid: string, text: string, connectionId?: string) =>
        gowaFetch<{message_id?: string}>('/send/message', {
          method: 'POST',
          deviceId,
          connectionId: resolveRoutingConnectionId(deviceId, connectionId),
          timeoutMs: 5_000,
          body: {phone: jid, message: text},
        })),
    broadcast: deps?.broadcast,
    setTimeoutFn:
      deps?.setTimeoutFn ??
      ((fn: () => void, ms: number) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return timer;
      }),
    clearTimeoutFn:
      deps?.clearTimeoutFn ??
      ((handle: unknown) => {
        clearTimeout(handle as NodeJS.Timeout);
      }),
  };
}

// Armed timers, keyed by pending row id. The registry lets the processor
// re-arm after a restart and lets shutdown clear everything at once.
const armedTimers = new Map<number, {handle: unknown; clear: (handle: unknown) => void}>();

function armPendingReply(pending: PendingAwayReply, deps: ResolvedDeps): void {
  disarmPendingReply(pending.id);
  const delayMs = Math.max(0, pending.scheduled_at - deps.now());
  const handle = deps.setTimeoutFn(() => {
    // firePendingAwayReply disarms this timer first (clearing the handle
    // is a no-op for a timer that already fired).
    void firePendingAwayReply(pending.id, deps);
  }, delayMs);
  armedTimers.set(pending.id, {handle, clear: deps.clearTimeoutFn});
}

function disarmPendingReply(pendingId: number): void {
  const armed = armedTimers.get(pendingId);
  if (!armed) return;
  try {
    armed.clear(armed.handle);
  } catch {
    // A cleared timer is already gone; nothing to do.
  }
  armedTimers.delete(pendingId);
}

/** Clear every armed away-reply timer (server shutdown / tests). */
export function shutdownBusinessHoursTimers(): void {
  for (const id of [...armedTimers.keys()]) disarmPendingReply(id);
}

/**
 * The inbound hook, called from the ws-bridge for every MESSAGE /
 * MESSAGE_RECEIVED frame (WS and webhook alike, after the message itself
 * was persisted). Fail-silent: any unexpected error only logs.
 *
 * Schedules one delayed away reply when ALL of these hold:
 * - 1:1 inbound (not a group/newsletter/status, not from the device
 *   itself, not an internal library number, not a blocked chat),
 * - the device has business hours enabled,
 * - the message arrived outside every window,
 * - no reply was sent/scheduled for this customer in the last 12h.
 */
export async function maybeScheduleAwayReply(
  input: InboundMessageInput,
  depsInput?: BusinessHoursDeps,
): Promise<PendingAwayReply | null> {
  const deps = resolveDeps(depsInput);
  try {
    const deviceId = input.deviceId.trim();
    const chatJid = normalizeWhatsAppJid(input.chatJid) || input.chatJid.trim();
    const senderJid = normalizeWhatsAppJid(input.senderJid);
    if (!deviceId || !chatJid || !senderJid) return null;
    if (isGroupJid(chatJid) || isNewsletterJid(chatJid) || isStatusBroadcastJid(chatJid)) {
      return null;
    }
    if (resolveIsFromMe(senderJid, input.deviceOwnJid, input.gatewayIsFromMe ?? undefined)) {
      return null;
    }
    if (input.internalJids) {
      for (const internal of input.internalJids) {
        if (normalizeWhatsAppJid(internal) === senderJid) return null;
      }
    }
    const connectionId = input.connectionId ?? '';
    // Re-review round 3, fix 1: a late inbound message for a deleted
    // chat must not schedule an away reply. handleUpstreamGowaEvent
    // already drops the message itself, but the relay treats its null
    // as "not consumed" and this hook would still claim a pending
    // reply — and the timer would later send into cached_messages,
    // resurrecting the chat. The guard runs before claimPendingAwayReply,
    // i.e. before any write. A genuinely new message (timestamp after
    // the deletion) passes through by design.
    const tombstone = getDeletedChat(connectionId, deviceId, chatJid);
    if (tombstone && (input.eventTimestampMs ?? 0) <= tombstone.deleted_at_ms) {
      return null;
    }
    if (isChatBlocked(deviceId, chatJid, connectionId)) return null;

    const settings = getBusinessHoursSettings(deviceId, connectionId);
    if (!settings.enabled) return null;
    const nowMs = input.nowMs ?? deps.now();
    // Broken config (incl. an empty windows list) reads as inside hours,
    // so it schedules nothing — fail-silent, never spams all customers.
    if (isWithinBusinessHours(settings.windows, nowMs, settings.utc_offset_min)) return null;

    const delayMs = sampleDelayMs(settings.min_delay_min, settings.max_delay_min, deps.random);
    const pending = claimPendingAwayReply(deviceId, chatJid, nowMs + delayMs, nowMs, connectionId);
    if (!pending) return null;
    armPendingReply(pending, deps);
    return pending;
  } catch (err) {
    console.warn('[business-hours] schedule failed', err);
    return null;
  }
}

/**
 * Fire one pending reply: re-check the world at send time (settings still
 * enabled, still outside hours, no agent reply since scheduling), render
 * {open_time} fresh, pick a variant that is not the last one sent to this
 * customer, send via the gateway, persist as outgoing BEFORE broadcasting.
 * Any failure deletes the pending row with no retry queue.
 */
export async function firePendingAwayReply(
  pendingId: number,
  depsInput?: BusinessHoursDeps,
): Promise<AwayReplyOutcome> {
  const deps = resolveDeps(depsInput);
  disarmPendingReply(pendingId); // the timer already fired; clear its handle
  try {
    const pending = getPendingAwayReply(pendingId);
    if (!pending) return 'gone';
    // Stage 6 (F1): the pending row's own connection scopes every check
    // and write below — settings, agent-reply check, cache, log.
    const connectionId = pending.connection_id ?? '';
    const cancel = (): AwayReplyOutcome => {
      deletePendingAwayReply(pendingId);
      return 'cancelled';
    };
    const settings = getBusinessHoursSettings(pending.device_id, connectionId);
    if (!settings.enabled) return cancel();
    const nowMs = deps.now();
    if (isWithinBusinessHours(settings.windows, nowMs, settings.utc_offset_min)) {
      return cancel();
    }
    if (hasAgentRepliedSince(pending.device_id, pending.jid, pending.created_at, connectionId)) {
      return cancel();
    }
    const opening = nextOpeningTime(settings.windows, nowMs, settings.utc_offset_min);
    if (!opening) return cancel();
    const log = getAwayReplyLog(pending.device_id, pending.jid, connectionId);
    const variantIdx = pickVariantIndex(
      settings.away_messages.length,
      log?.last_variant_idx ?? -1,
      deps.random,
    );
    const text = renderAwayMessage(settings.away_messages[variantIdx], opening.label);

    let sent: {message_id?: string};
    try {
      sent = await deps.sendMessage(pending.device_id, pending.jid, text, connectionId);
    } catch (err) {
      console.warn('[business-hours] send failed, dropping pending reply', err);
      deletePendingAwayReply(pendingId);
      return 'failed';
    }

    const messageId =
      typeof sent?.message_id === 'string' && sent.message_id.trim()
        ? sent.message_id.trim()
        : `away-reply-${pending.id}`;
    const sentAtIso = new Date(nowMs).toISOString();
    try {
      upsertCachedMessages(pending.device_id, pending.jid, [
        {
          id: messageId,
          chat_jid: pending.jid,
          sender_jid: 'me',
          content: text,
          timestamp: sentAtIso,
          is_from_me: true,
          media_type: '',
          filename: '',
          url: '',
          file_length: 0,
        },
      ], {connectionId});
      updateAwayReplyLog(pending.device_id, pending.jid, {
        lastSentAtMs: nowMs,
        lastVariantIdx: variantIdx,
      }, connectionId);
      deletePendingAwayReply(pendingId);
    } catch (err) {
      console.warn('[business-hours] persist after send failed', err);
      deletePendingAwayReply(pendingId);
      return 'failed';
    }
    // Persisted before broadcast (AGENTS.md): the open chat updates live.
    deps.broadcast?.({
      code: 'MESSAGE',
      message: '',
      device_id: pending.device_id,
      ...(connectionId ? {connection_id: connectionId} : {}),
      result: {
        id: messageId,
        chat_jid: pending.jid,
        sender_jid: 'me',
        content: text,
        timestamp: sentAtIso,
        is_from_me: true,
        media_type: '',
      },
    });
    return 'sent';
  } catch (err) {
    console.warn('[business-hours] fire failed', err);
    try {
      deletePendingAwayReply(pendingId);
    } catch {
      // The row may already be gone; the failure is still terminal.
    }
    return 'failed';
  }
}

/**
 * Re-arm every pending row (server start): overdue rows fire immediately,
 * future rows keep their remaining delay. Returns the armed count.
 */
export function rearmPendingAwayReplies(depsInput?: BusinessHoursDeps): number {
  const deps = resolveDeps(depsInput);
  const pending = listPendingAwayReplies();
  for (const row of pending) {
    try {
      armPendingReply(row, deps);
    } catch (err) {
      console.warn('[business-hours] re-arm failed', row.id, err);
    }
  }
  return pending.length;
}

/**
 * Start the business-hours processor: re-arm pending rows now and return a
 * stop function that disarms every timer (called on server shutdown).
 */
export function startBusinessHoursProcessor(depsInput?: BusinessHoursDeps): () => void {
  rearmPendingAwayReplies(depsInput);
  return () => shutdownBusinessHoursTimers();
}
