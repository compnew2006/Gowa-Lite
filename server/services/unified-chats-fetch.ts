import {getChatDeviceStatesMap, parseTimestampMs, type ChatDeviceState} from '../db.ts';
import {
  GowaError,
  gowaFetch,
  type GowaChatInfo,
  type GowaDevice,
  type GowaPagination,
} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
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
  is_pinned?: boolean;
  pinned_at_ms?: number;
  is_blocked?: boolean;
};

function applyChatDeviceStateToRemote(
  chat: GowaChatInfo,
  deviceId: string,
  displayName: string,
  deviceState: GowaDevice['state'],
  state: ChatDeviceState | undefined,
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
}): Promise<{chats: RemoteUnifiedChat[]; totalRemote: number; hasMore: boolean}> {
  const {dev, displayName, query, remoteFetchOffset, deviceStatesMap} = params;
  // Phase 3: every fetch for this device goes to its own connection.
  const connectionId = resolveRoutingConnectionId(dev.id);
  const chats: RemoteUnifiedChat[] = [];

  if (!query.isSearchMode) {
    const response = await gowaFetch<{data: GowaChatInfo[]; pagination: GowaPagination}>('/chats', {
      deviceId: dev.id,
      connectionId,
      query: {limit: query.limit, offset: remoteFetchOffset, has_media: query.hasMedia ? true : undefined},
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
        deviceStatesMap.get(`${dev.id}::${chat.jid}`),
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
    return {chats, totalRemote, hasMore};
  }

  const isPhoneSearch = /^\d{3,}$/.test(query.search);
  const fetchContactNames = async () => {
    const contacts = await gowaFetch<{data?: Array<{jid?: string; name?: string}>}>('/user/my/contacts', {
      deviceId: dev.id,
      connectionId,
      timeoutMs: 4_000,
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
          deviceStatesMap.get(`${dev.id}::${chat.jid}`),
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
      return {chats: visibleHits, totalRemote: visibleHits.length, hasMore: false};
    }
  }

  const byJid = new Map(directHits);
  const contactNameByJid = await (pendingContactNames ?? fetchContactNames());

  const PAGE_LIMIT = 100;
  const MAX_SCAN_CHATS = 1000;
  for (let scanOffset = 0; scanOffset < MAX_SCAN_CHATS; scanOffset += PAGE_LIMIT) {
    const page = await gowaFetch<{data: GowaChatInfo[]; pagination: GowaPagination}>('/chats', {
      deviceId: dev.id,
      connectionId,
      query: {limit: PAGE_LIMIT, offset: scanOffset, has_media: query.hasMedia ? true : undefined},
    });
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
  return {chats, totalRemote: chats.length, hasMore: false};
}

export async function fetchRemoteChatsForDevices(params: {
  targetDevices: GowaDevice[];
  aliases: Record<string, string>;
  query: ParsedUnifiedChatsQuery;
  deviceStatesMap?: Map<string, ChatDeviceState>;
}): Promise<{
  allChats: RemoteUnifiedChat[];
  totalRemoteChats: number;
  anyDeviceHasMore: boolean;
  deviceErrors: Array<{device_id: string; display_name: string; message: string}>;
}> {
  const {targetDevices, aliases, query} = params;
  const deviceStatesMap =
    params.deviceStatesMap ?? getChatDeviceStatesMap(targetDevices.map((d) => d.id));
  const allChats: RemoteUnifiedChat[] = [];
  const deviceErrors: Array<{device_id: string; display_name: string; message: string}> = [];
  let totalRemoteChats = 0;
  let anyDeviceHasMore = false;
  const remoteFetchOffset =
    query.requestedTab === 'closed' ||
    query.requestedTab === 'open' ||
    (query.requestedTab === 'me' && !query.hasMedia)
      ? 0
      : query.offset;

  await Promise.all(
    targetDevices.map(async (dev) => {
      const displayName = resolveAccountDisplayName(dev, aliases);
      if (dev.state !== 'logged_in' && dev.state !== 'connected') return;
      try {
        const res = await fetchSingleDeviceChats({
          dev,
          displayName,
          query,
          remoteFetchOffset,
          deviceStatesMap,
        });
        allChats.push(...res.chats);
        totalRemoteChats += res.totalRemote;
        if (res.hasMore) anyDeviceHasMore = true;
      } catch (err) {
        if (query.requestedTab !== 'closed') {
          const msg = err instanceof GowaError ? err.message : 'تعذر جلب المحادثات';
          deviceErrors.push({device_id: dev.id, display_name: displayName, message: msg});
        }
      }
    }),
  );

  return {allChats, totalRemoteChats, anyDeviceHasMore, deviceErrors};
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
