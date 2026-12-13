export const UNIFIED_CHATS_QUERY_PREFIX = ['unified-chats'] as const;
export const DEFAULT_UNIFIED_CHATS_QUERY_KEY = [
  ...UNIFIED_CHATS_QUERY_PREFIX,
  [],
  '',
  false,
] as const;

// Phase 1 (multi-gateway): the device filter in the query key is a list of
// (connectionId, deviceId) pairs, never bare device ids — two connections
// may list the same device id, and the key must keep them apart.
export interface UnifiedDeviceFilter {
  connectionId: string;
  deviceId: string;
}

export interface UnifiedChatsKeyFilters {
  deviceIds: UnifiedDeviceFilter[];
  search: string;
  hasMedia: boolean;
  unreadOnly: boolean;
  favouritesOnly: boolean;
  tab: string;
  assignedTo: string;
  // P2-7 archived scope; absent reads as the legacy 'include'.
  archivedMode?: 'exclude' | 'only' | 'include';
}

export function isDefaultUnifiedChatsQuery(filters: UnifiedChatsKeyFilters): boolean {
  return filters.deviceIds.length === 0 && !filters.search && !filters.hasMedia &&
    !filters.unreadOnly && !filters.favouritesOnly &&
    (!filters.tab || filters.tab === 'all') && !filters.assignedTo &&
    (!filters.archivedMode || filters.archivedMode === 'include');
}

export function unifiedChatsQueryKey(filters: UnifiedChatsKeyFilters) {
  if (isDefaultUnifiedChatsQuery(filters)) {
    return DEFAULT_UNIFIED_CHATS_QUERY_KEY;
  }

  return [
    ...UNIFIED_CHATS_QUERY_PREFIX,
    filters.deviceIds,
    filters.search,
    filters.hasMedia,
    filters.unreadOnly,
    filters.favouritesOnly,
    filters.tab,
    filters.assignedTo,
    filters.archivedMode ?? 'include',
  ] as const;
}
