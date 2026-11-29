import {parseTimestampMs, withImmediateTransaction} from '../db.ts';
import {listCachedCustomerMessagesSince} from '../db/messages-repo.ts';
import {
  insertChatLifecycleEventRow,
  readChatAssignmentRow,
  updateChatAssignmentActivityAndTitle,
  upsertChatAssignmentRow,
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

export function handleIncomingCustomerMessageLifecycle(
  deviceIdRaw: string,
  chatJidRaw: string,
  messageTimestampMs?: number,
  cachedTitle?: string,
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
    const existing = readChatAssignmentRow(deviceId, chatJid);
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
        updateChatAssignmentActivityAndTitle(deviceId, chatJid, activityMs, cachedTitle ?? '');
      }
      return null;
    }

    // GOWA may round timestamps to seconds. Ignore history older than this close.
    const closedAt = parseTimestampMs(existing.closed_at || '');
    if (messageTimestampMs && messageTimestampMs < Math.floor(closedAt / 1000) * 1000) return null;

    expireChatCloseRatings(deviceId, chatJid);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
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
  options?: {onRatingRecorded?: (deviceId: string) => void},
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
  return handleIncomingCustomerMessageLifecycle(deviceId, chatJid, newestMs);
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
  options?: {onRatingRecorded?: (deviceId: string) => void},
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
  const existing = readChatAssignmentRow(deviceId, chatJid);
  if (!existing || existing.status !== 'closed') return null;
  // GOWA may round timestamps to seconds; use the same second floor the
  // lifecycle guard applies so no candidate is lost to rounding.
  const closedAtFloorMs = Math.floor(parseTimestampMs(existing.closed_at || '') / 1000) * 1000;
  const rows = listCachedCustomerMessagesSince(deviceId, chatJid, closedAtFloorMs);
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
    options,
  );
}
