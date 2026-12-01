import {getChatDeviceStatesMap, parseTimestampMs, type ChatDeviceState} from '../db.ts';
import {
  GowaError,
  gowaFetch,
  type GowaChatInfo,
  type GowaDevice,
  type GowaPagination,
} from '../gowa-client.ts';
import {scopedChatKey} from '../../shared/gateway-identity.ts';
import {getConnectionDisplayName, resolveRoutingConnectionId} from './gateway-binding.ts';
import {
  isExcludedFromUnifiedChats,
  matchesUnifiedChatSearch,
  resolveAccountDisplayName,
} from './chat-sync.ts';
import type {ParsedUnifiedChatsQuery} from './unified-chats-query.ts';

export type RemoteUnifiedChat = GowaChatInfo & {
  device_id: string;
  device_display_name: string;
  device_state: GowaDevice['state'];
  /** Phase 5: the connection this chat came from ('' = legacy single-gateway). */
  connection_id: string;
  connection_name: string;
  is_pinned?: boolean;
  pinned_at_ms?: number;
  is_blocked?: boolean;
};

/**
 * Task 4.1 (R2) — total deadline for one unified-chats fetch, across all
 * devices and all scan pages. The frontend gives up after 30 s
 * (`src/lib/http.ts`), so a search that scans 1000 chats at 15 s a page
 * (~150 s) would keep pounding the gateway long after the user gave up.
 * The default 20 s stays under the UI timeout; tests override it with
 * `UNIFIED_CHATS_TOTAL_TIMEOUT_MS` (or the `totalTimeoutMs` option).
 */
export const UNIFIED_CHATS_TOTAL_TIMEOUT_MS = 20_000;

export function resolveUnifiedChatsTotalTimeoutMs(): number {
  const raw = Number(process.env.UNIFIED_CHATS_TOTAL_TIMEOUT_MS ?? '');
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : UNIFIED_CHATS_TOTAL_TIMEOUT_MS;
}

/** A device bound to the connection it was listed from — the inbox's fetch unit. */
export interface ScopedDevice {
  device: GowaDevice;
  connectionId: string;
  connectionName: string;
}

/** A fetch target: scoped (the inbox path) or a bare device (legacy callers resolve it). */
export type FetchTargetDevice = GowaDevice | ScopedDevice;

function isScopedDevice(target: FetchTargetDevice): target is ScopedDevice {
  return 'device' in target && 'connectionId' in target;
}

function normalizeTarget(target: FetchTargetDevice): ScopedDevice {
  if (isScopedDevice(target)) return target;
  const connectionId = resolveRoutingConnectionId(target.id);
  return {device: target, connectionId, connectionName: getConnectionDisplayName(connectionId)};
}

function applyChatDeviceStateToRemote(
  chat: GowaChatInfo,
  deviceId: string,
  displayName: string,
  deviceState: GowaDevice['state'],
  state: ChatDeviceState | undefined,
  connectionId: string,
  connectionName: string,
): RemoteUnifiedChat | null {
  if (state && state.deleted_before_ms > 0) {
    const lastMs = parseTimestampMs(chat.last_message_time);
    if (lastMs <= state.deleted_before_ms) {
      return null;
    }
  }
  const effectiveArchived =
    state?.archived_override !== null && state?.archived_override !== undefined
      ? state.archived_override
      : Boolean(chat.archived);
  return {
    ...chat,
    archived: effectiveArchived,
    device_id: deviceId,
    device_display_name: displayName,
    device_state: deviceState,
    connection_id: connectionId,
    connection_name: connectionName,
    is_pinned: Boolean(state?.is_pinned),
    pinned_at_ms: state?.pinned_at_ms ?? 0,
    is_blocked: Boolean(state?.is_blocked),
  };
}

async function fetchSingleDeviceChats(params: {
  dev: GowaDevice;
  displayName: string;
  query: ParsedUnifiedChatsQuery;
  remoteFetchOffset: number;
  deviceStatesMap: Map<string, ChatDeviceState>;
  connectionId: string;
  connectionName: string;
  /** Task 4.1 (R2): shared wall-clock deadline for this whole list call. */
  deadlineMs: number;
}): Promise<{chats: RemoteUnifiedChat[]; totalRemote: number; hasMore: boolean; partial: boolean}> {
  const {dev, displayName, query, remoteFetchOffset, deviceStatesMap, connectionId, connectionName, deadlineMs} = params;
  // Task 4.1 (R2): every gateway call below is capped by the time left
  // on the shared deadline, so no single page can outlive the list call.
  const remainingMs = (): number => deadlineMs - Date.now();
  // Chats fetched so far are returned even when the scan stops early —
  // the caller flags them `partial` instead of failing the whole list.
  let partial = false;
  // Phase 5: the connection is fixed by the caller (the inbox lists each
  // device per connection) — never re-resolved here, or a device known on
  // two connections would throw DEVICE_CONNECTION_AMBIGUOUS.
  const chats: RemoteUnifiedChat[] = [];

  if (!query.isSearchMode) {
    const response = await gowaFetch<{data: GowaChatInfo[]; pagination: GowaPagination}>('/chats', {
      deviceId: dev.id,
      connectionId,
      query: {limit: query.limit, offset: remoteFetchOffset, has_media: query.hasMedia ? true : undefined},
      timeoutMs: Math.max(1, remainingMs()),
    });
    const items = response?.data ?? [];
    let excludedSkipped = 0;
    for (const chat of items) {
      if (isExcludedFromUnifiedChats(chat.jid)) {
        excludedSkipped += 1;
        continue;
      }
      const mapped = applyChatDeviceStateToRemote(
        chat,
        dev.id,
        displayName,
        dev.state,
        deviceStatesMap.get(scopedChatKey(connectionId, dev.id, chat.jid)),
        connectionId,
        connectionName,
      );
      if (!mapped) {
        excludedSkipped += 1;
        continue;
      }
      chats.push(mapped);
    }
    const rawTotal = response?.pagination?.total ?? 0;
    const totalRemote = rawTotal > 0 ? Math.max(chats.length, rawTotal - excludedSkipped) : chats.length;
    const hasMore =
      rawTotal > 0 ? remoteFetchOffset + items.length < rawTotal : items.length >= query.limit;
    return {chats, totalRemote, hasMore, partial};
  }

  const isPhoneSearch = /^\d{3,}$/.test(query.search);
  const fetchContactNames = async () => {
    const contacts = await gowaFetch<{data?: Array<{jid?: string; name?: string}>}>('/user/my/contacts', {
      deviceId: dev.id,
      connectionId,
      timeoutMs: Math.min(4_000, Math.max(1, remainingMs())),
    }).catch(() => null);
    const names = new Map<string, string>();
    for (const {jid, name} of contacts?.data ?? []) {
      if (jid && name) names.set(jid, name);
    }
    return names;
  };
  const pendingContactNames = isPhoneSearch ? null : fetchContactNames();
  const directSearchRes = query.search
    ? await gowaFetch<{data: GowaChatInfo[]; pagination: GowaPagination}>('/chats', {
        deviceId: dev.id,
        connectionId,
        query: {limit: 100, offset: 0, search: query.search, has_media: query.hasMedia ? true : undefined},
        timeoutMs: Math.max(1, remainingMs()),
      }).catch(() => null)
    : null;

  const directHits = new Map((directSearchRes?.data ?? []).map((chat) => [chat.jid, chat]));
  const mapVisibleChat = (chat: GowaChatInfo, contactName?: string) =>
    isExcludedFromUnifiedChats(chat.jid)
      ? null
      : applyChatDeviceStateToRemote(
          {...chat, name: chat.name?.trim() || contactName || chat.name},
          dev.id,
          displayName,
          dev.state,
          deviceStatesMap.get(scopedChatKey(connectionId, dev.id, chat.jid)),
          connectionId,
          connectionName,
        );

  if (isPhoneSearch) {
    const visibleHits = [...directHits.values()].map((chat) => mapVisibleChat(chat)).filter((chat) => chat !== null);
    if (visibleHits.length > 0) {
      if (visibleHits.some((chat) => !chat.name?.trim())) {
        const names = await fetchContactNames();
        for (const chat of visibleHits) {
          chat.name = chat.name?.trim() || names.get(chat.jid) || chat.name;
        }
      }
      return {chats: visibleHits, totalRemote: visibleHits.length, hasMore: false, partial};
    }
  }

  const byJid = new Map(directHits);
  const contactNameByJid = await (pendingContactNames ?? fetchContactNames());

  const PAGE_LIMIT = 100;
  const MAX_SCAN_CHATS = 1000;
  for (let scanOffset = 0; scanOffset < MAX_SCAN_CHATS; scanOffset += PAGE_LIMIT) {
    // Task 4.1 (R2): stop the scan when the shared deadline is spent —
    // return what was collected so far, flagged partial, and never start
    // another page after the caller has given up.
    if (remainingMs() <= 0) {
      partial = true;
      break;
    }
    let page: {data: GowaChatInfo[]; pagination: GowaPagination} | null = null;
    try {
      page = await gowaFetch<{data: GowaChatInfo[]; pagination: GowaPagination}>('/chats', {
        deviceId: dev.id,
        connectionId,
        query: {limit: PAGE_LIMIT, offset: scanOffset, has_media: query.hasMedia ? true : undefined},
        timeoutMs: Math.max(1, remainingMs()),
      });
    } catch (err) {
      // A page that timed out against the shared deadline ends the scan
      // with partial results; any other page failure keeps the old
      // behaviour (the whole device fetch fails into device_errors).
      if (err instanceof GowaError && err.timedOut) {
        partial = true;
        break;
      }
      throw err;
    }
    const items = page?.data ?? [];
    for (const chat of items) {
      if (!byJid.has(chat.jid)) byJid.set(chat.jid, chat);
    }
    const total = page?.pagination?.total ?? 0;
    if (items.length < PAGE_LIMIT || (total > 0 && scanOffset + items.length >= total)) break;
  }

  for (const chat of byJid.values()) {
    const contactName = contactNameByJid.get(chat.jid);
    if (
      directHits.has(chat.jid) ||
      matchesUnifiedChatSearch(chat, displayName, query.rawSearch, contactName)
    ) {
      const mapped = mapVisibleChat(chat, contactName);
      if (mapped) chats.push(mapped);
    }
  }
  return {chats, totalRemote: chats.length, hasMore: false, partial};
}

export async function fetchRemoteChatsForDevices(params: {
  targetDevices: FetchTargetDevice[];
  aliases: Record<string, string>;
  query: ParsedUnifiedChatsQuery;
  deviceStatesMap?: Map<string, ChatDeviceState>;
  /** Task 4.1 (R2): test override for the total deadline (ms). Defaults to resolveUnifiedChatsTotalTimeoutMs(). */
  totalTimeoutMs?: number;
}): Promise<{
  allChats: RemoteUnifiedChat[];
  totalRemoteChats: number;
  anyDeviceHasMore: boolean;
  /** Task 4.1 (R2): true when the scan stopped early on the deadline — the chats are only a prefix. */
  partial: boolean;
  deviceErrors: Array<{
    device_id: string;
    display_name: string;
    message: string;
    connection_id: string;
    connection_name: string;
  }>;
}> {
  const {targetDevices, aliases, query} = params;
  const scopedTargets = targetDevices.map(normalizeTarget);
  const deviceStatesMap =
    params.deviceStatesMap ??
    getChatDeviceStatesMap(
      scopedTargets.map((t) => ({connectionId: t.connectionId, deviceId: t.device.id})),
    );
  const allChats: RemoteUnifiedChat[] = [];
  const deviceErrors: Array<{
    device_id: string;
    display_name: string;
    message: string;
    connection_id: string;
    connection_name: string;
  }> = [];
  let totalRemoteChats = 0;
  let anyDeviceHasMore = false;
  let partial = false;
  // Task 4.1 (R2): ONE wall-clock deadline for the whole list call,
  // shared by every device fetch — the slowest device no longer decides
  // how long the request lives.
  const deadlineMs = Date.now() + (params.totalTimeoutMs ?? resolveUnifiedChatsTotalTimeoutMs());
  const remoteFetchOffset =
    query.requestedTab === 'closed' ||
    query.requestedTab === 'open' ||
    (query.requestedTab === 'me' && !query.hasMedia)
      ? 0
      : query.offset;

  await Promise.all(
    scopedTargets.map(async ({device: dev, connectionId, connectionName}) => {
      const displayName = resolveAccountDisplayName(dev, aliases, connectionId);
      if (dev.state !== 'logged_in' && dev.state !== 'connected') return;
      try {
        const res = await fetchSingleDeviceChats({
          dev,
          displayName,
          query,
          remoteFetchOffset,
          deviceStatesMap,
          connectionId,
          connectionName,
          deadlineMs,
        });
        allChats.push(...res.chats);
        totalRemoteChats += res.totalRemote;
        if (res.hasMore) anyDeviceHasMore = true;
        if (res.partial) partial = true;
      } catch (err) {
        if (query.requestedTab !== 'closed') {
          const msg = err instanceof GowaError ? err.message : 'تعذر جلب المحادثات';
          deviceErrors.push({
            device_id: dev.id,
            display_name: displayName,
            message: msg,
            connection_id: connectionId,
            connection_name: connectionName,
          });
        }
      }
    }),
  );

  return {allChats, totalRemoteChats, anyDeviceHasMore, partial, deviceErrors};
}

export function sortChatsDesc(list: RemoteUnifiedChat[]): void {
  list.sort((a, b) => {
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
}
