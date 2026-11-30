import {parseTimestampMs, withImmediateTransaction} from '../db.ts';
import {listCachedCustomerMessagesSince} from '../db/messages-repo.ts';
import {
  insertChatLifecycleEventRow,
  readChatAssignmentRow,
  updateChatAssignmentActivityAndTitle,
  upsertChatAssignmentRow,
  type ChatAssignmentInfo,
} from '../db/lifecycle-repo.ts';
import {
  isGroupJid,
  isNewsletterJid,
  isStatusBroadcastJid,
  normalizeWhatsAppJid,
} from '../../shared/whatsapp-identity.ts';
import {captureChatCloseRating, expireChatCloseRatings} from './chat-close-rating.ts';
import {buildLifecycleWsPayload} from './chat-lifecycle-shared.ts';
import type {ChatLifecycleWsPayload} from './chat-lifecycle-shared.ts';

/**
 * Phase 5 (multi-gateway): read an assignment row by its exact connection
 * first, falling back to the transitional '' row (see scoped-read.ts —
 * every writer still stamps ''). Writes always use the FOUND row's
 * connection, never the requested one, so the reopen path never forks a
 * second row for the same chat.
 */
function readAssignmentWithFallback(
  deviceId: string,
  chatJid: string,
  connectionId: string,
): ChatAssignmentInfo | null {
  if (connectionId) {
    const exact = readChatAssignmentRow(deviceId, chatJid, connectionId);
    if (exact) return exact;
  }
  return readChatAssignmentRow(deviceId, chatJid, '');
}

export function handleIncomingCustomerMessageLifecycle(
  deviceIdRaw: string,
  chatJidRaw: string,
  messageTimestampMs?: number,
  cachedTitle?: string,
  connectionId = '',
): ChatLifecycleWsPayload | null {
  const deviceId = deviceIdRaw.trim();
  const trimmedJid = chatJidRaw.trim();
  const chatJid = normalizeWhatsAppJid(trimmedJid) || trimmedJid;
  if (
    !deviceId ||
    !chatJid ||
    isStatusBroadcastJid(chatJid) ||
    isNewsletterJid(chatJid) ||
    isGroupJid(chatJid)
  ) {
    return null;
  }

  return withImmediateTransaction(() => {
    const existing = readAssignmentWithFallback(deviceId, chatJid, connectionId);
    const writeConnectionId = existing?.connection_id ?? '';
    const activityMs = Math.max(
      existing?.last_activity_ms ?? 0,
      Number.isFinite(messageTimestampMs) && (messageTimestampMs ?? 0) > 0
        ? (messageTimestampMs as number)
        : 0,
      Date.now(),
    );

    if (!existing) {
      return null;
    }

    if (existing.status !== 'closed') {
      if (activityMs > existing.last_activity_ms || (cachedTitle && cachedTitle.trim() && !existing.cached_title)) {
        updateChatAssignmentActivityAndTitle(deviceId, chatJid, activityMs, cachedTitle ?? '', writeConnectionId);
      }
      return null;
    }

    // GOWA may round timestamps to seconds. Ignore history older than this close.
    const closedAt = parseTimestampMs(existing.closed_at || '');
    if (messageTimestampMs && messageTimestampMs < Math.floor(closedAt / 1000) * 1000) return null;

    expireChatCloseRatings(deviceId, chatJid, writeConnectionId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      status: 'pending',
      assignedUserId: null,
      assignedAt: null,
      claimedAt: null,
      closedById: null,
      closedAt: null,
      closeReason: '',
      cachedTitle: (cachedTitle ?? '').trim() || existing.cached_title,
      lastActivityMs: activityMs,
      updatedAt: nowMs,
    });

    const event = insertChatLifecycleEventRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      eventType: 'reopened_by_customer',
      actorUserId: null,
      actorName: '',
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return buildLifecycleWsPayload(assignment, event);
  });
}

/**
 * A non-from-me message considered for reopen evaluation. Callers pass only
 * non-from-me messages; `captureChatCloseRating` decides whether one is a
 * close-rating reply (content 1–5 while a rating is pending).
 */
export interface ReopenCandidateMessage {
  id: string;
  text: string;
  mediaType: string;
  timestampMs: number;
  contextMetadata?: string;
  senderDisplayName?: string;
}

/**
 * Rating-aware reopen evaluation, mirroring the live-event path
 * (chat-sync.ts) and the old cache-miss catchup: capture close-rating
 * replies first (oldest first, so a rating is recorded even when a later
 * ordinary message reopens the chat), then reopen on the newest remaining
 * customer message. Returns null unless the chat reopens. `onRatingRecorded`
 * lets callers broadcast CHAT_CLOSE_RATING_UPDATED, as the reference paths do.
 */
export function evaluateCustomerMessagesReopen(
  deviceId: string,
  chatJid: string,
  messages: ReopenCandidateMessage[],
  options?: {onRatingRecorded?: (deviceId: string) => void; connectionId?: string},
): ChatLifecycleWsPayload | null {
  const ordered = [...messages].sort(
    (a, b) => a.timestampMs - b.timestampMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  let newestMs = 0;
  for (const msg of ordered) {
    if (!Number.isFinite(msg.timestampMs) || msg.timestampMs <= 0) continue;
    const rating = captureChatCloseRating(
      deviceId,
      chatJid,
      {
        id: msg.id,
        text: msg.text,
        mediaType: msg.mediaType,
        timestampMs: msg.timestampMs,
        contextMetadata: msg.contextMetadata,
      },
      msg.senderDisplayName,
    );
    if (rating === 'recorded') options?.onRatingRecorded?.(deviceId);
    if (rating) continue;
    if (msg.timestampMs > newestMs) newestMs = msg.timestampMs;
  }
  if (newestMs <= 0) return null;
  return handleIncomingCustomerMessageLifecycle(deviceId, chatJid, newestMs, undefined, options?.connectionId ?? '');
}

/**
 * Reopen evaluation from the already-cached messages: a closed chat reopens
 * when its newest cached non-from-me message is newer than the close, even
 * when that message arrived through a fetch (not a live event) and the
 * watermark already advanced. A close-rating reply (1–5) is captured as a
 * rating and never reopens. Returns null unless the chat is closed or no
 * non-rating customer message passes the closed_at floor guard inside
 * handleIncomingCustomerMessageLifecycle.
 */
export function evaluateCachedCustomerMessageReopen(
  deviceIdRaw: string,
  chatJidRaw: string,
  options?: {onRatingRecorded?: (deviceId: string) => void; connectionId?: string},
): ChatLifecycleWsPayload | null {
  const deviceId = deviceIdRaw.trim();
  const trimmedJid = chatJidRaw.trim();
  const chatJid = normalizeWhatsAppJid(trimmedJid) || trimmedJid;
  if (
    !deviceId ||
    !chatJid ||
    isStatusBroadcastJid(chatJid) ||
    isNewsletterJid(chatJid) ||
    isGroupJid(chatJid)
  ) {
    return null;
  }
  // Phase 5: the assignment row is read exact-then-'' (see
  // readAssignmentWithFallback); the cached messages are read from the
  // found row's scope plus the transitional '' scope, deduped by id —
  // '' messages are unscoped and may belong to this chat on any
  // connection carrying it.
  const existing = readAssignmentWithFallback(deviceId, chatJid, options?.connectionId ?? '');
  if (!existing || existing.status !== 'closed') return null;
  // GOWA may round timestamps to seconds; use the same second floor the
  // lifecycle guard applies so no candidate is lost to rounding.
  const closedAtFloorMs = Math.floor(parseTimestampMs(existing.closed_at || '') / 1000) * 1000;
  const writeConnectionId = existing.connection_id ?? '';
  const seen = new Set<string>();
  const rows = [
    ...listCachedCustomerMessagesSince(deviceId, chatJid, closedAtFloorMs, 50, writeConnectionId),
    ...(writeConnectionId
      ? listCachedCustomerMessagesSince(deviceId, chatJid, closedAtFloorMs, 50, '')
      : []),
  ].filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  return evaluateCustomerMessagesReopen(
    deviceId,
    chatJid,
    rows.map((row) => ({
      id: row.id,
      text: row.content,
      mediaType: row.media_type,
      timestampMs: row.timestamp_ms,
      contextMetadata: row.context_metadata || undefined,
      senderDisplayName: row.sender_display_name || undefined,
    })),
    {...options, connectionId: writeConnectionId},
  );
}
