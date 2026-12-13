import {useCallback, useEffect, useMemo} from 'react';
import type {AccountSummary, ChatListSummary, UnifiedChat} from '@/api/types';
import {
  shouldShowAccountFilter,
  shouldShowRowAccountName,
} from '@/features/chat/chat-ui-helpers';

/**
 * The remaining client-side list filter of ChatList (list
 * membership). Search (name + phone), media, tab, assignee and —
 * since the chats-list audit P1-6 — unread/favourites are
 * server-side via useInboxController/usePaginatedChats, so their
 * results and the total cover every chat, not just the loaded
 * pages. Since P2-7 the archived scope is server-side too
 * (resolveArchivedListMode in the controller): the plain inbox
 * excludes archived so total/tab counts match the visible rows,
 * the folder fetches archived only, and search/chips/list surface
 * archived with a row marker. archivedOnly/selectedListId are
 * owned by the controller because they decide that server scope;
 * this hook only mirrors the same rule client-side so a stale
 * cached page or an optimistic archive action never flashes an
 * archived row into the plain inbox (or a live row into the
 * folder). unreadOnly/favouritesOnly arrive as inputs only for
 * that mirror and the reset-state rules; this hook never
 * re-filters by them (or by search), or it could hide rows the
 * server matched.
 */
export function useChatListFilter({
  chats,
  search,
  hasMedia,
  unreadOnly,
  favouritesOnly,
  archivedOnly,
  setArchivedOnly,
  selectedListId,
  setSelectedListId,
  archivedCount: serverArchivedCount,
  chatLists,
  accounts,
  selectedDeviceIds,
}: {
  chats: UnifiedChat[];
  search: string;
  hasMedia: boolean;
  unreadOnly: boolean;
  favouritesOnly: boolean;
  archivedOnly: boolean;
  setArchivedOnly: (value: boolean) => void;
  selectedListId: number | null;
  setSelectedListId: (value: number | null) => void;
  // Server archived_count (P2-7): exact over every chat in scope,
  // unlike the loaded-pages count this hook used to report.
  archivedCount?: number;
  chatLists: ChatListSummary[];
  accounts: AccountSummary[];
  selectedDeviceIds: string[];
}) {
  useEffect(() => {
    if (selectedListId !== null && !chatLists.some((l) => l.id === selectedListId)) {
      setSelectedListId(null);
    }
  }, [chatLists, selectedListId, setSelectedListId]);

  const isAllFilterReset =
    !hasMedia &&
    !unreadOnly &&
    !favouritesOnly &&
    selectedListId === null &&
    !archivedOnly &&
    selectedDeviceIds.length === 0;
  const showAccountFilter = shouldShowAccountFilter(accounts.length, selectedDeviceIds.length);
  const showRowAccountName = shouldShowRowAccountName(accounts.length);

  const loadedArchivedCount = useMemo(
    () => chats.filter((chat) => Boolean(chat.archived)).length,
    [chats],
  );
  // Fall back to the loaded count only against a backend that does
  // not send archived_count yet.
  const archivedCount = serverArchivedCount ?? loadedArchivedCount;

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
  }, [setArchivedOnly, setSelectedListId]);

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
