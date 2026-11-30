import {getChatDeviceStatesMap, parseTimestampMs} from '../db.ts';
import {listDbChatsByLifecycleStatus} from '../db/lifecycle-repo.ts';
import type {ScopedDeviceRef} from '../db/scoped-read.ts';
import {scopedChatKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';
import type {GowaDevice} from '../gowa-client.ts';
import {isExcludedFromUnifiedChats, matchesUnifiedChatSearch} from './chat-sync.ts';
import {
  getAssignmentStatsForDevices,
  type ChatAssignmentInfo,
  type UnifiedTabCounts,
} from './chat-lifecycle.ts';
import {sortChatsDesc, type RemoteUnifiedChat} from './unified-chats-fetch.ts';
import type {ParsedUnifiedChatsQuery} from './unified-chats-query.ts';

export function computeUnifiedTabCounts(params: {
  targetDeviceIds: string[] | ScopedDeviceRef[];
  allChats: RemoteUnifiedChat[];
  assignmentsMap: Map<string, ChatAssignmentInfo>;
  remoteByKey: Map<string, RemoteUnifiedChat>;
  totalRemoteChats: number;
  anyDeviceHasMore: boolean;
  skipRemoteScan: boolean;
  effectiveMeOwnerId: number | null;
  userId?: number;
  query: ParsedUnifiedChatsQuery;
}): UnifiedTabCounts {
  const {
    targetDeviceIds,
    allChats,
    assignmentsMap,
    remoteByKey,
    totalRemoteChats,
    anyDeviceHasMore,
    skipRemoteScan,
    effectiveMeOwnerId,
    userId,
    query,
  } = params;

  let dbClosedCount = 0;
  let dbMeOpenCount = 0;
  let dbAllOpenCount = 0;
  if (skipRemoteScan) {
    // Supervisors (null closed owner) count every closed row; agents count
    // only the chats they closed (closed_by_id).
    const stats = getAssignmentStatsForDevices(
      targetDeviceIds,
      effectiveMeOwnerId,
      query.isSupervisor ? null : (userId ?? effectiveMeOwnerId),
    );
    dbClosedCount = stats.closed;
    dbMeOpenCount = stats.meOpen;
    dbAllOpenCount = query.isSupervisor ? stats.allOpen : stats.meOpen;
  } else {
    for (const row of assignmentsMap.values()) {
      if (isExcludedFromUnifiedChats(row.chat_jid)) continue;
      if (row.status === 'closed') {
        // Closed rows have assigned_user_id NULL — filter on closed_by_id.
        if (query.isSupervisor || userId === undefined || row.closed_by_id === userId) {
          dbClosedCount += 1;
        }
      } else if (row.status === 'open' && row.assigned_user_id !== null) {
        if (query.isSupervisor || (userId !== undefined && row.assigned_user_id === userId) || effectiveMeOwnerId === null || row.assigned_user_id === effectiveMeOwnerId) {
          dbAllOpenCount += 1;
        }
        if (effectiveMeOwnerId === null || row.assigned_user_id === effectiveMeOwnerId) {
          dbMeOpenCount += 1;
        }
      }
    }
  }

  let remotePendingInFetched = 0;
  let remoteOpenInFetched = 0;
  let remoteClosedInFetched = 0;
  for (const chat of allChats) {
    const st =
      assignmentsMap.get(scopedChatKey(chat.connection_id, chat.device_id, chat.jid))?.status ??
      'pending';
    if (st === 'closed') remoteClosedInFetched += 1;
    else if (st === 'open') remoteOpenInFetched += 1;
    else remotePendingInFetched += 1;
  }

  const effectiveTotalRemote = Math.max(totalRemoteChats, allChats.length);
  const remoteScannedCompletely =
    !skipRemoteScan &&
    !anyDeviceHasMore &&
    (query.offset === 0 ||
      query.isSearchMode ||
      query.requestedTab === 'closed' ||
      query.requestedTab === 'open' ||
      query.requestedTab === 'me');

  // When remote wasn't scanned completely, subtract only confirmed remote open/closed chats
  // so archived DB-only closed chats cannot undercount pending remote chats.
  const pendingCount = remoteScannedCompletely
    ? remotePendingInFetched
    : Math.max(
        remotePendingInFetched,
        effectiveTotalRemote - remoteOpenInFetched - remoteClosedInFetched,
      );

  let dbClosedExtraNotInRemote = 0;
  let dbOpenExtraNotInRemote = 0;
  if (remoteScannedCompletely) {
    for (const [key, row] of assignmentsMap.entries()) {
      if (isExcludedFromUnifiedChats(row.chat_jid)) continue;
      if (remoteByKey.has(key)) continue;
      if (row.status === 'closed') dbClosedExtraNotInRemote += 1;
      else if (row.status === 'open') dbOpenExtraNotInRemote += 1;
    }
  } else {
    dbClosedExtraNotInRemote = Math.max(0, dbClosedCount - remoteClosedInFetched);
  }

  return {
    all: query.isSupervisor
      ? effectiveTotalRemote + dbClosedExtraNotInRemote + dbOpenExtraNotInRemote
      : 0,
    me: dbMeOpenCount,
    open: dbAllOpenCount,
    pending: pendingCount,
    closed: dbClosedCount,
  };
}

export function paginateUnifiedChats(params: {
  query: ParsedUnifiedChatsQuery;
  userId: number;
  targetDeviceIds: string[] | ScopedDeviceRef[];
  deviceInfoMap: Map<
    string,
    {device: GowaDevice; displayName: string; connectionId: string; connectionName: string}
  >;
  allChats: RemoteUnifiedChat[];
  remoteByKey: Map<string, RemoteUnifiedChat>;
  assignmentsMap: Map<string, ChatAssignmentInfo>;
  tabCounts: UnifiedTabCounts;
  totalRemoteChats: number;
  anyDeviceHasMore: boolean;
  effectiveMeOwnerId: number | null;
}): {pagedChats: RemoteUnifiedChat[]; totalAvailable: number; hasMore: boolean} {
  const {
    query,
    userId,
    targetDeviceIds,
    deviceInfoMap,
    allChats,
    remoteByKey,
    assignmentsMap,
    tabCounts,
    totalRemoteChats,
    anyDeviceHasMore,
    effectiveMeOwnerId,
  } = params;

  const deviceStatesMap = getChatDeviceStatesMap(targetDeviceIds);

  const buildFromDbEntries = (
    status: 'closed' | 'open',
    ownerUserId?: number | null,
    dbLimit?: number,
    dbOffset?: number,
  ) => {
    const entries = listDbChatsByLifecycleStatus({
      deviceIds: targetDeviceIds,
      status,
      ownerUserId: ownerUserId ?? undefined,
      limit: dbLimit,
      offset: dbOffset,
    });
    const merged: RemoteUnifiedChat[] = [];
    for (const entry of entries) {
      const key = scopedChatKey(entry.connection_id, entry.device_id, entry.jid);
      const devState = deviceStatesMap.get(key);
      if (devState && devState.deleted_before_ms > 0) {
        const entryMs = parseTimestampMs(entry.last_message_time);
        if (entryMs <= devState.deleted_before_ms) continue;
      }
      const remote = remoteByKey.get(key);
      if (query.hasMedia && !remote) continue;

      const info = deviceInfoMap.get(
        scopedDeviceKey(entry.connection_id, entry.device_id),
      );
      const displayName = info?.displayName ?? entry.device_id;
      const baseArchived =
        devState?.archived_override !== null && devState?.archived_override !== undefined
          ? devState.archived_override
          : remote
            ? Boolean(remote.archived)
            : false;
      const candidate: RemoteUnifiedChat = remote
        ? {
            ...remote,
            archived: baseArchived,
            name: remote.name?.trim() || entry.name,
            last_message_time: remote.last_message_time || entry.last_message_time,
            is_pinned: Boolean(devState?.is_pinned ?? remote.is_pinned),
            pinned_at_ms: devState?.pinned_at_ms ?? remote.pinned_at_ms ?? 0,
            is_blocked: Boolean(devState?.is_blocked ?? remote.is_blocked),
          }
        : {
            jid: entry.jid,
            name: entry.name,
            last_message_time: entry.last_message_time,
            ephemeral_expiration: 0,
            created_at: entry.assignment.assigned_at ?? entry.assignment.closed_at ?? '',
            updated_at: entry.last_message_time,
            archived: baseArchived,
            device_id: entry.device_id,
            device_display_name: displayName,
            device_state: info?.device.state ?? 'disconnected',
            connection_id: entry.connection_id,
            connection_name: info?.connectionName ?? '',
            is_pinned: Boolean(devState?.is_pinned),
            pinned_at_ms: devState?.pinned_at_ms ?? 0,
            is_blocked: Boolean(devState?.is_blocked),
          };

      if (query.isSearchMode && !matchesUnifiedChatSearch(candidate, displayName, query.rawSearch)) {
        continue;
      }
      merged.push(candidate);
    }
    sortChatsDesc(merged);
    return merged;
  };

  const canDirectSqlPaginate = !query.isSearchMode && !query.hasMedia;
  if (query.requestedTab === 'closed') {
    // Agents see only the chats they closed; supervisors see all.
    const closedOwnerId = query.isSupervisor ? null : userId;
    if (canDirectSqlPaginate) {
      const paged = buildFromDbEntries('closed', closedOwnerId, query.limit, query.offset);
      return {
        pagedChats: paged,
        totalAvailable: tabCounts.closed,
        hasMore: query.offset + paged.length < tabCounts.closed,
      };
    }
    const list = buildFromDbEntries('closed', closedOwnerId);
    const paged = list.slice(query.offset, query.offset + query.limit);
    return {pagedChats: paged, totalAvailable: list.length, hasMore: query.offset + paged.length < list.length};
  }

  if (query.requestedTab === 'me') {
    if (canDirectSqlPaginate) {
      const paged = buildFromDbEntries('open', effectiveMeOwnerId, query.limit, query.offset);
      return {
        pagedChats: paged,
        totalAvailable: tabCounts.me,
        hasMore: query.offset + paged.length < tabCounts.me,
      };
    }
    const list = buildFromDbEntries('open', effectiveMeOwnerId);
    const paged = list.slice(query.offset, query.offset + query.limit);
    return {pagedChats: paged, totalAvailable: list.length, hasMore: query.offset + paged.length < list.length};
  }

  if (query.requestedTab === 'open') {
    const openOwnerId = query.isSupervisor ? (query.assignedFilterUserId ?? null) : userId;
    if (canDirectSqlPaginate) {
      const paged = buildFromDbEntries('open', openOwnerId, query.limit, query.offset);
      const totalOpen = openOwnerId === null ? tabCounts.open : paged.length;
      return {
        pagedChats: paged,
        totalAvailable: openOwnerId === null ? tabCounts.open : totalOpen,
        hasMore: openOwnerId === null ? query.offset + paged.length < tabCounts.open : false,
      };
    }
    const list = buildFromDbEntries('open', openOwnerId);
    const paged = list.slice(query.offset, query.offset + query.limit);
    return {pagedChats: paged, totalAvailable: list.length, hasMore: query.offset + paged.length < list.length};
  }

  sortChatsDesc(allChats);
  if (query.requestedTab === 'pending') {
    const list = allChats.filter(
      (chat) =>
        (assignmentsMap.get(scopedChatKey(chat.connection_id, chat.device_id, chat.jid))
          ?.status ?? 'pending') === 'pending',
    );
    if (query.isSearchMode) {
      const paged = list.slice(query.offset, query.offset + query.limit);
      return {pagedChats: paged, totalAvailable: list.length, hasMore: query.offset + paged.length < list.length};
    }
    return {
      pagedChats: list,
      totalAvailable: Math.max(tabCounts.pending, query.offset + list.length),
      hasMore: anyDeviceHasMore,
    };
  }

  const visibleList = query.isSupervisor
    ? allChats
    : allChats.filter((chat) => {
        const a = assignmentsMap.get(scopedChatKey(chat.connection_id, chat.device_id, chat.jid));
        if (!a || a.status === 'pending') return true;
        return a.status === 'open' && a.assigned_user_id === userId;
      });
  if (query.isSearchMode) {
    const paged = visibleList.slice(query.offset, query.offset + query.limit);
    return {
      pagedChats: paged,
      totalAvailable: visibleList.length,
      hasMore: query.offset + paged.length < visibleList.length,
    };
  }
  return {
    pagedChats: visibleList,
    totalAvailable: query.isSupervisor
      ? Math.max(totalRemoteChats, query.offset + visibleList.length)
      : Math.max(tabCounts.pending + tabCounts.me, query.offset + visibleList.length),
    hasMore: anyDeviceHasMore,
  };
}
