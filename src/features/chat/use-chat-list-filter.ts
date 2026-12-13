import {useCallback, useEffect, useMemo, useState} from 'react';
import type {AccountSummary, ChatListSummary, UnifiedChat} from '@/api/types';
import {
  shouldShowAccountFilter,
  shouldShowRowAccountName,
} from '@/features/chat/chat-ui-helpers';

/**
 * The remaining client-side list filters of ChatList (list membership /
 * archived). Search (name + phone), media, tab, assignee and — since
 * the chats-list audit P1-6 — unread/favourites are server-side via
 * useInboxController/usePaginatedChats, so their results and the
 * total cover every chat, not just the loaded pages. unreadOnly /
 * favouritesOnly arrive as inputs only for the archived-folder and
 * reset-state rules below; this hook never re-filters by them (or by
 * search), or it could hide rows the server matched.
 */
export function useChatListFilter({
  chats,
  search,
  hasMedia,
  unreadOnly,
  favouritesOnly,
  chatLists,
  accounts,
  selectedDeviceIds,
}: {
  chats: UnifiedChat[];
  search: string;
  hasMedia: boolean;
  unreadOnly: boolean;
  favouritesOnly: boolean;
  chatLists: ChatListSummary[];
  accounts: AccountSummary[];
  selectedDeviceIds: string[];
}) {
  const [selectedListId, setSelectedListId] = useState<number | null>(null);
  const [archivedOnly, setArchivedOnly] = useState(false);

  useEffect(() => {
    if (selectedListId !== null && !chatLists.some((l) => l.id === selectedListId)) {
      setSelectedListId(null);
    }
  }, [chatLists, selectedListId]);

  const isAllFilterReset =
    !hasMedia &&
    !unreadOnly &&
    !favouritesOnly &&
    selectedListId === null &&
    !archivedOnly &&
    selectedDeviceIds.length === 0;
  const showAccountFilter = shouldShowAccountFilter(accounts.length, selectedDeviceIds.length);
  const showRowAccountName = shouldShowRowAccountName(accounts.length);

  const archivedCount = useMemo(
    () => chats.filter((chat) => Boolean(chat.archived)).length,
    [chats],
  );

  const visibleChats = useMemo(() => {
    let filtered = chats;
    if (archivedOnly) {
      filtered = filtered.filter((chat) => Boolean(chat.archived));
    } else if (!search.trim() && !favouritesOnly && selectedListId === null && !unreadOnly) {
      filtered = filtered.filter((chat) => !chat.archived);
    }
    if (selectedListId !== null) {
      filtered = filtered.filter((chat) => chat.list_ids?.includes(selectedListId));
    }
    return filtered;
  }, [archivedOnly, chats, favouritesOnly, search, selectedListId, unreadOnly]);
  // Server-filter chips (unread/favourites) reset through their own
  // setters in ChatList's clear/reset paths, not here.
  const resetAllFilters = useCallback(() => {
    setSelectedListId(null);
    setArchivedOnly(false);
  }, []);

  return {
    selectedListId,
    setSelectedListId,
    archivedOnly,
    setArchivedOnly,
    isAllFilterReset,
    showAccountFilter,
    showRowAccountName,
    archivedCount,
    visibleChats,
    resetAllFilters,
  };
}
