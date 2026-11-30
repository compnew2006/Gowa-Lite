import type {Query, QueryClient, QueryFilters} from '@tanstack/react-query';
import type {MessageInfo} from '@/api/types';
import {
  applyMessageReaction,
  patchRevokedMessage,
  updateMessageReactions,
  upsertIncomingMessageInPages,
  type InfiniteMessagePagesShape,
} from '@/features/chat/message-reactions';
import {chatLifecycleQueryKeys, messageQueryKeys} from '@/features/chat/message-query-keys';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {
  extractWsEventTarget,
  extractWsIncomingMessage,
  extractWsReaction,
  extractWsRevokeTarget,
  type WsEvent,
} from '@/lib/events';
import {toWhatsAppJid} from '@/lib/phone';
import {invalidateChatQueries} from '@/lib/query-client';
import {
  TRANSITIONAL_CONNECTION_ID,
  parseScopedDeviceKey,
  scopedChatKey,
  scopedDeviceKey,
} from '../../shared/gateway-identity.ts';

const MESSAGE_EVENTS = new Set([
  'MESSAGE_RECEIVED', 'MESSAGE', 'MESSAGE_UPDATED', 'MESSAGE_EDITED', 'MESSAGE.EDITED',
  'MESSAGE_REVOKED', 'MESSAGE.REVOKED', 'MESSAGE_DELETED', 'MESSAGE.DELETED',
  'MESSAGE_REVOKE', 'MESSAGE.REVOKE', 'CHAT_UPDATED',
]);
const DEVICE_EVENTS = new Set(['LOGIN_SUCCESS', 'DEVICE_LOGGED_OUT', 'DEVICE_REMOVED', 'LIST_DEVICES']);

function isUnfilteredPatchableMessageQuery(query: Query): boolean {
  const [, , , , search, mediaOnly] = query.queryKey;
  if (typeof search === 'string' && search !== '') return false;
  if (mediaOnly === true) return false;
  const data = query.state.data as
    | InfiniteMessagePagesShape<{data: MessageInfo[]; content_redacted?: boolean}>
    | undefined;
  return Boolean(
    data &&
      Array.isArray(data.pages) &&
      data.pages.length > 0 &&
      data.pages[0] &&
      Array.isArray(data.pages[0].data) &&
      !data.pages[0].content_redacted,
  );
}

// Phase 1 (multi-gateway): the inbox key's device filter is a list of
// (connectionId, deviceId) pairs; a bare device id must never match a pair
// from another connection.
type InboxDevicePair = {connectionId: string; deviceId: string};

function invalidateInbox(client: QueryClient, devicePair: InboxDevicePair | undefined): void {
  void client.invalidateQueries({
    queryKey: UNIFIED_CHATS_QUERY_PREFIX,
    predicate: ({queryKey: [, devices]}) =>
      !devicePair || !Array.isArray(devices) || devices.length === 0 ||
      devices.some((d) =>
        d && typeof d === 'object' &&
        (d as InboxDevicePair).connectionId === devicePair.connectionId &&
        (d as InboxDevicePair).deviceId === devicePair.deviceId,
      ),
  });
}

function targetInboxPair(target: {connectionId?: string; deviceId?: string}): InboxDevicePair | undefined {
  return target.deviceId
    ? {connectionId: target.connectionId ?? TRANSITIONAL_CONNECTION_ID, deviceId: target.deviceId}
    : undefined;
}

function patchReaction(client: QueryClient, event: WsEvent): void {
  const change = extractWsReaction(event);
  if (!change) return;
  const filters: QueryFilters = {
    queryKey: messageQueryKeys.device(change.connectionId ?? TRANSITIONAL_CONNECTION_ID, change.deviceId),
    predicate: ({queryKey: [, , , jid], state}) =>
      typeof jid === 'string' && (toWhatsAppJid(jid) || jid) === change.chatJid &&
      Boolean((state.data as InfiniteMessagePagesShape | undefined)?.pages.some((page) =>
        page.data.some((message) => message.id === change.messageId),
      )),
  };
  void client.cancelQueries(filters, {revert: false});
  client.setQueriesData<InfiniteMessagePagesShape>(filters, (data) =>
    updateMessageReactions(data, change.messageId, (reactions) =>
      applyMessageReaction(reactions, change.reaction),
    ),
  );
}

export function syncLiveQueryCache(client: QueryClient, event: WsEvent): void {
  syncLiveQueryCacheInternal(client, event);
}

// Batched sync (P2): apply a whole WS_BATCH frame as one unit. Cache patches
// (reactions, incoming messages, revokes) still run per event in arrival
// order, but invalidations are collected and executed once at the end — the
// unified inbox is invalidated at most once per batch (per device scope)
// instead of once per event, so a burst triggers one inbox refetch.
export function syncLiveQueryBatch(client: QueryClient, events: WsEvent[]): void {
  const deferred = newDeferredInvalidations();
  for (const event of events) syncLiveQueryCacheInternal(client, event, deferred);
  flushDeferredInvalidations(client, deferred);
}

interface DeferredInvalidations {
  // scoped device keys ('' for the whole inbox), never bare device ids
  inboxDevices: Set<string>;
  roots: Set<string>;
  chatTargets: Map<string, {root: string; target: {connectionId?: string; deviceId?: string; chatJid?: string}}>;
  messageDevices: Map<string, {connectionId: string; deviceId: string; chatJid: string}>;
}

function newDeferredInvalidations(): DeferredInvalidations {
  return {inboxDevices: new Set(), roots: new Set(), chatTargets: new Map(), messageDevices: new Map()};
}

function flushDeferredInvalidations(client: QueryClient, deferred: DeferredInvalidations): void {
  for (const key of deferred.inboxDevices) {
    const parsed = key ? parseScopedDeviceKey(key) : null;
    invalidateInbox(client, parsed ? {connectionId: parsed.connectionId, deviceId: parsed.deviceId} : undefined);
  }
  for (const root of deferred.roots) void client.invalidateQueries({queryKey: [root]});
  for (const {root, target} of deferred.chatTargets.values()) {
    invalidateChatQueries(client, root, target);
  }
  for (const {connectionId, deviceId, chatJid} of deferred.messageDevices.values()) {
    void client.invalidateQueries({
      queryKey: messageQueryKeys.device(connectionId, deviceId),
      predicate: (query) => {
        const rawJid = query.queryKey[3];
        return (
          typeof rawJid === 'string' &&
          (toWhatsAppJid(rawJid) || rawJid) === chatJid &&
          !isUnfilteredPatchableMessageQuery(query)
        );
      },
    });
  }
}

function syncLiveQueryCacheInternal(
  client: QueryClient,
  event: WsEvent,
  deferred?: DeferredInvalidations,
): void {
  const code = event.code.toUpperCase();
  if (code === 'MESSAGE_REACTION') {
    patchReaction(client, event);
    return;
  }

  const target = extractWsEventTarget(event);
  const jid = target.chatJid?.toLowerCase();
  const invalidate = (...roots: string[]) => {
    if (deferred) {
      for (const root of roots) deferred.roots.add(root);
      return;
    }
    for (const root of roots) void client.invalidateQueries({queryKey: [root]});
  };
  const invalidateChat = (...roots: string[]) => {
    if (deferred) {
      for (const root of roots) {
        deferred.chatTargets.set(
          JSON.stringify([root, target.connectionId ?? null, target.deviceId ?? null, target.chatJid ?? null]),
          {root, target},
        );
      }
      return;
    }
    for (const root of roots) invalidateChatQueries(client, root, target);
  };
  const invalidateInboxDeferred = (devicePair: InboxDevicePair | undefined) => {
    if (deferred) {
      deferred.inboxDevices.add(
        devicePair ? scopedDeviceKey(devicePair.connectionId, devicePair.deviceId) : '',
      );
      return;
    }
    invalidateInbox(client, devicePair);
  };
  const invalidateNonPatchableMessages = (connectionId: string, deviceId: string, chatJid: string) => {
    if (deferred) {
      deferred.messageDevices.set(scopedChatKey(connectionId, deviceId, chatJid), {connectionId, deviceId, chatJid});
      return;
    }
    void client.invalidateQueries({
      queryKey: messageQueryKeys.device(connectionId, deviceId),
      predicate: (query) => {
        const rawJid = query.queryKey[3];
        return (
          typeof rawJid === 'string' &&
          (toWhatsAppJid(rawJid) || rawJid) === chatJid &&
          !isUnfilteredPatchableMessageQuery(query)
        );
      },
    });
  };

  if (DEVICE_EVENTS.has(code)) {
    invalidateInboxDeferred(targetInboxPair(target));
    invalidateChat(messageQueryKeys.all[0]);
    invalidate('devices', 'unified-accounts', 'unified-accounts-assign',
      'unified-groups', 'unified-groups-unread', 'misc-statuses');
    return;
  }

  if (jid === 'status@broadcast') {
    invalidate('misc-statuses');
    return;
  }

  const revoke = extractWsRevokeTarget(event);
  if (revoke) patchRevokedMessage(client, revoke);

  if (revoke || MESSAGE_EVENTS.has(code)) {
    if (!jid || jid.endsWith('@g.us')) invalidate('unified-groups', 'unified-groups-unread');
    if (!jid?.endsWith('@g.us')) invalidateInboxDeferred(targetInboxPair(target));

    const incoming = !revoke ? extractWsIncomingMessage(event) : null;
    if (incoming) {
      const normalizedChatJid = toWhatsAppJid(incoming.chatJid) || incoming.chatJid;
      const patchFilters: QueryFilters = {
        queryKey: messageQueryKeys.device(incoming.connectionId ?? TRANSITIONAL_CONNECTION_ID, incoming.deviceId),
        predicate: (query) => {
          const rawJid = query.queryKey[3];
          return (
            typeof rawJid === 'string' &&
            (toWhatsAppJid(rawJid) || rawJid) === normalizedChatJid &&
            isUnfilteredPatchableMessageQuery(query)
          );
        },
      };
      client.setQueriesData<InfiniteMessagePagesShape>(patchFilters, (data) =>
        upsertIncomingMessageInPages(data, incoming.message),
      );
      // A message sent from this device can be a fired schedule: the
      // gateway executed it, so the "scheduled" bubble must leave the
      // timeline and the sent message takes its place. Refetch this
      // chat's schedules; other people's messages never fire a schedule.
      if (incoming.message.is_from_me) {
        invalidateChat('unified-chat-schedules');
      }
      invalidateNonPatchableMessages(incoming.connectionId ?? TRANSITIONAL_CONNECTION_ID, incoming.deviceId, normalizedChatJid);
    } else {
      invalidateChat(messageQueryKeys.all[0]);
    }
    // P2-11: an edit or a revoke can record a lifecycle event on the
    // server (message_edited / message_revoked), so the timeline's system
    // line needs a refetch too. A revoke/edit frame with no recorded event
    // (e.g. a customer's own delete) just refetches the same list.
    if (code === 'MESSAGE_EDITED' || code === 'MESSAGE.EDITED' || revoke) {
      invalidateChat(chatLifecycleQueryKeys.all[0]);
    }
  } else if (code === 'CONVERSATION_NOTE_UPDATED') {
    invalidateChat('unified-chat-notes');
    // P2-11: a note add/edit/delete also records a lifecycle event, so the
    // timeline's system line appears without waiting for a refetch.
    invalidateChat(chatLifecycleQueryKeys.all[0]);
  } else if (code === 'SCHEDULE_UPDATED') {
    invalidateChat('unified-chat-schedules');
    // P2-11: a schedule create/pause/resume/cancel also records a
    // lifecycle event for the chat timeline.
    invalidateChat(chatLifecycleQueryKeys.all[0]);
    invalidate('schedules');
  } else if (code === 'CHAT_LIFECYCLE_UPDATED' || code === 'CHAT_DAILY_RESET') {
    invalidateInboxDeferred(targetInboxPair(target));
    invalidateChat(
      chatLifecycleQueryKeys.all[0],
      messageQueryKeys.all[0],
      'unified-chat-notes',
      'unified-chat-schedules',
    );
    invalidateChat('assignable-agents');
    if (code === 'CHAT_DAILY_RESET') invalidateChat('account-daily-reset');
  } else if (code === 'INBOX_POLICY_UPDATED') {
    invalidate('inbox-policy');
  } else if (code === 'CHAT_CLOSE_RATING_UPDATED') {
    invalidateChat('account-close-ratings');
    // P2-11: a submitted rating also records a lifecycle event, so its
    // system line appears in the chat timeline.
    invalidateChat(chatLifecycleQueryKeys.all[0]);
    invalidate('users-ratings', 'user-ratings-detail');
  } else if (code === 'CALL_AUTO_REJECTED' && target.deviceId) {
    invalidateChat('call-auto-reject');
  } else if (code === 'ROLE_UPDATED') {
    invalidate('roles', 'users');
  } else if (code === 'USERS_UPDATED') {
    invalidate('users', 'roles', 'users-ratings');
  }
}
