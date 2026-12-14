import {useCallback, useEffect, useMemo, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {bulkUnifiedChatsLifecycle} from '@/api/client';
import type {UnifiedChat, UnifiedChatTab} from '@/api/types';

import {chatLifecycleQueryKeys} from '@/features/chat/message-query-keys';
import {chatDisplayName} from '@/features/chat/display-name';
import {markPrivateChatReadInInboxCache} from '@/features/chat/inbox-queries';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {messageHistoryOptions} from '@/features/chat/message-history-query';
import {chatUniqueKey, resolveSelectedUnifiedChat} from '@/features/chat/selected-chat';
import {resolveArchivedListMode} from '@/features/chat/chat-ui-helpers';
import {usePaginatedChats} from '@/features/chat/use-paginated-chats';
import {localizedErrorMessage} from '@/lib/error-codes';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {useAuthStore} from '@/stores/auth';

function isChatRedactedForUser(
  chat: UnifiedChat,
  userId: number | undefined,
  canViewAll: boolean,
): boolean {
  if (canViewAll) return false;
  if (chat.jid.endsWith('@newsletter') || chat.jid === 'status@broadcast') return false;
  const st = chat.lifecycle?.status ?? 'pending';
  if (st === 'pending' || st === 'closed') return true;
  return st === 'open' && chat.lifecycle?.assigned_user_id !== userId;
}

export type BulkLifecycleAction = 'close' | 'release' | 'reopen' | 'assign';

/**
 * Builds the POST /api/unified/chats/bulk-lifecycle payload for the selected
 * chats. P1-5: a bulk claim (`assign` without an explicit target) always
 * targets the current user. P2-8: passing `assignedUserId` assigns the
 * selection to that agent instead. Fail closed: without a signed-in user id
 * and no explicit target there is no safe assignee (the server would read a
 * missing id as "release to pending"), so throw instead of sending the
 * request.
 */
export function buildBulkLifecycleRequest(
  action: BulkLifecycleAction,
  selectedChats: UnifiedChat[],
  currentUserId?: number,
  // P2-8: an explicit assignee for bulk assign to another agent. Defaults
  // to the current user (bulk claim, P1-5). Fail closed: with no target and
  // no signed-in user there is no safe assignee (the server would read a
  // missing id as "release to pending"), so throw instead of sending.
  assignedUserId?: number,
  note?: string,
): {
  action: BulkLifecycleAction;
  assigned_user_id?: number;
  note?: string;
  items: Array<{device_id: string; chat_jid: string; cached_title?: string}>;
} {
  if (action === 'assign' && assignedUserId === undefined && currentUserId === undefined) {
    throw new Error('Bulk claim requires a signed-in user');
  }
  return {
    action,
    ...(action === 'assign'
      ? {assigned_user_id: assignedUserId ?? currentUserId}
      : {}),
    ...(note?.trim() ? {note: note.trim()} : {}),
    items: selectedChats.map((c) => ({
      device_id: c.device_id,
      chat_jid: c.jid,
      cached_title: chatDisplayName(c),
    })),
  };
}

export function useInboxController(deviceIds: string[], canViewAll: boolean) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const userId = useAuthStore((s) => s.user?.id);
  const allowedDeviceIds = useAuthStore((s) => s.user?.allowed_device_ids);
  const [search, setSearch] = useState('');
  const [hasMedia, setHasMedia] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [favouritesOnly, setFavouritesOnly] = useState(false);
  // P2-7: archived-folder + list selection live here (not inside
  // ChatList) because they decide the server archived scope of the
  // paginated query above the list.
  const [archivedOnly, setArchivedOnly] = useState(false);
  const [selectedListId, setSelectedListId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<UnifiedChatTab>(() =>
    canViewAll ? 'all' : 'pending',
  );
  const [assignedToFilter, setAssignedToFilter] = useState<'all' | 'me'>('all');
  const [isBulkPending, setIsBulkPending] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [chatOpenNonce, setChatOpenNonce] = useState(0);
  const [retainedChat, setRetainedChat] = useState<UnifiedChat | null>(null);
  const [adHocChat, setAdHocChat] = useState<{
    deviceId: string;
    jid: string;
    connectionId?: string;
  } | null>(null);

  useEffect(() => {
    if (!canViewAll && activeTab === 'all') {
      setActiveTab('pending');
    }
  }, [activeTab, canViewAll]);

  const effectiveAssignedTo =
    activeTab === 'me'
      ? 'me'
      : activeTab === 'open' && canViewAll
        ? assignedToFilter
        : undefined;

  const paginated = usePaginatedChats({
    deviceIds,
    search,
    hasMedia,
    unreadOnly,
    favouritesOnly,
    archivedMode: resolveArchivedListMode({
      archivedOnly,
      search,
      favouritesOnly,
      unreadOnly,
      selectedListId,
    }),
    tab: activeTab,
    assignedTo: effectiveAssignedTo,
  });
  const {query, chats, accounts, deviceErrors, connectionErrors, noEnabledConnections, partialResults} = paginated;
  const apiErr = query.isError ? toApiError(query.error) : null;

  const handleBulkLifecycle = useCallback(
    async (
      action: BulkLifecycleAction,
      selectedChats: UnifiedChat[],
      // P2-8: explicit assignee (bulk assign to another agent) + note.
      options?: {assignedUserId?: number; note?: string},
    ) => {
      setIsBulkPending(true);
      try {
        // The 100-chat-per-batch cap is enforced server-side
        // (bulkChatLifecycle rejects larger batches); the UI sends the
        // selection as-is and surfaces the server's partial results.
        const res = await bulkUnifiedChatsLifecycle(
          buildBulkLifecycleRequest(
            action,
            selectedChats,
            userId,
            options?.assignedUserId,
            options?.note,
          ),
        );
        const okCount = res.succeeded.length;
        const failCount = res.failed.length;
        if (failCount === 0) {
          toastWithView(t.chats.bulkResultToast(okCount), {
            label: t.scheduled.viewAction,
            to: '/chats',
            navigate,
          });
        } else if (okCount > 0) {
          toastWithView(t.chats.bulkPartialToast(okCount, okCount + failCount), {
            label: t.scheduled.viewAction,
            to: '/chats',
            navigate,
            kind: 'warning',
          });
        } else {
          // F-11: localize by code, never the raw server message.
          toast.error(
            res.failed[0]?.code
              ? localizedErrorMessage(t.errors, res.failed[0].code)
              : t.chats.bulkPartialToast(0, failCount),
          );
        }
        await queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
        void queryClient.invalidateQueries({queryKey: chatLifecycleQueryKeys.all});
      } catch (err) {
        toast.error(toApiError(err).message);
      } finally {
        setIsBulkPending(false);
      }
    },
    [queryClient, t, userId],
  );

  useEffect(() => {
    if (!selectedKey) {
      setRetainedChat(null);
      return;
    }
    const match = chats.find((c) => chatUniqueKey(c) === selectedKey);
    if (match) {
      setRetainedChat(match);
    }
  }, [chats, selectedKey]);

  const selectedChat = useMemo(() => {
      const chat = resolveSelectedUnifiedChat({
        selectedKey,
        chats,
        retainedChat,
        adHocChat,
        accounts,
      });
      if (chat && allowedDeviceIds?.length && !allowedDeviceIds.includes(chat.device_id)) return null;
      return chat;
    }, [adHocChat, allowedDeviceIds, chats, accounts, retainedChat, selectedKey]);

  function selectChat(chat: UnifiedChat) {
    const redacted = isChatRedactedForUser(chat, userId, canViewAll);
    if (!redacted) {
      void queryClient.prefetchInfiniteQuery(
        messageHistoryOptions(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid),
      );
      paginated.markExtraChatRead(chat.device_id, chat.jid, chat.connection_id);
      markPrivateChatReadInInboxCache(
        queryClient,
        chat.device_id,
        chat.jid,
        chat.connection_id,
      );
    }
    setAdHocChat(null);
    setRetainedChat(redacted ? chat : {...chat, unread_count: 0});
    setSelectedKey(chatUniqueKey(chat));
    setChatOpenNonce((n) => n + 1);
  }

  // Stage 6 (multi-gateway): the switcher passes the connection, so
  // opening the same (device, chat) on another connection resolves to
  // that connection's chat instead of the first match.
  const openChat = useCallback(
    (deviceId: string, jid: string, connectionId?: string) => {
      if (allowedDeviceIds?.length && !allowedDeviceIds.includes(deviceId)) return false;
      const resolvedConnectionId = connectionId ?? TRANSITIONAL_CONNECTION_ID;
      void queryClient.prefetchInfiniteQuery(
        messageHistoryOptions(resolvedConnectionId, deviceId, jid),
      );
      setAdHocChat({deviceId, jid, connectionId: resolvedConnectionId});
      setSelectedKey(
        chatUniqueKey({
          connection_id: resolvedConnectionId,
          device_id: deviceId,
          jid,
        }),
      );
      setChatOpenNonce((n) => n + 1);
      return true;
    },
    [allowedDeviceIds, queryClient],
  );

  const clearSelection = useCallback(() => {
    setSelectedKey(null);
    setRetainedChat(null);
    setAdHocChat(null);
  }, []);

  function forgetChat(chat: UnifiedChat): boolean {
    if (selectedKey !== chatUniqueKey(chat)) return false;
    clearSelection();
    return true;
  }

  return {
    search, setSearch, hasMedia, setHasMedia, unreadOnly, setUnreadOnly,
    favouritesOnly, setFavouritesOnly, archivedOnly, setArchivedOnly,
    selectedListId, setSelectedListId, activeTab, setActiveTab,
    assignedToFilter, setAssignedToFilter, isBulkPending, selectedKey, chatOpenNonce,
    paginated, query, chats, accounts, deviceErrors, connectionErrors, noEnabledConnections, partialResults, apiErr, selectedChat,
    handleBulkLifecycle, selectChat, openChat, clearSelection, forgetChat,
  };
}
