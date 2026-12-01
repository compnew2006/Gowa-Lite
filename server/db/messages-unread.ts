/**
 * Per-user unread counts, group unread and read/unread marks.
 *
 * Split from `server/db/messages-read-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `messages-read-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { type SQLInputValue } from 'node:sqlite';
import { type PublicUser } from './auth-repo.ts';
import { db, parseTimestampMs, queryAll, queryOne } from './connection.ts';
import { scopedChatKey } from '../../shared/gateway-identity.ts';
import {
  isScopedChatRefList,
  normalizeScopedDeviceRefs,
  scopedChatTripleParams,
  scopedDevicePairParams,
  type ScopedChatRef,
  type ScopedDeviceRef,
} from './scoped-read.ts';

export function getUnreadCountsForUser(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  chats: ScopedChatRef[],
): Map<string, number> {
  if (chats.length === 0) return new Map<string, number>();
  return isScopedChatRefList(chats)
    ? countUnreadScoped(user, chats)
    : countUnreadBare(user, chats);
}

// Phase 5 (multi-gateway): scoped keys match the exact triples plus the
// transitional ('', device, chat) triples (see scoped-read.ts). The two
// scopes are disjoint row sets, so a requested key's count is the SUM
// of its exact-scope rows and the transitional rows of the same
// (device, chat) — '' messages are unscoped and belong to every
// connection carrying that chat.
//
// Scoped branch of getUnreadCountsForUser (phase 5, task 5.4).
function countUnreadScoped(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  chats: ScopedChatRef[],
): Map<string, number> {
  const result = new Map<string, number>();
  const triple = scopedChatTripleParams(chats);
  if (!triple) return result;
  const userCreatedAtMs = parseTimestampMs(user.created_at);
  const queryParams: SQLInputValue[] = [
    user.id,
    ...triple.params,
    userCreatedAtMs,
    userCreatedAtMs,
  ];
  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    unread_count: number;
  }>(
    `SELECT m.connection_id,
            m.device_id,
            m.chat_jid,
            COUNT(*) AS unread_count
     FROM cached_messages m
     LEFT JOIN user_chat_read_states r
       ON r.user_id = ?
      AND r.connection_id = m.connection_id
      AND r.device_id = m.device_id
      AND r.chat_jid = m.chat_jid
     WHERE m.is_from_me = 0
       AND m.is_revoked = 0
       AND m.is_unread_candidate = 1
       AND (m.connection_id, m.device_id, m.chat_jid) IN (${triple.placeholders})
       AND m.seq > COALESCE(r.last_read_seq, 0)
       AND (
         r.last_read_seq IS NOT NULL
         OR ? <= 0
         OR m.cached_at >= ?
       )
     GROUP BY m.connection_id, m.device_id, m.chat_jid`,
    ...queryParams,
  );
  const requestedKeys = new Set(
    chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
  );
  const addCount = (key: string, count: number): void => {
    if (count > 0 && requestedKeys.has(key)) {
      result.set(key, (result.get(key) ?? 0) + Number(count));
    }
  };
  for (const row of rows) {
    if (row.connection_id) {
      addCount(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row.unread_count);
      continue;
    }
    for (const chat of chats) {
      if (chat.device_id === row.device_id && chat.chat_jid === row.chat_jid) {
        addCount(scopedChatKey(chat.connection_id ?? '', chat.device_id, chat.chat_jid), row.unread_count);
      }
    }
  }

  const manualPairs = scopedDevicePairParamsForChats(chats);
  const manualUnreadRows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
  }>(
    `SELECT connection_id, device_id, chat_jid
     FROM user_chat_read_states
     WHERE user_id = ?
       AND manual_unread = 1
       AND (connection_id, device_id) IN (${manualPairs.placeholders})`,
    user.id,
    ...manualPairs.params,
  );
  for (const row of manualUnreadRows) {
    if (row.connection_id) {
      const key = scopedChatKey(row.connection_id, row.device_id, row.chat_jid);
      if (requestedKeys.has(key)) result.set(key, Math.max(1, result.get(key) ?? 0));
      continue;
    }
    for (const chat of chats) {
      if (chat.device_id === row.device_id && chat.chat_jid === row.chat_jid) {
        const key = scopedChatKey(chat.connection_id ?? '', chat.device_id, chat.chat_jid);
        if (requestedKeys.has(key)) result.set(key, Math.max(1, result.get(key) ?? 0));
      }
    }
  }
  return result;
}

// Bare branch of getUnreadCountsForUser (phase 5, task 5.4).
function countUnreadBare(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  chats: ScopedChatRef[],
): Map<string, number> {
  const result = new Map<string, number>();
  const uniqueDeviceIds = Array.from(new Set(chats.map((c) => c.device_id).filter(Boolean)));
  const uniqueChatJids = Array.from(new Set(chats.map((c) => c.chat_jid).filter(Boolean)));
  if (uniqueDeviceIds.length === 0 || uniqueChatJids.length === 0) return result;

  const userCreatedAtMs = parseTimestampMs(user.created_at);
  const devicePlaceholders = uniqueDeviceIds.map(() => '?').join(', ');
  const useJidFilter = uniqueChatJids.length <= 500;
  const jidClause = useJidFilter
    ? `AND m.chat_jid IN (${uniqueChatJids.map(() => '?').join(', ')})`
    : '';
  const queryParams: SQLInputValue[] = [
    user.id,
    ...uniqueDeviceIds,
    ...(useJidFilter ? uniqueChatJids : []),
    userCreatedAtMs,
    userCreatedAtMs,
  ];

  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    unread_count: number;
  }>(
    `SELECT m.connection_id,
            m.device_id,
            m.chat_jid,
            COUNT(*) AS unread_count
     FROM cached_messages m
     LEFT JOIN user_chat_read_states r
       ON r.user_id = ?
      AND r.connection_id = m.connection_id
      AND r.device_id = m.device_id
      AND r.chat_jid = m.chat_jid
     WHERE m.is_from_me = 0
       AND m.is_revoked = 0
       AND m.is_unread_candidate = 1
       AND m.device_id IN (${devicePlaceholders})
       ${jidClause}
       AND m.seq > COALESCE(r.last_read_seq, 0)
       AND (
         r.last_read_seq IS NOT NULL
         OR ? <= 0
         OR m.cached_at >= ?
       )
     GROUP BY m.connection_id, m.device_id, m.chat_jid`,
    ...queryParams,
  );

  // Bare callers pass no connection: rows are still keyed by their OWN
  // scoped triple (see lifecycle-repo.getChatLifecycleMap) — never by the
  // bare pair — and the read-state join is connection-scoped, so a
  // read on one connection never suppresses another's unread count.
  const requestedKeys = new Set(
    chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
  );
  for (const row of rows) {
    const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
    if (requestedKeys.has(key) && row.unread_count > 0) {
      result.set(key, Number(row.unread_count));
    }
  }

  const manualUnreadRows = queryAll<{connection_id: string; device_id: string; chat_jid: string}>(
    `SELECT connection_id, device_id, chat_jid
     FROM user_chat_read_states
     WHERE user_id = ?
       AND manual_unread = 1
       AND device_id IN (${devicePlaceholders})`,
    user.id,
    ...uniqueDeviceIds,
  );
  for (const row of manualUnreadRows) {
    const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
    if (requestedKeys.has(key)) {
      result.set(key, Math.max(1, result.get(key) ?? 0));
    }
  }

  return result;
}


/** `(connection_id, device_id)` pairs (exact + '' fallback) for a scoped chat list. */
function scopedDevicePairParamsForChats(chats: ScopedChatRef[]): {placeholders: string; params: string[]} {
  const pairs = chats.map((c) => ({connectionId: c.connection_id ?? '', deviceId: c.device_id}));
  return scopedDevicePairParams(pairs) ?? {placeholders: '(?, ?)', params: ['', '']};
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — SQL, keys
 * and totals unchanged) or scoped (connection, device) pairs. In scoped
 * mode the message rows match the exact pairs plus the transitional ('',
 * device) pairs, the read-state join is connection-scoped, and `byKey`
 * is keyed `connection::device::chat` (transitional rows union into every
 * requested connection of that device, as in getUnreadCountsForUser).
 * `totalUnread` still counts each message row once.
 */
export function getGroupUnreadSummaryForUser(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  deviceIds?: string[] | ScopedDeviceRef[],
): {totalUnread: number; byKey: Map<string, number>} {
  const byKey = new Map<string, number>();
  const {scoped, pairs} = deviceIds
    ? normalizeScopedDeviceRefs(deviceIds)
    : {scoped: false, pairs: [] as ScopedDeviceRef[]};
  if (deviceIds && pairs.length === 0) {
    return {totalUnread: 0, byKey};
  }

  const userCreatedAtMs = parseTimestampMs(user.created_at);
  const deviceParams: SQLInputValue[] = [];
  let deviceClause = '';
  let joinConnection = '';
  let groupBy = 'm.device_id, m.chat_jid';
  if (deviceIds && scoped) {
    const triple = scopedDevicePairParams(pairs);
    if (!triple) return {totalUnread: 0, byKey};
    deviceClause = `AND (m.connection_id, m.device_id) IN (${triple.placeholders})`;
    deviceParams.push(...triple.params);
    joinConnection = 'AND r.connection_id = m.connection_id';
    groupBy = 'm.connection_id, m.device_id, m.chat_jid';
  } else if (deviceIds) {
    const cleanDeviceIds = pairs.map((p) => p.deviceId);
    deviceClause = `AND m.device_id IN (${cleanDeviceIds.map(() => '?').join(', ')})`;
    deviceParams.push(...cleanDeviceIds);
  }
  const queryParams: SQLInputValue[] = [
    user.id,
    ...deviceParams,
    userCreatedAtMs,
    userCreatedAtMs,
  ];
  // The read-state join and the grouping are connection-scoped in BOTH
  // modes: a read on one connection never suppresses another's unread
  // count, and byKey is keyed by the row's OWN scoped triple (see
  // lifecycle-repo.getChatLifecycleMap) — never by the bare pair.
  if (!deviceIds || !scoped) {
    joinConnection = 'AND r.connection_id = m.connection_id';
    groupBy = 'm.connection_id, m.device_id, m.chat_jid';
  }

  const rows = queryAll<{
    connection_id?: string;
    device_id: string;
    chat_jid: string;
    unread_count: number;
  }>(
    `SELECT m.connection_id,
            m.device_id,
            m.chat_jid,
            COUNT(*) AS unread_count
     FROM cached_messages m
     LEFT JOIN user_chat_read_states r
       ON r.user_id = ?
      AND r.device_id = m.device_id
      AND r.chat_jid = m.chat_jid
      ${joinConnection}
     WHERE m.is_from_me = 0
       AND m.is_revoked = 0
       AND m.is_unread_candidate = 1
       AND LOWER(m.chat_jid) LIKE '%@g.us'
       ${deviceClause}
       AND m.seq > COALESCE(r.last_read_seq, 0)
       AND (
         r.last_read_seq IS NOT NULL
         OR ? <= 0
         OR m.cached_at >= ?
       )
     GROUP BY ${groupBy}`,
    ...queryParams,
  );

  let totalUnread = 0;
  if (deviceIds && scoped) {
    const transitionalCounted = new Set<string>();
    for (const row of rows) {
      const count = Number(row.unread_count) || 0;
      if (count <= 0) continue;
      if (row.connection_id) {
        const key = scopedChatKey(row.connection_id, row.device_id, row.chat_jid);
        byKey.set(key, (byKey.get(key) ?? 0) + count);
        totalUnread += count;
        continue;
      }
      const bare = `${row.device_id}::${row.chat_jid}`;
      for (const pair of pairs) {
        if (pair.deviceId !== row.device_id) continue;
        const key = scopedChatKey(pair.connectionId, row.device_id, row.chat_jid);
        byKey.set(key, (byKey.get(key) ?? 0) + count);
      }
      if (!transitionalCounted.has(bare)) {
        transitionalCounted.add(bare);
        totalUnread += count;
      }
    }
    return {totalUnread, byKey};
  }

  for (const row of rows) {
    const count = Number(row.unread_count) || 0;
    if (count > 0) {
      byKey.set(scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid), count);
      totalUnread += count;
    }
  }

  return {totalUnread, byKey};
}

export function markChatReadForUser(userId: number, deviceId: string, chatJid: string, connectionId = ''): number {
  const globalMaxRow = queryOne<{max_seq: number | null}>(
    'SELECT MAX(seq) AS max_seq FROM cached_messages',
  );
  const targetSeq = Math.max(0, globalMaxRow?.max_seq ?? 0);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  db.prepare(`
    INSERT INTO user_chat_read_states (connection_id, user_id, device_id, chat_jid, last_read_seq, last_read_at, manual_unread, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(connection_id, user_id, device_id, chat_jid) DO UPDATE SET
      last_read_seq = MAX(user_chat_read_states.last_read_seq, excluded.last_read_seq),
      last_read_at = excluded.last_read_at,
      manual_unread = 0,
      updated_at = excluded.updated_at
  `).run(connectionId, userId, deviceId, chatJid, targetSeq, nowIso, nowMs);

  return targetSeq;
}

export function markChatUnreadForUser(userId: number, deviceId: string, chatJid: string, connectionId = ''): void {
  const nowMs = Date.now();
  db.prepare(`
    INSERT INTO user_chat_read_states (connection_id, user_id, device_id, chat_jid, last_read_seq, last_read_at, manual_unread, updated_at)
    VALUES (?, ?, ?, ?, 0, '', 1, ?)
    ON CONFLICT(connection_id, user_id, device_id, chat_jid) DO UPDATE SET
      manual_unread = 1,
      updated_at = excluded.updated_at
  `).run(connectionId, userId, deviceId, chatJid, nowMs);
}
