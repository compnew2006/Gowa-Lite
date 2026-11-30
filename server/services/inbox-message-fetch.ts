import {
  markChatReadForUser,
  parseTimestampMs,
  setChatMessagePresence,
  syncAndMergeChatMessages,
  type PublicUser,
} from '../db.ts';
import {
  gowaFetch,
  type GowaChatInfo,
  type GowaMessageInfo,
  type GowaPagination,
} from '../gowa-client.ts';
import {
  buildLiveDeviceIndex,
  resolveRoutingConnectionId,
  resolveSendConnectionId,
  type LiveDeviceIndex,
} from './gateway-binding.ts';
import {
  assertInboxChatContentAccess,
  assertInboxChatReadAccess,
  assertInboxDeviceAccess,
} from '../middleware/inbox-guard.ts';
import {evaluateCustomerMessagesReopen, getChatContentAccessState} from './chat-lifecycle.ts';
import {buildCloseRatingUpdatedEvent} from './chat-close-rating.ts';
import {resolveIsFromMe} from '../../shared/whatsapp-identity.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

/**
 * Inbox message reads (phase 3.4): the `GET .../messages` and
 * `POST .../history` handler bodies, moved out of the route file behind
 * the same responses. Guard checks run here, in the same order the route
 * applied them (chat-read permission, then content access).
 */

export async function fetchChatMessages(params: {
  user: PublicUser;
  deviceId: string;
  chatJid: string;
  limit: number;
  offset: number;
  search: string;
  mediaOnly: boolean;
  wsBridge: GowaWsBridge;
  // Stage 6 convergence (item 7): the caller's connection when known
  // (?connection_id= on the route). Resolved strictly below — a
  // dual-known device without one is 400, never a lenient default.
  connectionId?: string;
}): Promise<Record<string, unknown>> {
  const {user, deviceId, chatJid, limit, offset, search, mediaOnly, wsBridge} = params;
  // Phase 3: every gateway call for this chat goes to the device's
  // connection (resolved once — the probe below and the main fetch
  // share it, as does the own-JID lookup).
  const connectionId = resolveRoutingConnectionId(deviceId, params.connectionId);
  assertInboxChatReadAccess(user, deviceId, chatJid, undefined, connectionId);
  const access = getChatContentAccessState(user, deviceId, chatJid, connectionId);
  if (!access.allowed) {
    let safeChatInfo: GowaChatInfo = {
      jid: chatJid,
      name: access.assignment.cached_title || '',
      last_message_time: '',
      ephemeral_expiration: 0,
      created_at: '',
      updated_at: '',
      archived: false,
    };
    try {
      const probe = await gowaFetch<{
        data: GowaMessageInfo[];
        pagination: GowaPagination;
        chat_info: GowaChatInfo;
      }>(`/chat/${encodeURIComponent(chatJid)}/messages`, {
        deviceId,
        connectionId,
        query: {limit: 1, offset: 0},
      });
      if (probe?.chat_info) {
        safeChatInfo = {
          ...safeChatInfo,
          jid: probe.chat_info.jid || chatJid,
          name: probe.chat_info.name || safeChatInfo.name,
        };
      }
    } catch {
      // Keep safe identity fallback when upstream probe fails
    }
    return {
      data: [],
      pagination: {limit, offset, total: 0, raw_count: 0},
      chat_info: safeChatInfo,
      content_redacted: true,
      redaction_reason: access.reason,
    };
  }

  const data = await gowaFetch<{
    data: GowaMessageInfo[];
    pagination: GowaPagination;
    chat_info: GowaChatInfo;
  }>(`/chat/${encodeURIComponent(chatJid)}/messages`, {
    deviceId,
    connectionId,
    query: {
      limit,
      offset,
      search: search || undefined,
      media_only: mediaOnly ? true : undefined,
    },
  });
  // GOWA omits the reactions field when the last reaction is removed.
  // `is_from_me` is derived on the server from sender_jid == device
  // JID (decision 19): the gateway omits (or misreports) the flag on
  // some paths, which made quoted own messages render as incoming.
  const deviceOwnJid = wsBridge.getDeviceOwnJid(deviceId, connectionId);
  const snapshot = (data?.data ?? []).map((message) => ({
    ...message,
    is_from_me: resolveIsFromMe(message.sender_jid, deviceOwnJid, message.is_from_me),
    reactions: message.reactions ?? [],
  }));
  const merged = syncAndMergeChatMessages(deviceId, chatJid, snapshot, {
    offset,
    limit,
    search: search || undefined,
    mediaOnly,
    // Phase 5: the clear route writes cleared_before_ms under the
    // resolved connection — the merge must read the SAME scope, or a
    // clear is silently ignored (chat-row-menu regression: 2 messages
    // after clear). The connection was resolved once at the top of
    // this function and is shared by the gateway fetch above.
    connectionId,
  });
  const liveTotal = data?.pagination?.total;
  if (offset === 0 && !search && !mediaOnly) {
    // A closed chat reopens the moment it is opened with a post-close
    // customer message in the fetched snapshot — the live event may
    // never have arrived. Close-rating replies are captured first and
    // never reopen (mirrors the live-event path); history/search/
    // media-only fetches skip this.
    const reopened = evaluateCustomerMessagesReopen(
      deviceId,
      chatJid,
      snapshot
        .filter((message) => !message.is_from_me)
        .map((message) => ({
          id: message.id,
          text: message.content,
          mediaType: message.media_type,
          timestampMs: parseTimestampMs(message.timestamp),
          contextMetadata: message.context_metadata,
          senderDisplayName: message.sender_display_name,
        })),
      {
        onRatingRecorded: (ratedDeviceId, ratedConnectionId) =>
          wsBridge.broadcast(buildCloseRatingUpdatedEvent(ratedDeviceId, ratedConnectionId ?? connectionId)),
        connectionId,
      },
    );
    if (reopened) wsBridge.broadcast(reopened);
    setChatMessagePresence(
      deviceId,
      chatJid,
      merged.messages.length > 0 || (liveTotal ?? 0) > 0,
      data?.chat_info?.last_message_time,
      connectionId,
    );
  }
  return {
    ...data,
    data: merged.messages,
    reaction_webhook_configured: Boolean(process.env.GOWA_WEBHOOK_SECRET?.trim()),
    pagination: {
      ...(data?.pagination ?? {limit, offset, total: merged.messages.length}),
      total: (liveTotal ?? merged.messages.length) + merged.injectedCount,
      live_total: liveTotal,
      raw_count: merged.rawCount,
      next_offset: offset + merged.rawCount,
    },
  };
}

export async function requestChatHistory(params: {
  user: PublicUser;
  deviceId: string;
  chatJid: string;
  count: number;
  // Stage 6 (F7): the caller's connection when known; the bridge supplies
  // the live device index so an unknown device 404s without touching a
  // gateway instead of guessing the default one.
  connectionId?: string;
  wsBridge?: GowaWsBridge;
}): Promise<unknown> {
  const {user, deviceId, chatJid, count} = params;
  // Stage 6 (F7): authorization precedes existence — the unaware check
  // first, so an unauthorized device is a 403, never a 404.
  assertInboxDeviceAccess(user, deviceId);
  let liveIndex: LiveDeviceIndex | undefined;
  const list = params.wsBridge
    ? (params.wsBridge as {listUpstreamConnections?: unknown}).listUpstreamConnections
    : undefined;
  if (typeof list === 'function') {
    try {
      liveIndex = buildLiveDeviceIndex(
        (list as () => Array<{connection_id: string; upstream_devices: string[]}>).call(params.wsBridge) ?? [],
      );
    } catch {
      liveIndex = undefined;
    }
  }
  const connectionId = resolveSendConnectionId(deviceId, params.connectionId, liveIndex);
  assertInboxChatReadAccess(user, deviceId, chatJid, undefined, connectionId);
  assertInboxChatContentAccess(user, deviceId, chatJid, connectionId);
  return gowaFetch(`/chat/${encodeURIComponent(chatJid)}/history`, {
    method: 'POST',
    deviceId,
    connectionId,
    body: {count},
  });
}
