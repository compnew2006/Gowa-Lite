import {
  getAccountAliases,
  getUserMutedChatKeys,
  listChatListsForUser,
  type PublicUser,
} from '../db.ts';
import {scopedChatKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {GowaError} from '../errors.ts';
import type {GowaDevice} from '../gowa-client.ts';
import {deviceAccessPairKeys, filterAllowedDevices} from '../rbac.ts';
import {listAssignmentsForDevices, type ChatAssignmentInfo} from './chat-lifecycle.ts';
import {resolveAccountDisplayName} from './chat-sync.ts';
import {
  listDevicesForAllConnections,
  type ConnectionErrorEntry,
} from './connection-device-list.ts';
import {listEnabledConnectionTargets} from './gateway-binding.ts';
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
  type ScopedDevice,
} from './unified-chats-service.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

/**
 * Unified chat list orchestration (phase 3.4, multi-gateway in phase 5):
 * the aggregation the `GET /api/unified/chats` route used to build inline
 * with local `Map`s now lives here.
 *
 * Phase 5: `/devices` is fetched once per ENABLED connection with
 * `Promise.allSettled` — a down connection yields a `connection_errors`
 * entry and never fails the whole list, and a disabled connection's chats
 * never appear at all. Every chat and device carries its
 * (connection_id, connection_name); every aggregation map is keyed by the
 * scoped `connection::device::chat` triple, so the same device/chat on two
 * connections stays two separate chats.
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
  accounts: Array<{
    id: string;
    display_name: string;
    phone_number: string | null;
    state: GowaDevice['state'];
    connection_id: string;
    connection_name: string;
  }>;
  device_errors: Array<{
    device_id: string;
    display_name: string;
    message: string;
    connection_id: string;
    connection_name: string;
  }>;
  connection_errors: ConnectionErrorEntry[];
  /** True when no connection is enabled at all — the UI shows the instructional empty state. */
  no_enabled_connections: boolean;
  /** Task 4.1 (R2): true when the search scan stopped early on the total deadline — `data` is only a prefix. */
  partial_results: boolean;
}

export async function listUnifiedChats(params: {
  user: PublicUser;
  queryParams: Record<string, unknown>;
  wsBridge: GowaWsBridge;
}): Promise<UnifiedChatListResults> {
  const {user, queryParams, wsBridge} = params;
  const query = parseUnifiedChatsQuery(queryParams, user);
  const aliases = getAccountAliases();

  // Phase 5: one /devices fetch per enabled connection, isolated — a down
  // connection is a connection_errors entry, never a failed list. With no
  // enabled connection there is nothing to list (and nothing to fetch).
  const targets = listEnabledConnectionTargets();
  if (targets.length === 0) {
    return {
      data: [],
      total: 0,
      pagination: {limit: query.limit, offset: query.offset, total: 0, has_more: false, next_offset: query.offset + query.limit},
      tab_counts: {all: 0, me: 0, open: 0, pending: 0, closed: 0},
      total_unread: 0,
      muted_keys: getUserMutedChatKeys(user.id),
      chat_lists: listChatListsForUser(user.id),
      accounts: [],
      device_errors: [],
      connection_errors: [],
      no_enabled_connections: true,
      partial_results: false,
    };
  }
  const {perConnection, connectionErrors} = await listDevicesForAllConnections({
    timeoutMs: UNIFIED_LIST_DEVICES_TIMEOUT_MS,
  });
  // Only live devices enter the inbox: a failed connection contributes
  // its cached devices to the accounts surface, never to the chat list
  // (its chats cannot be fetched while it is down).
  const scopedDevices: ScopedDevice[] = perConnection
    .filter((entry) => entry.source === 'live')
    .flatMap((entry) =>
      entry.devices.map((device) => ({
        device,
        connectionId: entry.connectionId,
        connectionName: entry.connectionName,
      })),
    );
  // filterAllowedDevices is generic over {id, connection_id} and returns
  // the same objects, so the scope survives the filter: a device allowed
  // on one connection only is allowed on that connection only (stage 6,
  // F2). The tag must be `connection_id` (snake_case) — the camelCase
  // `connectionId` on the wrapper is NOT read by the filter.
  const allowedScoped = filterAllowedDevices(
    user,
    scopedDevices.map((scoped) => ({
      id: scoped.device.id,
      connection_id: scoped.connectionId,
      ...scoped,
    })),
  );

  const deviceInfoMap = new Map<
    string,
    {device: GowaDevice; displayName: string; connectionId: string; connectionName: string}
  >();
  for (const scoped of allowedScoped) {
    deviceInfoMap.set(scopedDeviceKey(scoped.connectionId, scoped.device.id), {
      device: scoped.device,
      displayName: resolveAccountDisplayName(scoped.device, aliases, scoped.connectionId),
      connectionId: scoped.connectionId,
      connectionName: scoped.connectionName,
    });
  }

  // Stage 6 convergence (3d): a bare requested id resolves only when
  // exactly one allowed scoped pair carries it. When several do, a
  // RESTRICTED user gets 400 DEVICE_CONNECTION_AMBIGUOUS — selecting
  // both copies would leak the other connection's chats through a
  // legacy bare filter (an (A,d1)-only agent must never see B's copy).
  // An UNRESTRICTED user (admin: no device pairs) may see every copy by
  // definition, so a bare filter merges all carriers for them — the
  // phase-5 unified-inbox contract (`?deviceIds=d1` merges both
  // connections for the admin). The frontend sends scoped
  // `connection::device` keys, so no current caller depends on bare
  // selection of a dual-known device.
  const isUnrestricted = deviceAccessPairKeys(user).length === 0;
  const bareTargets = new Set<string>();
  for (const bareId of query.selectedBareDeviceIds) {
    const carriers = allowedScoped.filter((scoped) => scoped.device.id === bareId);
    if (carriers.length > 1 && !isUnrestricted) {
      const connections = [...new Set(carriers.map((scoped) => scoped.connectionId))];
      throw new GowaError(
        400,
        'DEVICE_CONNECTION_AMBIGUOUS',
        'حدد الاتصال لحساب واتساب هذا (بصيغة connection::device)',
        {connections},
      );
    }
    for (const carrier of carriers) {
      bareTargets.add(scopedDeviceKey(carrier.connectionId, bareId));
    }
  }

  const targetDevices =
    query.selectedDeviceSet.size > 0 || query.selectedBareDeviceIds.size > 0
      ? allowedScoped.filter(
          (scoped) =>
            query.selectedDeviceSet.has(scopedDeviceKey(scoped.connectionId, scoped.device.id)) ||
            bareTargets.has(scopedDeviceKey(scoped.connectionId, scoped.device.id)),
        )
      : allowedScoped;
  const targetDevicePairs = targetDevices.map((scoped) => ({
    connectionId: scoped.connectionId,
    deviceId: scoped.device.id,
  }));

  const skipRemoteScan =
    query.offset > 0 &&
    !query.isSearchMode &&
    !query.hasMedia &&
    (query.requestedTab === 'closed' ||
      query.requestedTab === 'me' ||
      query.requestedTab === 'open');

  let assignmentsMap: Map<string, ChatAssignmentInfo> = skipRemoteScan
    ? new Map()
    : listAssignmentsForDevices(targetDevicePairs);

  let allChats: RemoteUnifiedChat[] = [];
  let totalRemoteChats = 0;
  let anyDeviceHasMore = false;
  let partialResults = false;
  let deviceErrors: UnifiedChatListResults['device_errors'] = [];

  if (!skipRemoteScan) {
    const remote = await fetchRemoteChatsForDevices({targetDevices, aliases, query});
    allChats = remote.allChats;
    totalRemoteChats = remote.totalRemoteChats;
    anyDeviceHasMore = remote.anyDeviceHasMore;
    partialResults = remote.partial;
    deviceErrors = remote.deviceErrors;
    assignmentsMap = refreshAssignmentsAfterRemoteFetch(
      allChats,
      assignmentsMap,
      targetDevicePairs,
    );
  }

  const remoteByKey = new Map<string, RemoteUnifiedChat>();
  for (const chat of allChats) {
    remoteByKey.set(scopedChatKey(chat.connection_id, chat.device_id, chat.jid), chat);
  }

  const effectiveMeOwnerId = query.isSupervisor
    ? query.assignedFilterUserId !== undefined
      ? query.assignedFilterUserId
      : user.id
    : user.id;

  const tabCounts = computeUnifiedTabCounts({
    targetDeviceIds: targetDevicePairs,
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
    targetDeviceIds: targetDevicePairs,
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
    await runInitialUnreadCatchup({pagedChats, devices: targetDevices, user, wsBridge});
  }
  if (query.requestedTab !== 'closed' && pagedChats.length > 0) {
    await resolveMissingChatMessagePresence({pagedChats, devices: targetDevices, user});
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
    accounts: allowedScoped.map((scoped) => ({
      id: scoped.device.id,
      display_name: resolveAccountDisplayName(scoped.device, aliases, scoped.connectionId),
      phone_number: scoped.device.phone_number ?? null,
      state: scoped.device.state,
      connection_id: scoped.connectionId,
      connection_name: scoped.connectionName,
    })),
    device_errors: deviceErrors,
    connection_errors: connectionErrors,
    no_enabled_connections: false,
    partial_results: partialResults,
  };
}
