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
import {scopedChatKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {listClosedChatsWithNewerCachedCustomerMessage} from '../db/lifecycle-repo.ts';
import {gowaFetch, type GowaMessageInfo, type GowaPagination} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import {hasDeviceAccess} from '../rbac.ts';
import {
  buildCloseRatingUpdatedEvent,
  captureChatCloseRating,
  hasPendingChatCloseRating,
} from './chat-close-rating.ts';
import {
  evaluateCachedCustomerMessageReopens,
  getChatLifecycleMap,
  handleIncomingCustomerMessageLifecycle,
  listAssignmentsForDevices,
  syncAssignmentMetadataFromChats,
  type ChatAssignmentInfo,
} from './chat-lifecycle.ts';
import type {RemoteUnifiedChat, ScopedDevice} from './unified-chats-fetch.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';
import type {ScopedDeviceRef} from '../db/scoped-read.ts';

export async function runInitialUnreadCatchup(params: {
  pagedChats: RemoteUnifiedChat[];
  devices: ScopedDevice[];
  user: PublicUser;
  wsBridge: GowaWsBridge;
}): Promise<void> {
  const {pagedChats, devices, user, wsBridge} = params;
  // Phase 5: watermarks are per-connection — group the page by connection
  // so no chat's watermark is read or written under another connection's
  // id (the single-connectionId option cannot express a mixed page).
  const seenPending = new Set<string>();
  const pendingCatchups: Array<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    prev_last_message_ms: number;
    new_last_message_ms: number;
  }> = [];
  const chatsByConnection = new Map<string, RemoteUnifiedChat[]>();
  for (const chat of pagedChats) {
    const list = chatsByConnection.get(chat.connection_id);
    if (list) list.push(chat);
    else chatsByConnection.set(chat.connection_id, [chat]);
  }
  for (const [connectionId, chats] of chatsByConnection) {
    for (const pending of syncChatWatermarks(
      chats.map((c) => ({
        device_id: c.device_id,
        chat_jid: c.jid,
        last_message_time: c.last_message_time,
      })),
      {connectionId},
    )) {
      const key = scopedChatKey(pending.connection_id, pending.device_id, pending.chat_jid);
      if (seenPending.has(key)) continue;
      seenPending.add(key);
      pendingCatchups.push(pending);
    }
  }
  // Reopen must not depend on a cache-miss: a closed chat whose newest
  // cached customer message is newer than the close reopens even when its
  // watermark already advanced (needs_catchup = 0). The batched helper
  // short-circuits non-closed chats on one assignment fetch for the
  // whole page.
  const onRatingRecorded = (deviceId: string, connectionId = ''): void => {
    wsBridge.broadcast(buildCloseRatingUpdatedEvent(deviceId, connectionId));
  };
  // Task 3.6 (D10): the reopen check is batched — one assignment fetch
  // + one scoped messages fetch for the whole page, instead of a
  // per-chat assignment read (plus a message read per scope) per chat.
  for (const reopened of evaluateCachedCustomerMessageReopens(
    pagedChats.map((chat) => ({
      device_id: chat.device_id,
      chat_jid: chat.jid,
      connectionId: chat.connection_id,
    })),
    {onRatingRecorded},
  )) {
    if (reopened) wsBridge.broadcast(reopened);
  }
  // Tab-independent reopen (gap 1): closed chats never reach `pagedChats`
  // for agents — paginateUnifiedChats excludes them from every non-closed
  // tab — so scan closed assignments directly. One bounded query, no
  // upstream fetch; each candidate still goes through the rating-aware
  // helper. This runs only where this catchup runs (offset 0, non-closed
  // tab); the closed tab deliberately does not trigger it (see plan).
  const closedCandidates = listClosedChatsWithNewerCachedCustomerMessage(
    devices.map((d) => ({connectionId: d.connectionId, deviceId: d.device.id})),
  );
  for (const reopened of evaluateCachedCustomerMessageReopens(
    closedCandidates.map((candidate) => ({
      device_id: candidate.device_id,
      chat_jid: candidate.chat_jid,
      connectionId: candidate.connection_id,
    })),
    {onRatingRecorded},
  )) {
    if (reopened) wsBridge.broadcast(reopened);
  }
  if (pendingCatchups.length === 0) return;

  const onlineDeviceSet = new Set(
    devices
      .filter((d) => d.device.state === 'logged_in' || d.device.state === 'connected')
      .map((d) => scopedDeviceKey(d.connectionId, d.device.id)),
  );
  const targetCatchups = pendingCatchups
    .filter(
      (item) =>
        onlineDeviceSet.has(scopedDeviceKey(item.connection_id, item.device_id)) &&
        hasDeviceAccess(user, item.device_id, item.connection_id),
    )
    .slice(0, 10);

  await Promise.all(
    targetCatchups.map(async (changed) => {
      try {
        const latest = await gowaFetch<{data: GowaMessageInfo[]}>(
          `/chat/${encodeURIComponent(changed.chat_jid)}/messages`,
          {
            deviceId: changed.device_id,
            connectionId: resolveRoutingConnectionId(changed.device_id, changed.connection_id),
            query: {limit: 15, offset: 0},
            timeoutMs: 3_500,
          },
        );
        if (latest?.data?.length) {
          const {device_id: deviceId, chat_jid: chatJid} = changed;
          const ratings: GowaMessageInfo[] = [];
          const ordinary: GowaMessageInfo[] = [];
          let waitingForRating = hasPendingChatCloseRating(chatJid, deviceId, changed.connection_id);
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
            }, msg.sender_display_name, changed.connection_id);
            if (rating) {
              ratings.push(msg);
              if (rating === 'recorded') {
                waitingForRating = false;
                wsBridge.broadcast(buildCloseRatingUpdatedEvent(deviceId, changed.connection_id));
              }
              continue;
            }
            ordinary.push(msg);
            if (ms > changed.prev_last_message_ms && ms > latestCustomerMs) {
              latestCustomerMs = ms;
              if (waitingForRating) {
                const reopened = handleIncomingCustomerMessageLifecycle(deviceId, chatJid, ms, undefined, changed.connection_id);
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
            connectionId: changed.connection_id,
          });
          if (ratings.length > 0) upsertCachedMessages(deviceId, chatJid, ratings, {connectionId: changed.connection_id});
          if (latestCustomerMs > 0) {
            const reopenEvent = handleIncomingCustomerMessageLifecycle(deviceId, chatJid, latestCustomerMs, undefined, changed.connection_id);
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
            changed.connection_id,
          );
        }
        clearChatCatchup(changed.device_id, changed.chat_jid, changed.connection_id);
      } catch {
        // Keep needs_catchup = 1 so the next poll automatically retries
      }
    }),
  );
}

export async function resolveMissingChatMessagePresence(params: {
  pagedChats: RemoteUnifiedChat[];
  devices: ScopedDevice[];
  user: PublicUser;
}): Promise<void> {
  const {pagedChats, devices, user} = params;
  if (pagedChats.length === 0) return;

  const onlineDeviceSet = new Set(
    devices
      .filter((d) => d.device.state === 'logged_in' || d.device.state === 'connected')
      .map((d) => scopedDeviceKey(d.connectionId, d.device.id)),
  );
  const chatKeys = pagedChats.map((c) => ({
    connection_id: c.connection_id,
    device_id: c.device_id,
    chat_jid: c.jid,
  }));
  const presenceMap = getChatsMessagePresenceMap(chatKeys);

  const unknownChats = pagedChats.filter((chat) => {
    const key = scopedChatKey(chat.connection_id, chat.device_id, chat.jid);
    const known = presenceMap.get(key);
    if (typeof known === 'boolean') return false;
    if (parseTimestampMs(chat.last_message_time) <= 0) return false;
    return (
      onlineDeviceSet.has(scopedDeviceKey(chat.connection_id, chat.device_id)) &&
      hasDeviceAccess(user, chat.device_id, chat.connection_id)
    );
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
              connectionId: resolveRoutingConnectionId(chat.device_id, chat.connection_id),
              query: {limit: 1, offset: 0},
              timeoutMs: 2_500,
            },
          );
          const hasMessages =
            (probe?.data?.length ?? 0) > 0 || (probe?.pagination?.total ?? 0) > 0;
          setChatMessagePresence(chat.device_id, chat.jid, hasMessages, chat.last_message_time, chat.connection_id);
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
  const chatKeys = pagedChats.map((c) => ({
    connection_id: c.connection_id,
    device_id: c.device_id,
    chat_jid: c.jid,
  }));
  const uniqueDevicePairs: ScopedDeviceRef[] = Array.from(
    new Map(
      pagedChats
        .filter((c) => c.device_id)
        .map((c) => [
          scopedDeviceKey(c.connection_id, c.device_id),
          {connectionId: c.connection_id, deviceId: c.device_id},
        ]),
    ).values(),
  );
  const unreadByChat = getUnreadCountsForUser(user, chatKeys);
  const presenceByChat = getChatsMessagePresenceMap(chatKeys);
  const previewsByChat = getLastMessagePreviews(chatKeys);
  const deviceStatesMap = getChatDeviceStatesMap(uniqueDevicePairs);
  const userPrefsMap = getUserChatPreferencesMap(user.id, uniqueDevicePairs);
  const listMembershipsMap = getUserChatListMemberships(user.id, uniqueDevicePairs);

  const missingLifecycleKeys = chatKeys.filter(
    (k) => !assignmentsMap.has(scopedChatKey(k.connection_id ?? '', k.device_id, k.chat_jid)),
  );
  const lifecycleByChat: Map<string, ChatAssignmentInfo> =
    missingLifecycleKeys.length > 0 ? getChatLifecycleMap(missingLifecycleKeys) : new Map();

  let totalUnread = 0;
  const enrichedChats = pagedChats.map((chat) => {
    const key = scopedChatKey(chat.connection_id, chat.device_id, chat.jid);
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
  targetDeviceIds: string[] | ScopedDeviceRef[],
): Map<string, ChatAssignmentInfo> {
  if (allChats.length === 0) return assignmentsMap;
  const changed = syncAssignmentMetadataFromChats(
    allChats.map((c) => ({
      connection_id: c.connection_id,
      device_id: c.device_id,
      chat_jid: c.jid,
      name: c.name,
      last_message_time: c.last_message_time,
    })),
    assignmentsMap,
  );
  return changed ? listAssignmentsForDevices(targetDeviceIds) : assignmentsMap;
}
