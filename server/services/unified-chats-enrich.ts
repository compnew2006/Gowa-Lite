import {
  clearChatCatchup,
  getChatDeviceStatesMap,
  getChatsMessagePresenceMap,
  getLastMessagePreviews,
  getUnreadCountsForUser,
  getUserChatListMemberships,
  getUserChatPreferencesMap,
  parseTimestampMs,
  setChatMessagePresence,
  syncChatWatermarks,
  upsertCachedMessages,
  type PublicUser,
} from '../db.ts';
import {listClosedChatsWithNewerCachedCustomerMessage} from '../db/lifecycle-repo.ts';
import {gowaFetch, type GowaDevice, type GowaMessageInfo, type GowaPagination} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import {hasDeviceAccess} from '../rbac.ts';
import {
  buildCloseRatingUpdatedEvent,
  captureChatCloseRating,
  hasPendingChatCloseRating,
} from './chat-close-rating.ts';
import {
  evaluateCachedCustomerMessageReopen,
  getChatLifecycleMap,
  handleIncomingCustomerMessageLifecycle,
  listAssignmentsForDevices,
  syncAssignmentMetadataFromChats,
  type ChatAssignmentInfo,
} from './chat-lifecycle.ts';
import type {RemoteUnifiedChat} from './unified-chats-fetch.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export async function runInitialUnreadCatchup(params: {
  pagedChats: RemoteUnifiedChat[];
  devices: GowaDevice[];
  user: PublicUser;
  wsBridge: GowaWsBridge;
}): Promise<void> {
  const {pagedChats, devices, user, wsBridge} = params;
  const pendingCatchups = syncChatWatermarks(
    pagedChats.map((c) => ({
      device_id: c.device_id,
      chat_jid: c.jid,
      last_message_time: c.last_message_time,
    })),
  );
  // Reopen must not depend on a cache-miss: a closed chat whose newest
  // cached customer message is newer than the close reopens even when its
  // watermark already advanced (needs_catchup = 0). The helper short-circuits
  // on one indexed assignment read for non-closed chats.
  const onRatingRecorded = (deviceId: string): void => {
    wsBridge.broadcast(buildCloseRatingUpdatedEvent(deviceId));
  };
  for (const chat of pagedChats) {
    const reopened = evaluateCachedCustomerMessageReopen(chat.device_id, chat.jid, {
      onRatingRecorded,
    });
    if (reopened) wsBridge.broadcast(reopened);
  }
  // Tab-independent reopen (gap 1): closed chats never reach `pagedChats`
  // for agents — paginateUnifiedChats excludes them from every non-closed
  // tab — so scan closed assignments directly. One bounded query, no
  // upstream fetch; each candidate still goes through the rating-aware
  // helper. This runs only where this catchup runs (offset 0, non-closed
  // tab); the closed tab deliberately does not trigger it (see plan).
  for (const candidate of listClosedChatsWithNewerCachedCustomerMessage(
    devices.map((d) => d.id),
  )) {
    const reopened = evaluateCachedCustomerMessageReopen(
      candidate.device_id,
      candidate.chat_jid,
      {onRatingRecorded},
    );
    if (reopened) wsBridge.broadcast(reopened);
  }
  if (pendingCatchups.length === 0) return;

  const onlineDeviceSet = new Set(
    devices.filter((d) => d.state === 'logged_in' || d.state === 'connected').map((d) => d.id),
  );
  const targetCatchups = pendingCatchups
    .filter((item) => onlineDeviceSet.has(item.device_id) && hasDeviceAccess(user, item.device_id))
    .slice(0, 10);

  await Promise.all(
    targetCatchups.map(async (changed) => {
      try {
        const latest = await gowaFetch<{data: GowaMessageInfo[]}>(
          `/chat/${encodeURIComponent(changed.chat_jid)}/messages`,
          {
            deviceId: changed.device_id,
            connectionId: resolveRoutingConnectionId(changed.device_id),
            query: {limit: 15, offset: 0},
            timeoutMs: 3_500,
          },
        );
        if (latest?.data?.length) {
          const {device_id: deviceId, chat_jid: chatJid} = changed;
          const ratings: GowaMessageInfo[] = [];
          const ordinary: GowaMessageInfo[] = [];
          let waitingForRating = hasPendingChatCloseRating(chatJid, deviceId);
          let latestCustomerMs = 0;
          const ordered = latest.data.map((msg) => ({msg, ms: parseTimestampMs(msg.timestamp)}))
            .sort((a, b) => a.ms - b.ms);
          for (const {msg, ms} of ordered) {
            if (msg.is_from_me) {
              ordinary.push(msg);
              continue;
            }
            const rating = captureChatCloseRating(deviceId, chatJid, {
              id: msg.id, text: msg.content ?? '', mediaType: msg.media_type,
              timestampMs: ms, contextMetadata: msg.context_metadata,
            }, msg.sender_display_name);
            if (rating) {
              ratings.push(msg);
              if (rating === 'recorded') {
                waitingForRating = false;
                wsBridge.broadcast(buildCloseRatingUpdatedEvent(deviceId));
              }
              continue;
            }
            ordinary.push(msg);
            if (ms > changed.prev_last_message_ms && ms > latestCustomerMs) {
              latestCustomerMs = ms;
              if (waitingForRating) {
                const reopened = handleIncomingCustomerMessageLifecycle(deviceId, chatJid, ms);
                if (reopened) {
                  waitingForRating = false;
                  wsBridge.broadcast(reopened);
                }
              }
            }
          }
          upsertCachedMessages(deviceId, chatJid, ordinary, {
            markUnreadCandidate: true,
            minUnreadTimestampMs: changed.prev_last_message_ms,
          });
          if (ratings.length > 0) upsertCachedMessages(deviceId, chatJid, ratings);
          if (latestCustomerMs > 0) {
            const reopenEvent = handleIncomingCustomerMessageLifecycle(deviceId, chatJid, latestCustomerMs);
            if (reopenEvent) wsBridge.broadcast(reopenEvent);
          }
        } else {
          setChatMessagePresence(
            changed.device_id,
            changed.chat_jid,
            false,
            changed.new_last_message_ms
              ? new Date(changed.new_last_message_ms).toISOString()
              : undefined,
          );
        }
        clearChatCatchup(changed.device_id, changed.chat_jid);
      } catch {
        // Keep needs_catchup = 1 so the next poll automatically retries
      }
    }),
  );
}

export async function resolveMissingChatMessagePresence(params: {
  pagedChats: RemoteUnifiedChat[];
  devices: GowaDevice[];
  user: PublicUser;
}): Promise<void> {
  const {pagedChats, devices, user} = params;
  if (pagedChats.length === 0) return;

  const onlineDeviceSet = new Set(
    devices.filter((d) => d.state === 'logged_in' || d.state === 'connected').map((d) => d.id),
  );
  const chatKeys = pagedChats.map((c) => ({device_id: c.device_id, chat_jid: c.jid}));
  const presenceMap = getChatsMessagePresenceMap(chatKeys);

  const unknownChats = pagedChats.filter((chat) => {
    const key = `${chat.device_id}::${chat.jid}`;
    const known = presenceMap.get(key);
    if (typeof known === 'boolean') return false;
    if (parseTimestampMs(chat.last_message_time) <= 0) return false;
    return onlineDeviceSet.has(chat.device_id) && hasDeviceAccess(user, chat.device_id);
  });
  if (unknownChats.length === 0) return;

  const CONCURRENCY = 16;
  let cursor = 0;
  const workerCount = Math.min(CONCURRENCY, unknownChats.length);

  await Promise.all(
    Array.from({length: workerCount}, async () => {
      while (cursor < unknownChats.length) {
        const chat = unknownChats[cursor++];
        if (!chat) break;
        try {
          const probe = await gowaFetch<{data?: GowaMessageInfo[]; pagination?: GowaPagination}>(
            `/chat/${encodeURIComponent(chat.jid)}/messages`,
            {
              deviceId: chat.device_id,
              connectionId: resolveRoutingConnectionId(chat.device_id),
              query: {limit: 1, offset: 0},
              timeoutMs: 2_500,
            },
          );
          const hasMessages =
            (probe?.data?.length ?? 0) > 0 || (probe?.pagination?.total ?? 0) > 0;
          setChatMessagePresence(chat.device_id, chat.jid, hasMessages, chat.last_message_time);
        } catch {
          // Leave unknown so next poll can retry without breaking chat listing
        }
      }
    }),
  );
}

export function enrichUnifiedChatsWithUnreadAndLifecycle(params: {
  user: PublicUser;
  pagedChats: RemoteUnifiedChat[];
  assignmentsMap: Map<string, ChatAssignmentInfo>;
}) {
  const {user, pagedChats, assignmentsMap} = params;
  const chatKeys = pagedChats.map((c) => ({device_id: c.device_id, chat_jid: c.jid}));
  const uniqueDeviceIds = Array.from(new Set(pagedChats.map((c) => c.device_id).filter(Boolean)));
  const unreadByChat = getUnreadCountsForUser(user, chatKeys);
  const presenceByChat = getChatsMessagePresenceMap(chatKeys);
  const previewsByChat = getLastMessagePreviews(chatKeys);
  const deviceStatesMap = getChatDeviceStatesMap(uniqueDeviceIds);
  const userPrefsMap = getUserChatPreferencesMap(user.id, uniqueDeviceIds);
  const listMembershipsMap = getUserChatListMemberships(user.id, uniqueDeviceIds);

  const missingLifecycleKeys = chatKeys.filter(
    (k) => !assignmentsMap.has(`${k.device_id}::${k.chat_jid}`),
  );
  const lifecycleByChat: Map<string, ChatAssignmentInfo> =
    missingLifecycleKeys.length > 0 ? getChatLifecycleMap(missingLifecycleKeys) : new Map();

  let totalUnread = 0;
  const enrichedChats = pagedChats.map((chat) => {
    const key = `${chat.device_id}::${chat.jid}`;
    const unreadCount = unreadByChat.get(key) ?? 0;
    const knownPresence = presenceByChat.get(key);
    const hasMessages =
      parseTimestampMs(chat.last_message_time) <= 0
        ? false
        : typeof knownPresence === 'boolean'
          ? knownPresence
          : undefined;
    const assignment = lifecycleByChat.get(key) ?? assignmentsMap.get(key);
    const preview = previewsByChat.get(key);
    const devState = deviceStatesMap.get(key);
    const userPref = userPrefsMap.get(key);
    const listIds = listMembershipsMap.get(key) ?? [];
    const effectiveArchived =
      devState?.archived_override !== null && devState?.archived_override !== undefined
        ? devState.archived_override
        : Boolean(chat.archived);
    totalUnread += unreadCount;
    return {
      ...chat,
      ...(hasMessages !== undefined ? {has_messages: hasMessages} : {}),
      ...(preview
        ? {last_message_text: preview.text, last_message_type: preview.media_type}
        : {}),
      archived: effectiveArchived,
      is_pinned: Boolean(devState?.is_pinned ?? chat.is_pinned),
      pinned_at_ms: devState?.pinned_at_ms ?? chat.pinned_at_ms ?? 0,
      is_blocked: Boolean(devState?.is_blocked ?? chat.is_blocked),
      is_favourite: Boolean(userPref?.is_favourite),
      muted_until_ms: userPref?.muted_until_ms ?? 0,
      list_ids: listIds,
      unread_count: unreadCount,
      lifecycle: {
        status: assignment?.status ?? 'pending',
        assigned_user_id: assignment?.assigned_user_id ?? null,
        assigned_user_name: assignment?.assigned_user_name ?? null,
        closed_by_id: assignment?.closed_by_id ?? null,
        closed_by_name: assignment?.closed_by_name ?? null,
        closed_at: assignment?.closed_at ?? null,
        close_reason: assignment?.close_reason ?? '',
      },
    };
  });

  return {enrichedChats, totalUnread};
}

export function refreshAssignmentsAfterRemoteFetch(
  allChats: RemoteUnifiedChat[],
  assignmentsMap: Map<string, ChatAssignmentInfo>,
  targetDeviceIds: string[],
): Map<string, ChatAssignmentInfo> {
  if (allChats.length === 0) return assignmentsMap;
  const changed = syncAssignmentMetadataFromChats(
    allChats.map((c) => ({
      device_id: c.device_id,
      chat_jid: c.jid,
      name: c.name,
      last_message_time: c.last_message_time,
    })),
    assignmentsMap,
  );
  return changed ? listAssignmentsForDevices(targetDeviceIds) : assignmentsMap;
}
