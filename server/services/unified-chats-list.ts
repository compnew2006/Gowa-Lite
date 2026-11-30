import {
  getAccountAliases,
  getUserMutedChatKeys,
  listChatListsForUser,
  type PublicUser,
} from '../db.ts';
import {gowaFetch, type GowaDevice} from '../gowa-client.ts';
import {resolveDefaultConnectionId} from './gateway-binding.ts';
import {filterAllowedDevices} from '../rbac.ts';
import {listAssignmentsForDevices, type ChatAssignmentInfo} from './chat-lifecycle.ts';
import {resolveAccountDisplayName} from './chat-sync.ts';
import {
  computeUnifiedTabCounts,
  enrichUnifiedChatsWithUnreadAndLifecycle,
  fetchRemoteChatsForDevices,
  paginateUnifiedChats,
  parseUnifiedChatsQuery,
  refreshAssignmentsAfterRemoteFetch,
  resolveMissingChatMessagePresence,
  runInitialUnreadCatchup,
  type RemoteUnifiedChat,
} from './unified-chats-service.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

/**
 * Unified chat list orchestration (phase 3.4): the aggregation the
 * `GET /api/unified/chats` route used to build inline with local `Map`s
 * now lives here.
 *
 * Bounds (explicit, no behaviour change):
 * - device list fetch: `UNIFIED_LIST_DEVICES_TIMEOUT_MS` (10s);
 * - per-device page: `query.limit` (1–100, enforced by the query parser);
 * - unread catchup: at most 10 chats per list call (see
 *   `runInitialUnreadCatchup`); presence probes: concurrency 16 (see
 *   `resolveMissingChatMessagePresence`).
 * The three aggregation maps (`deviceInfoMap`, `remoteByKey`,
 * `assignmentsMap`) are per-request only — sized at most
 * devices × limit — and are dropped when the call returns. There is no
 * cross-request cache here: unlike `groupMetaCache` (shared directory
 * metadata with a 60s TTL), a chat list is per-user and per-query.
 */
const UNIFIED_LIST_DEVICES_TIMEOUT_MS = 10_000;

export interface UnifiedChatListResults {
  data: ReturnType<typeof enrichUnifiedChatsWithUnreadAndLifecycle>['enrichedChats'];
  total: number;
  pagination: {
    limit: number;
    offset: number;
    total: number;
    has_more: boolean;
    next_offset: number;
  };
  tab_counts: ReturnType<typeof computeUnifiedTabCounts>;
  total_unread: number;
  muted_keys: string[];
  chat_lists: ReturnType<typeof listChatListsForUser>;
  accounts: Array<{id: string; display_name: string; phone_number: string | null; state: GowaDevice['state']}>;
  device_errors: Array<{device_id: string; display_name: string; message: string}>;
}

export async function listUnifiedChats(params: {
  user: PublicUser;
  queryParams: Record<string, unknown>;
  wsBridge: GowaWsBridge;
}): Promise<UnifiedChatListResults> {
  const {user, queryParams, wsBridge} = params;
  const query = parseUnifiedChatsQuery(queryParams, user);
  const aliases = getAccountAliases();
  const allDevices = (await gowaFetch<GowaDevice[]>('/devices', {
    connectionId: resolveDefaultConnectionId(),
    timeoutMs: UNIFIED_LIST_DEVICES_TIMEOUT_MS,
  })) ?? [];
  const devices = filterAllowedDevices(user, allDevices);
  const deviceInfoMap = new Map<string, {device: GowaDevice; displayName: string}>();
  for (const dev of devices) {
    deviceInfoMap.set(dev.id, {device: dev, displayName: resolveAccountDisplayName(dev, aliases)});
  }

  const targetDevices =
    query.selectedDeviceSet.size > 0
      ? devices.filter((d) => query.selectedDeviceSet.has(d.id))
      : devices;
  const targetDeviceIds = targetDevices.map((d) => d.id);

  const skipRemoteScan =
    query.offset > 0 &&
    !query.isSearchMode &&
    !query.hasMedia &&
    (query.requestedTab === 'closed' ||
      query.requestedTab === 'me' ||
      query.requestedTab === 'open');

  let assignmentsMap: Map<string, ChatAssignmentInfo> = skipRemoteScan
    ? new Map()
    : listAssignmentsForDevices(targetDeviceIds);

  let allChats: RemoteUnifiedChat[] = [];
  let totalRemoteChats = 0;
  let anyDeviceHasMore = false;
  let deviceErrors: Array<{device_id: string; display_name: string; message: string}> = [];

  if (!skipRemoteScan) {
    const remote = await fetchRemoteChatsForDevices({targetDevices, aliases, query});
    allChats = remote.allChats;
    totalRemoteChats = remote.totalRemoteChats;
    anyDeviceHasMore = remote.anyDeviceHasMore;
    deviceErrors = remote.deviceErrors;
    assignmentsMap = refreshAssignmentsAfterRemoteFetch(
      allChats,
      assignmentsMap,
      targetDeviceIds,
    );
  }

  const remoteByKey = new Map<string, RemoteUnifiedChat>();
  for (const chat of allChats) {
    remoteByKey.set(`${chat.device_id}::${chat.jid}`, chat);
  }

  const effectiveMeOwnerId = query.isSupervisor
    ? query.assignedFilterUserId !== undefined
      ? query.assignedFilterUserId
      : user.id
    : user.id;

  const tabCounts = computeUnifiedTabCounts({
    targetDeviceIds,
    allChats,
    assignmentsMap,
    remoteByKey,
    totalRemoteChats,
    anyDeviceHasMore,
    skipRemoteScan,
    effectiveMeOwnerId,
    userId: user.id,
    query,
  });

  const {pagedChats, totalAvailable, hasMore} = paginateUnifiedChats({
    query,
    userId: user.id,
    targetDeviceIds,
    deviceInfoMap,
    allChats,
    remoteByKey,
    assignmentsMap,
    tabCounts,
    totalRemoteChats,
    anyDeviceHasMore,
    effectiveMeOwnerId,
  });

  if (query.offset === 0 && query.requestedTab !== 'closed' && pagedChats.length > 0) {
    await runInitialUnreadCatchup({pagedChats, devices, user, wsBridge});
  }
  if (query.requestedTab !== 'closed' && pagedChats.length > 0) {
    await resolveMissingChatMessagePresence({pagedChats, devices, user});
  }

  const {enrichedChats, totalUnread} = enrichUnifiedChatsWithUnreadAndLifecycle({
    user,
    pagedChats,
    assignmentsMap,
  });

  return {
    data: enrichedChats,
    total: enrichedChats.length,
    pagination: {
      limit: query.limit,
      offset: query.offset,
      total: totalAvailable,
      has_more: hasMore,
      next_offset: query.offset + query.limit,
    },
    tab_counts: tabCounts,
    total_unread: totalUnread,
    muted_keys: getUserMutedChatKeys(user.id),
    chat_lists: listChatListsForUser(user.id),
    accounts: devices.map((d) => ({
      id: d.id,
      display_name: resolveAccountDisplayName(d, aliases),
      phone_number: d.phone_number ?? null,
      state: d.state,
    })),
    device_errors: deviceErrors,
  };
}
