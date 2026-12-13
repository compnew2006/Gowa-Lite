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

export function mergePaginatedChats(
  firstPageChats: UnifiedChat[],
  extraChats: UnifiedChat[],
): UnifiedChat[] {
  if (extraChats.length === 0) return firstPageChats;
  const byKey = new Map<string, UnifiedChat>();
  for (const chat of extraChats) {
    byKey.set(scopedChatKey(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid), chat);
  }
  // Page 0 items overwrite stale duplicates with freshest server state
  for (const chat of firstPageChats) {
    byKey.set(scopedChatKey(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid), chat);
  }
  const merged = Array.from(byKey.values());
  merged.sort((a, b) => {
    const pinDiff = (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (a.is_pinned && b.is_pinned) {
      const pinTimeDiff = (b.pinned_at_ms ?? 0) - (a.pinned_at_ms ?? 0);
      if (pinTimeDiff !== 0) return pinTimeDiff;
    }
    const ta = new Date(a.last_message_time).getTime();
    const tb = new Date(b.last_message_time).getTime();
    const validA = Number.isNaN(ta) || ta <= 0 ? 0 : ta;
    const validB = Number.isNaN(tb) || tb <= 0 ? 0 : tb;
    return validB - validA;
  });
  return merged;
}

export function usePaginatedChats({
  deviceIds,
  search,
  hasMedia,
  unreadOnly,
  favouritesOnly,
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
  tab?: UnifiedChatTab;
  assignedTo?: string | number;
}) {
  const normalizedSearch = normalizeSearchInput(search);
  const resolvedTab = tab ?? '';
  const resolvedAssignedTo = assignedTo !== undefined && assignedTo !== '' ? String(assignedTo) : '';
  const filterSignature = `${deviceIds.join(',')}::${normalizedSearch}::${hasMedia ? '1' : '0'}::${unreadOnly ? '1' : '0'}::${favouritesOnly ? '1' : '0'}::${resolvedTab}::${resolvedAssignedTo}`;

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
    filters: {deviceIds, search, hasMedia, unreadOnly, favouritesOnly, tab, assignedTo: resolvedAssignedTo},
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
        const combinedExtra = mergePaginatedChats(fetched, prev.chats);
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
  }, [deviceIds, favouritesOnly, filterSignature, hasMedia, hasMore, nextOffset, normalizedSearch, resolvedAssignedTo, tab, unreadOnly]);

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
