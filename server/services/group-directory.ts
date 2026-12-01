import {extractGowaArray} from '../../shared/gowa-payload.ts';
import {
  parseScopedDeviceKey,
  TRANSITIONAL_CONNECTION_ID,
  scopedChatKey,
  scopedDeviceKey,
} from '../../shared/gateway-identity.ts';
import {getAccountAliases, getGroupUnreadSummaryForUser, type PublicUser} from '../db.ts';
import {GowaError, gowaFetch, type GowaDevice} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import {listDevicesForAllConnections} from './connection-device-list.ts';
import {assertInboxDeviceAccess} from '../middleware/inbox-guard.ts';
import {filterAllowedDevices} from '../rbac.ts';
import {normalizeWhatsAppJid, resolveAccountDisplayName} from './chat-sync.ts';

export interface RawGowaGroup {
  JID: string;
  OwnerJID?: string;
  Name?: string;
  Topic?: string;
  IsLocked?: boolean;
  IsAnnounce?: boolean;
  IsEphemeral?: boolean;
  IsJoinApprovalRequired?: boolean;
  GroupCreated?: string;
  ParticipantCount?: number;
  participant_count?: number;
  Participants?: unknown[];
  participants?: unknown[];
}

export interface RawGowaNewsletter {
  id: string;
  state?: {type?: string};
  thread_metadata?: {
    creation_time?: string;
    invite?: string;
    name?: {text?: string; id?: string; update_time?: string};
    description?: {text?: string; id?: string; update_time?: string};
    subscribers_count?: number;
    verification?: string;
    picture?: {url?: string; direct_path?: string; id?: string; type?: string};
    preview?: {url?: string; direct_path?: string; id?: string; type?: string};
  };
  viewer_metadata?: {
    mute?: string;
    role?: string;
  };
}

export function resolveGroupMemberCount(group: Partial<RawGowaGroup>): number {
  const explicitCount = Number(group.ParticipantCount ?? group.participant_count ?? 0);
  const safeExplicit = Number.isFinite(explicitCount) && explicitCount > 0 ? explicitCount : 0;
  const upperLen = Array.isArray(group.Participants) ? group.Participants.length : 0;
  const lowerLen = Array.isArray(group.participants) ? group.participants.length : 0;
  return Math.max(safeExplicit, upperLen, lowerLen);
}

interface CachedGroupMeta {
  count: number;
  patch?: Partial<RawGowaGroup>;
  expiresAt: number;
}

const GROUP_META_TTL_MS = 60_000;
// Task 4.8 (R10): the cache was unbounded — one entry per enriched
// group, forever. Same cap as the media-resolve cache (500): a busy
// deployment holds a few hundred groups across devices, so 500 leaves
// headroom while bounding the map. Oldest entries are evicted first.
export const GROUP_META_MAX_ENTRIES = 500;
const groupMetaCache = new Map<string, CachedGroupMeta>();
const backgroundEnrichInflight = new Set<string>();

/** Task 4.8 (R10): remove every entry whose TTL already passed. Returns the count removed. */
export function purgeExpiredGroupMeta(nowMs: number = Date.now()): number {
  let purged = 0;
  for (const [key, entry] of groupMetaCache) {
    if (entry.expiresAt <= nowMs) {
      groupMetaCache.delete(key);
      purged += 1;
    }
  }
  return purged;
}

/**
 * Task 4.8 (R10): the single write path for the cache — purges expired
 * entries opportunistically, then evicts the oldest entries while the
 * map is at the cap. Test seam: tests drive the cap/expiry through it.
 */
export function writeGroupMetaCache(key: string, entry: CachedGroupMeta): void {
  purgeExpiredGroupMeta();
  if (groupMetaCache.has(key)) groupMetaCache.delete(key);
  while (groupMetaCache.size >= GROUP_META_MAX_ENTRIES) {
    const oldestKey = groupMetaCache.keys().next().value;
    if (!oldestKey) break;
    groupMetaCache.delete(oldestKey);
  }
  groupMetaCache.set(key, entry);
}

/** Task 4.8 (R10): test seam — current number of cached group entries. */
export function getGroupMetaCacheSize(): number {
  return groupMetaCache.size;
}

export function invalidateGroupMetaCache(deviceId: string, groupId?: string, connectionId: string = TRANSITIONAL_CONNECTION_ID): void {
  if (groupId) {
    groupMetaCache.delete(scopedChatKey(connectionId, deviceId, groupId));
    return;
  }
  const prefix = `${scopedDeviceKey(connectionId, deviceId)}::`;
  for (const key of groupMetaCache.keys()) {
    if (key.startsWith(prefix)) groupMetaCache.delete(key);
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const runners = Array.from({length: Math.min(limit, items.length)}, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

export function hydrateGroupsFromCache(
  deviceId: string,
  rawGroups: RawGowaGroup[],
  connectionId: string = TRANSITIONAL_CONNECTION_ID,
): {groups: RawGowaGroup[]; missing: RawGowaGroup[]} {
  const now = Date.now();
  const missing: RawGowaGroup[] = [];
  const groups = rawGroups.map((g) => {
    const directCount = resolveGroupMemberCount(g);
    if (directCount > 0) {
      return {...g, ParticipantCount: directCount};
    }
    const cached = groupMetaCache.get(scopedChatKey(connectionId, deviceId, g.JID));
    if (cached && cached.expiresAt > now) {
      return {
        ...g,
        ...cached.patch,
        ParticipantCount: cached.count,
      };
    }
    // Task 4.8 (R10): an expired entry is dead weight — drop it on
    // read so the map does not keep entries nobody will ever use.
    if (cached) groupMetaCache.delete(scopedChatKey(connectionId, deviceId, g.JID));
    missing.push(g);
    return {...g, ParticipantCount: 0};
  });
  return {groups, missing};
}

export function scheduleBackgroundGroupEnrichment(deviceId: string, missing: RawGowaGroup[], connectionId: string = TRANSITIONAL_CONNECTION_ID): void {
  const inflightKey = scopedDeviceKey(connectionId, deviceId);
  if (missing.length === 0 || backgroundEnrichInflight.has(inflightKey)) return;
  backgroundEnrichInflight.add(inflightKey);
  const batch = missing.slice(0, 30);
  void runWithConcurrency(batch, 3, async (g) => {
    // Phase 3: the caller normally passes the resolved connection; a
    // '' default resolves from the device so the enrichment reads the
    // same gateway the list came from — and the cache key below uses
    // the same resolved id as hydrateGroupsFromCache's reads.
    const routingConnectionId = connectionId || resolveRoutingConnectionId(deviceId);
    const cacheKey = scopedChatKey(routingConnectionId, deviceId, g.JID);
    try {
      const info = await gowaFetch<RawGowaGroup | null>('/group/info', {
        deviceId,
        connectionId: routingConnectionId,
        query: {group_id: g.JID},
        timeoutMs: 4_000,
      });
      let count = info ? resolveGroupMemberCount(info) : 0;
      if (count === 0) {
        const partRes = await gowaFetch<{participants?: unknown[]} | unknown[] | null>('/group/participants', {
          deviceId,
          connectionId: routingConnectionId,
          query: {group_id: g.JID},
          timeoutMs: 4_000,
        }).catch(() => null);
        count = extractGowaArray(partRes, 'participants').length;
      }
      writeGroupMetaCache(cacheKey, {
        count,
        patch: info
          ? {
              OwnerJID: info.OwnerJID ?? g.OwnerJID,
              Topic: info.Topic ?? g.Topic,
              IsLocked: info.IsLocked ?? g.IsLocked,
              IsAnnounce: info.IsAnnounce ?? g.IsAnnounce,
            }
          : undefined,
        expiresAt: Date.now() + GROUP_META_TTL_MS,
      });
    } catch {
      writeGroupMetaCache(cacheKey, {
        count: 0,
        expiresAt: Date.now() + 20_000,
      });
    }
  }).finally(() => {
    backgroundEnrichInflight.delete(inflightKey);
  });
}

/**
 * Task 2.1 (U2) — does a listed device match the directory filter? A
 * scoped `connection::device` key matches exactly that pair; a legacy
 * bare id matches only when it names exactly one listed device (a bare
 * id shared by two connections matches neither — the caller must pick
 * one, the same rule AccountMultiSelect applies client-side).
 */
export function matchesSelectedDevice(
  device: {id: string; connection_id?: string},
  selected: Set<string>,
  all: Array<{id: string; connection_id?: string}>,
): boolean {
  if (selected.has(scopedDeviceKey(device.connection_id ?? '', device.id))) return true;
  if (!selected.has(device.id)) return false;
  return all.filter((other) => other.id === device.id).length === 1;
}

export interface UnifiedDirectoryAccountRef {
  // Phase 1 (multi-gateway): the account is (connection_id, device_id).
  connection_id: string;
  device_id: string;
  device_display_name: string;
  device_state: GowaDevice['state'];
}

export type UnifiedDirectoryEntry =
  | {
      kind: 'group';
      connection_id: string;
      device_id: string;
      device_display_name: string;
      device_state: GowaDevice['state'];
      accounts?: UnifiedDirectoryAccountRef[];
      jid: string;
      name: string;
      participant_count: number;
      unread_count?: number;
      group: RawGowaGroup;
    }
  | {
      kind: 'newsletter';
      connection_id: string;
      device_id: string;
      device_display_name: string;
      device_state: GowaDevice['state'];
      accounts?: UnifiedDirectoryAccountRef[];
      jid: string;
      name: string;
      subscribers_count: number;
      live_active: boolean;
      newsletter: RawGowaNewsletter;
    };

export function normalizeDirectoryJid(rawJid: string): string {
  const normalized = normalizeWhatsAppJid(rawJid);
  return (normalized || rawJid.trim()).toLowerCase();
}

function isFallbackJidName(name: string, jid: string): boolean {
  const trimmed = name.trim().toLowerCase();
  return !trimmed || trimmed === jid.trim().toLowerCase();
}

export function deduplicateUnifiedDirectoryItems(
  rawItems: UnifiedDirectoryEntry[],
): UnifiedDirectoryEntry[] {
  const byKey = new Map<string, UnifiedDirectoryEntry>();

  for (const rawItem of rawItems) {
    const canonicalJid = normalizeDirectoryJid(rawItem.jid);
    if (!canonicalJid) continue;

    const dedupKey = `${rawItem.kind}::${canonicalJid}`;
    const incomingAccounts: UnifiedDirectoryAccountRef[] =
      rawItem.accounts && rawItem.accounts.length > 0
        ? rawItem.accounts
        : [
            {
              connection_id: rawItem.connection_id,
              device_id: rawItem.device_id,
              device_display_name: rawItem.device_display_name,
              device_state: rawItem.device_state,
            },
          ];

    const existing = byKey.get(dedupKey);
    if (!existing) {
      const uniqueAccounts = Array.from(
        new Map(incomingAccounts.map((acc) => [scopedDeviceKey(acc.connection_id, acc.device_id), acc])).values(),
      ).sort((a, b) => a.device_display_name.localeCompare(b.device_display_name, 'ar'));
      const primary = uniqueAccounts[0] ?? {
        connection_id: rawItem.connection_id,
        device_id: rawItem.device_id,
        device_display_name: rawItem.device_display_name,
        device_state: rawItem.device_state,
      };
      byKey.set(dedupKey, {
        ...rawItem,
        jid: canonicalJid,
        device_id: primary.device_id,
        device_display_name: primary.device_display_name,
        device_state: primary.device_state,
        accounts: uniqueAccounts,
      });
      continue;
    }

    const accountMap = new Map<string, UnifiedDirectoryAccountRef>();
    for (const acc of existing.accounts ?? []) {
      accountMap.set(scopedDeviceKey(acc.connection_id, acc.device_id), acc);
    }
    for (const acc of incomingAccounts) {
      if (!accountMap.has(scopedDeviceKey(acc.connection_id, acc.device_id))) {
        accountMap.set(scopedDeviceKey(acc.connection_id, acc.device_id), acc);
      }
    }
    const mergedAccounts = Array.from(accountMap.values()).sort((a, b) =>
      a.device_display_name.localeCompare(b.device_display_name, 'ar'),
    );
    const primary = mergedAccounts[0] ?? {
      connection_id: existing.connection_id,
      device_id: existing.device_id,
      device_display_name: existing.device_display_name,
      device_state: existing.device_state,
    };

    const existingHasRealName = !isFallbackJidName(existing.name, existing.jid);
    const incomingHasRealName = !isFallbackJidName(rawItem.name, canonicalJid);
    const mergedName =
      existingHasRealName || !incomingHasRealName ? existing.name : rawItem.name;

    if (existing.kind === 'group' && rawItem.kind === 'group') {
      const mergedCount = Math.max(existing.participant_count, rawItem.participant_count);
      const mergedUnread = (existing.unread_count ?? 0) + (rawItem.unread_count ?? 0);
      const preferIncomingGroup =
        (!existingHasRealName && incomingHasRealName) ||
        (!existing.group.Topic && Boolean(rawItem.group.Topic)) ||
        existing.participant_count < rawItem.participant_count;
      const baseGroup = preferIncomingGroup ? rawItem.group : existing.group;
      byKey.set(dedupKey, {
        ...existing,
        device_id: primary.device_id,
        device_display_name: primary.device_display_name,
        device_state: primary.device_state,
        accounts: mergedAccounts,
        name: mergedName,
        participant_count: mergedCount,
        unread_count: mergedUnread,
        group: {
          ...baseGroup,
          JID: baseGroup.JID || canonicalJid,
          Name: existingHasRealName ? existing.group.Name || mergedName : mergedName,
          Topic: existing.group.Topic || rawItem.group.Topic,
          ParticipantCount: mergedCount,
        },
      });
    } else if (existing.kind === 'newsletter' && rawItem.kind === 'newsletter') {
      const mergedSubs = Math.max(existing.subscribers_count, rawItem.subscribers_count);
      const preferIncomingNl =
        (!existingHasRealName && incomingHasRealName) ||
        existing.subscribers_count < rawItem.subscribers_count;
      byKey.set(dedupKey, {
        ...existing,
        device_id: primary.device_id,
        device_display_name: primary.device_display_name,
        device_state: primary.device_state,
        accounts: mergedAccounts,
        name: mergedName,
        subscribers_count: mergedSubs,
        live_active: existing.live_active || rawItem.live_active,
        newsletter: preferIncomingNl ? rawItem.newsletter : existing.newsletter,
      });
    }
  }

  return Array.from(byKey.values());
}

export interface UnifiedDirectoryResults {
  items: UnifiedDirectoryEntry[];
  groups_count: number;
  newsletters_count: number;
  total_unread: number;
  accounts: Array<{
    id: string;
    display_name: string;
    phone_number: string | null;
    state: GowaDevice['state'];
    connection_id?: string;
    connection_name?: string;
  }>;
  device_errors: Array<{device_id: string; display_name: string; message: string}>;
}

/**
 * Unified groups + channels directory (phase 3.4): the
 * `GET /api/unified/groups` handler body, moved out of the route file
 * behind the same response. Per-device fetches run in parallel with the
 * same 10s/6s timeouts; a failing device is reported in `device_errors`
 * instead of failing the whole directory.
 */
export async function listUnifiedDirectory(params: {
  user: PublicUser;
  filterDeviceIdsRaw: string;
}): Promise<UnifiedDirectoryResults> {
  const {user, filterDeviceIdsRaw} = params;
  const selectedDeviceSet = new Set<string>();
  if (filterDeviceIdsRaw) {
    for (const part of filterDeviceIdsRaw.split(',')) {
      const clean = part.trim();
      if (clean) selectedDeviceSet.add(clean);
    }
  }

  // Task 2.1 (U2): the filter carries scoped `connection::device` keys —
  // check RBAC on the pair at this call site, never on the whole key as
  // a bare device id (that 403s a restricted user holding exactly the
  // pair they asked for).
  for (const requestedId of selectedDeviceSet) {
    const parsed = parseScopedDeviceKey(requestedId);
    if (parsed) {
      assertInboxDeviceAccess(user, parsed.deviceId, parsed.connectionId);
    } else {
      assertInboxDeviceAccess(user, requestedId);
    }
  }
  const aliases = getAccountAliases();
  // Task 2.1 (U2): devices come from EVERY enabled connection (a down
  // one falls back to its cached devices), each tagged with the
  // connection it was listed from — the default connection alone hides
  // the other gateway's accounts and makes the filter compare against
  // ids that never match.
  const listing = await listDevicesForAllConnections({timeoutMs: 10_000});
  if (listing.perConnection.length === 0) {
    // No gateway at all (and no legacy URL): keep the old failure —
    // the page shows the setup notice instead of an empty list.
    throw new GowaError(503, 'GOWA_NOT_CONFIGURED', 'لم يتم إعداد عنوان خادم gowa بعد');
  }
  const connectionNames = new Map(
    listing.perConnection.map((pc) => [pc.connectionId, pc.connectionName]),
  );
  const devices = filterAllowedDevices(
    user,
    listing.perConnection.flatMap((pc) => pc.devices),
  );
  const deviceErrors: Array<{device_id: string; display_name: string; message: string}> =
    listing.connectionErrors.map((entry) => ({
      device_id: '',
      display_name: entry.connection_name,
      message: entry.message,
    }));
  const targetDevices =
    selectedDeviceSet.size > 0
      ? devices.filter((d) => matchesSelectedDevice(d, selectedDeviceSet, devices))
      : devices;

  const rawItems: UnifiedDirectoryEntry[] = [];

  await Promise.all(
    targetDevices.map(async (dev) => {
      const displayName = resolveAccountDisplayName(dev, aliases);
      if (dev.state !== 'logged_in' && dev.state !== 'connected') {
        return;
      }

      // Task 2.1 (U2): this device was listed from `dev.connection_id` —
      // fetch its groups from that same gateway. Re-resolving by bare id
      // is ambiguous when the id exists on two connections (400) and
      // would drop the group with a device error instead of showing it.
      const deviceConnectionId = dev.connection_id ?? '';

      const [groupsResult, newslettersResult, liveUpdatesResult] = await Promise.all([
        gowaFetch<unknown>('/user/my/groups', {
          deviceId: dev.id,
          connectionId: deviceConnectionId,
          timeoutMs: 10_000,
        })
          .then((res) => ({ok: true as const, data: extractGowaArray<RawGowaGroup>(res, 'groups', 'data')}))
          .catch((err) => ({ok: false as const, err})),
        gowaFetch<unknown>('/user/my/newsletters', {
          deviceId: dev.id,
          connectionId: deviceConnectionId,
          timeoutMs: 10_000,
        })
          .then((res) => ({
            ok: true as const,
            data: extractGowaArray<RawGowaNewsletter>(res, 'newsletters', 'data'),
          }))
          .catch((err) => ({ok: false as const, err})),
        gowaFetch<unknown>('/newsletter/live-updates', {
          deviceId: dev.id,
          connectionId: deviceConnectionId,
          timeoutMs: 6_000,
        })
          .then((res) => extractGowaArray<{jid: string}>(res, 'data'))
          .catch(() => [] as Array<{jid: string}>),
      ]);

      if (!groupsResult.ok) {
        const msg =
          groupsResult.err instanceof GowaError
            ? groupsResult.err.message
            : 'تعذر جلب المجموعات';
        deviceErrors.push({
          device_id: dev.id,
          display_name: displayName,
          message: msg,
        });
      } else {
        const {groups: cachedGroups, missing} = hydrateGroupsFromCache(
          dev.id,
          groupsResult.data,
          deviceConnectionId,
        );
        scheduleBackgroundGroupEnrichment(dev.id, missing, deviceConnectionId);
        for (const g of cachedGroups) {
          if (!g?.JID) continue;
          const memberCount = resolveGroupMemberCount(g);
          rawItems.push({
            kind: 'group',
            connection_id: deviceConnectionId,
            device_id: dev.id,
            device_display_name: displayName,
            device_state: dev.state,
            jid: g.JID,
            name: g.Name?.trim() || g.JID,
            participant_count: memberCount,
            group: {...g, ParticipantCount: memberCount},
          });
        }
      }

      if (!newslettersResult.ok) {
        if (groupsResult.ok) {
          const msg =
            newslettersResult.err instanceof GowaError
              ? newslettersResult.err.message
              : 'تعذر جلب القنوات';
          deviceErrors.push({
            device_id: dev.id,
            display_name: displayName,
            message: msg,
          });
        }
      } else {
        const liveSet = new Set(liveUpdatesResult.map((l) => l.jid));
        for (const nl of newslettersResult.data) {
          if (!nl?.id) continue;
          const subs = nl.thread_metadata?.subscribers_count ?? 0;
          rawItems.push({
            kind: 'newsletter',
            connection_id: deviceConnectionId,
            device_id: dev.id,
            device_display_name: displayName,
            device_state: dev.state,
            jid: nl.id,
            name: nl.thread_metadata?.name?.text?.trim() || nl.id,
            subscribers_count: subs,
            live_active: liveSet.has(nl.id),
            newsletter: nl,
          });
        }
      }
    }),
  );

  // Task 2.1 (U2): scope the unread summary to the same pairs the
  // directory was filtered to, so a group on B never borrows A's counts.
  const unreadSummary = getGroupUnreadSummaryForUser(
    user,
    targetDevices.map((d) => ({connectionId: d.connection_id ?? '', deviceId: d.id})),
  );
  for (const item of rawItems) {
    if (item.kind === 'group') {
      const canonicalJid = normalizeDirectoryJid(item.jid);
      // byKey is keyed by the row's OWN scoped triple: try the item's
      // routing connection first, then the transitional '' scope where
      // every legacy writer still stamps its rows.
      item.unread_count =
        unreadSummary.byKey.get(
          scopedChatKey(item.connection_id ?? '', item.device_id, canonicalJid),
        ) ??
        unreadSummary.byKey.get(scopedChatKey('', item.device_id, canonicalJid)) ??
        unreadSummary.byKey.get(
          scopedChatKey(item.connection_id ?? '', item.device_id, item.jid),
        ) ??
        unreadSummary.byKey.get(scopedChatKey('', item.device_id, item.jid)) ??
        0;
    }
  }

  const items = deduplicateUnifiedDirectoryItems(rawItems);
  items.sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  const groupsCount = items.filter((item) => item.kind === 'group').length;
  const newslettersCount = items.filter((item) => item.kind === 'newsletter').length;

  return {
    items,
    groups_count: groupsCount,
    newsletters_count: newslettersCount,
    total_unread: unreadSummary.totalUnread,
    accounts: devices.map((d) => ({
      id: d.id,
      display_name: resolveAccountDisplayName(d, aliases),
      phone_number: d.phone_number ?? null,
      state: d.state,
      // Task 2.1 (U2): the client builds scoped `connection::device`
      // filter keys from these — without them the same device id on two
      // connections collapses into one indistinguishable account.
      connection_id: d.connection_id ?? '',
      connection_name: connectionNames.get(d.connection_id ?? ''),
    })),
    device_errors: deviceErrors,
  };
}
