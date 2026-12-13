import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID, scopedChatKey} from '../../../shared/gateway-identity.ts';
import {useQuery} from '@tanstack/react-query';
import {listUnifiedChats} from '@/api/client';
import type {UnifiedChat, UnifiedChatTab} from '@/api/types';
import {
  createUnifiedChatsQueryOptions,
  UNIFIED_CHATS_PAGE_SIZE,
} from '@/features/chat/inbox-queries';
import {normalizeSearchInput} from '@/lib/phone';

const CHATS_PAGE_SIZE = UNIFIED_CHATS_PAGE_SIZE;

// The backend owns chat-list order (pinned first, then parsed
// last-message instant, deterministic tie-break) and paginates in
// that order, so merging pages is concatenation with duplicates
// dropped — never a client-side re-sort. Re-sorting here diverged
// from the API order (Instinct PR #97): `new Date(...)` reads a
// naive gateway time as local time and cannot parse a
// whitespace-padded nanosecond value, and pinned chats only rose
// above unpinned ones after «load more», never on a single page.
// A duplicate keeps its first position; its data comes from the
// first list by default (page 0 overwrites stale extra-page copies
// with the freshest server state), or from the later list when
// preferLaterData is set (load-more: the just-fetched page is the
// fresher copy of a chat that slid across the page boundary).
export function mergePaginatedChats(
  firstPageChats: UnifiedChat[],
  extraChats: UnifiedChat[],
  preferLaterData = false,
): UnifiedChat[] {
  if (extraChats.length === 0) return firstPageChats;
  const merged: UnifiedChat[] = [];
  const indexByKey = new Map<string, number>();
  for (const chat of [...firstPageChats, ...extraChats]) {
    const key = scopedChatKey(
      chat.connection_id ?? TRANSITIONAL_CONNECTION_ID,
      chat.device_id,
      chat.jid,
    );
    const index = indexByKey.get(key);
    if (index === undefined) {
      indexByKey.set(key, merged.length);
      merged.push(chat);
    } else if (preferLaterData) {
      merged[index] = chat;
    }
  }
  return merged;
}

export function usePaginatedChats({
  deviceIds,
  search,
  hasMedia,
  unreadOnly,
  favouritesOnly,
  archivedMode = 'include',
  tab,
  assignedTo,
}: {
  deviceIds: string[];
  search: string;
  hasMedia: boolean;
  // Chats-list audit P1-6: unread/favourites are server filters
  // (unread_only/favourites_only), not loaded-page client filters.
  unreadOnly: boolean;
  favouritesOnly: boolean;
  // P2-7: server archived scope (exclude/only/include).
  archivedMode?: 'exclude' | 'only' | 'include';
  tab?: UnifiedChatTab;
  assignedTo?: string | number;
}) {
  const normalizedSearch = normalizeSearchInput(search);
  const resolvedTab = tab ?? '';
  const resolvedAssignedTo = assignedTo !== undefined && assignedTo !== '' ? String(assignedTo) : '';
  const filterSignature = `${deviceIds.join(',')}::${normalizedSearch}::${hasMedia ? '1' : '0'}::${unreadOnly ? '1' : '0'}::${favouritesOnly ? '1' : '0'}::${resolvedTab}::${resolvedAssignedTo}::${archivedMode}`;

  const [extraState, setExtraState] = useState<{
    signature: string;
    chats: UnifiedChat[];
    hasMoreOverride?: boolean;
    nextOffsetOverride?: number;
    totalOverride?: number;
  }>({
    signature: filterSignature,
    chats: [],
  });
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const loadingMoreRef = useRef<symbol | null>(null);

  useEffect(() => {
    loadingMoreRef.current = null;
    setIsLoadingMore(false);
    setExtraState({signature: filterSignature, chats: []});
  }, [filterSignature]);

  const query = useQuery(createUnifiedChatsQueryOptions({
    filters: {deviceIds, search, hasMedia, unreadOnly, favouritesOnly, archivedMode, tab, assignedTo: resolvedAssignedTo},
  }));

  const activeExtra = extraState.signature === filterSignature ? extraState : null;
  const pageZeroChats = query.data?.data ?? [];
  const mergedChats = useMemo(
    () => mergePaginatedChats(pageZeroChats, activeExtra?.chats ?? []),
    [activeExtra?.chats, pageZeroChats],
  );

  const pageZeroPagination = query.data?.pagination;
  const hasMore =
    activeExtra?.hasMoreOverride !== undefined
      ? activeExtra.hasMoreOverride
      : Boolean(pageZeroPagination?.has_more);
  const nextOffset =
    activeExtra?.nextOffsetOverride !== undefined
      ? activeExtra.nextOffsetOverride
      : pageZeroPagination?.next_offset ?? CHATS_PAGE_SIZE;
  const totalCount =
    activeExtra?.totalOverride !== undefined
      ? Math.max(activeExtra.totalOverride, mergedChats.length)
      : Math.max(pageZeroPagination?.total ?? mergedChats.length, mergedChats.length);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore) return;
    const request = Symbol();
    const requestedSignature = filterSignature;
    loadingMoreRef.current = request;
    setIsLoadingMore(true);
    try {
      const res = await listUnifiedChats({
        deviceIds: deviceIds.length > 0 ? deviceIds : undefined,
        search: normalizedSearch || undefined,
        has_media: hasMedia || undefined,
        unread_only: unreadOnly || undefined,
        favourites_only: favouritesOnly || undefined,
        archived: archivedMode,
        tab,
        assignedTo: resolvedAssignedTo || undefined,
        limit: CHATS_PAGE_SIZE,
        offset: nextOffset,
      });
      if (loadingMoreRef.current !== request) return;
      const fetched = res.data ?? [];
      const resPagination = res.pagination;
      setExtraState((prev) => {
        if (prev.signature !== requestedSignature) return prev;
        // Earlier pages first, just-fetched page after them — the
        // backend order across the walk; fetched copies win on data.
        const combinedExtra = mergePaginatedChats(prev.chats, fetched, true);
        const computedNextOffset = resPagination?.next_offset ?? nextOffset + CHATS_PAGE_SIZE;
        const computedHasMore =
          resPagination !== undefined
            ? Boolean(resPagination.has_more) && fetched.length > 0
            : fetched.length >= CHATS_PAGE_SIZE;
        return {
          signature: requestedSignature,
          chats: combinedExtra,
          hasMoreOverride: computedHasMore,
          nextOffsetOverride: computedNextOffset,
          totalOverride: resPagination?.total,
        };
      });
    } finally {
      if (loadingMoreRef.current === request) {
        loadingMoreRef.current = null;
        setIsLoadingMore(false);
      }
    }
  }, [archivedMode, deviceIds, favouritesOnly, filterSignature, hasMedia, hasMore, nextOffset, normalizedSearch, resolvedAssignedTo, tab, unreadOnly]);

  const refresh = useCallback(() => {
    loadingMoreRef.current = null;
    setIsLoadingMore(false);
    setExtraState({signature: filterSignature, chats: []});
    return query.refetch();
  }, [filterSignature, query]);

  const markExtraChatRead = useCallback((deviceId: string, jid: string, connectionId?: string) => {
    setExtraState((prev) => {
      if (prev.chats.length === 0) return prev;
      let changed = false;
      const nextChats = prev.chats.map((c) => {
        if (
          c.device_id === deviceId &&
          c.jid === jid &&
          (connectionId === undefined || (c.connection_id ?? '') === connectionId) &&
          (c.unread_count ?? 0) > 0
        ) {
          changed = true;
          return {...c, unread_count: 0};
        }
        return c;
      });
      return changed ? {...prev, chats: nextChats} : prev;
    });
  }, []);

  return {
    query,
    chats: mergedChats,
    accounts: query.data?.accounts ?? [],
    deviceErrors: query.data?.device_errors ?? [],
    connectionErrors: query.data?.connection_errors ?? [],
    noEnabledConnections: query.data?.no_enabled_connections ?? false,
    partialResults: query.data?.partial_results ?? false,
    tabCounts: query.data?.tab_counts,
    archivedCount: query.data?.archived_count,
    totalUnread: query.data?.total_unread,
    chatLists: query.data?.chat_lists ?? [],
    totalCount,
    hasMore,
    isLoadingMore,
    loadMore,
    refresh,
    markExtraChatRead,
  };
}
