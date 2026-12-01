import {getDeletedChat, parseTimestampMs, storeMessageReaction, type CachedReactionLike} from '../db.ts';
import {asRecord, firstNonEmptyString} from '../../shared/gowa-payload.ts';
import {normalizeWhatsAppJid} from './chat-sync.ts';

export function isGowaReactionEvent(code: string): boolean {
  return code.toUpperCase().replace('.', '_') === 'MESSAGE_REACTION';
}

// Kept (same signature) for gowa-webhook.ts / ws-bridge.ts: shared asRecord
// returns null where this historically returned undefined.
export function asReactionRecord(value: unknown): Record<string, unknown> | undefined {
  return asRecord(value) ?? undefined;
}

export function readGowaReaction(result: unknown) {
  const envelope = asReactionRecord(result);
  const payload = asReactionRecord(envelope?.payload) ?? envelope;
  if (!payload) return null;
  const chatJid = normalizeWhatsAppJid(firstNonEmptyString(payload.chat_id, payload.chat_jid));
  const messageId = firstNonEmptyString(payload.reacted_message_id, payload.target_message_id, payload.message_id);
  const emoji = payload.reaction ?? payload.emoji;
  const isFromMe = payload.is_from_me === true || payload.from_me === true;
  const senderJid = normalizeWhatsAppJid(firstNonEmptyString(payload.from, payload.sender_jid));
  const timestamp = firstNonEmptyString(payload.timestamp);
  if (!chatJid || !messageId || typeof emoji !== 'string' || emoji.length > 32 ||
      (!senderJid && !isFromMe) || !parseTimestampMs(timestamp)) return null;
  return {
    chatJid,
    messageId,
    reaction: {
      emoji,
      sender_jid: senderJid,
      sender_display_name: firstNonEmptyString(payload.sender_display_name, payload.from_name) || undefined,
      is_from_me: isFromMe,
      timestamp,
    },
  };
}

export function recordMessageReaction(
  deviceId: string,
  chatJid: string,
  messageId: string,
  reaction: CachedReactionLike,
  // Stage 6 (F1): the connection the reaction arrived on (WS sub-relay
  // or the verifying webhook route). '' is the pre-migration scope only.
  connectionId = '',
) {
  chatJid = normalizeWhatsAppJid(chatJid) || chatJid;
  // Review fix (phase 3): a late reaction for a deleted chat is dropped
  // before anything is written to message_reaction_changes, or it
  // would resurrect the chat. Same rule as the inbound guard: the
  // reaction timestamp must be after the deletion time.
  const tombstone = getDeletedChat(connectionId, deviceId, chatJid);
  if (tombstone && parseTimestampMs(reaction.timestamp) <= tombstone.deleted_at_ms) return null;
  if (!storeMessageReaction(deviceId, chatJid, messageId, reaction, connectionId)) return null;
  return {
    code: 'MESSAGE_REACTION',
    message: 'reaction',
    device_id: deviceId,
    ...(connectionId ? {connection_id: connectionId} : {}),
    result: {chat_jid: chatJid, message_id: messageId, ...reaction},
  };
}
