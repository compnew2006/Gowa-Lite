import {useCallback, useEffect, useMemo, useState} from 'react';
import type {AccountSummary, ChatListSummary, UnifiedChat} from '@/api/types';
import {
  shouldShowAccountFilter,
  shouldShowRowAccountName,
} from '@/features/chat/chat-ui-helpers';
import {chatDisplayName, formatJidPhone} from '@/features/chat/display-name';
import {matchesNormalizedQuery} from '@/lib/phone';

/**
 * The client-side list filters of ChatList (unread / favourites / list /
 * archived). The server-side filtering (search / media / tab / assignee)
 * stays in useInboxController via usePaginatedChats; this hook only owns
 * the local state and the visible-rows derivation.
 */
export function useChatListFilter({
  chats,
  search,
  hasMedia,
  chatLists,
  accounts,
  selectedDeviceIds,
}: {
  chats: UnifiedChat[];
  search: string;
  hasMedia: boolean;
  chatLists: ChatListSummary[];
  accounts: AccountSummary[];
  selectedDeviceIds: string[];
}) {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [favouritesOnly, setFavouritesOnly] = useState(false);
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
    if (unreadOnly) {
      filtered = filtered.filter((chat) => (chat.unread_count ?? 0) > 0);
    }
    if (favouritesOnly) {
      filtered = filtered.filter((chat) => Boolean(chat.is_favourite));
    }
    if (selectedListId !== null) {
      filtered = filtered.filter((chat) => chat.list_ids?.includes(selectedListId));
    }
    if (!search.trim()) return filtered;
    return filtered.filter((chat) =>
      matchesNormalizedQuery(
        [chatDisplayName(chat), formatJidPhone(chat.jid), chat.jid, chat.device_display_name],
        search,
      ),
    );
  }, [archivedOnly, chats, favouritesOnly, search, selectedListId, unreadOnly]);
  const resetAllFilters = useCallback(() => {
    setUnreadOnly(false);
    setFavouritesOnly(false);
    setSelectedListId(null);
    setArchivedOnly(false);
  }, []);

  return {
    unreadOnly,
    setUnreadOnly,
    favouritesOnly,
    setFavouritesOnly,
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
