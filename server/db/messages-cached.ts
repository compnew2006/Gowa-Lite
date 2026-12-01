/**
 * Cached customer messages and presence maps.
 *
 * Split from `server/db/messages-read-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `messages-read-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { type SQLInputValue } from 'node:sqlite';
import { queryAll } from './connection.ts';
import { scopedChatKey } from '../../shared/gateway-identity.ts';
import { isScopedChatRefList, scopedChatTripleParams, type ScopedChatRef } from './scoped-read.ts';

export interface CachedCustomerMessageRow {
  id: string;
  content: string;
  media_type: string;
  timestamp_ms: number;
  context_metadata: string;
  sender_display_name: string;
}

/**
 * Reopen evaluation needs the whole row, not just MAX(timestamp_ms):
 * a close-rating reply (content 1–5) must be captured as a rating and
 * excluded from the reopen timestamp (gap 2). Returns non-from-me messages
 * at/after `sinceMs`, oldest first so ratings are captured in order.
 */
export function listCachedCustomerMessagesSince(
  deviceId: string,
  chatJid: string,
  sinceMs: number,
  limit = 50,
  connectionId = '',
): CachedCustomerMessageRow[] {
  if (!deviceId || !chatJid) return [];
  const safeLimit = Math.max(1, Math.min(limit, 100));
  return queryAll<CachedCustomerMessageRow>(
    `SELECT id, content, media_type, timestamp_ms, context_metadata, sender_display_name
     FROM cached_messages
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND is_from_me = 0 AND timestamp_ms >= ?
     ORDER BY timestamp_ms ASC, id ASC
     LIMIT ?`,
    connectionId,
    deviceId,
    chatJid,
    sinceMs,
    safeLimit,
  );
}

export interface CachedCustomerMessagesSinceTarget {
  connectionId: string;
  deviceId: string;
  chatJid: string;
  /** Per-chat floor: only messages at/after this timestamp count. */
  sinceMs: number;
  /** Order of this scope for the caller (first scope wins on dedup). */
  scopeOrder: number;
  /** Order of the chat in the caller's list (result grouping). */
  chatOrder: number;
}

export interface CachedCustomerMessagesSinceRow extends CachedCustomerMessageRow {
  connection_id: string;
  device_id: string;
  chat_jid: string;
  scope_order: number;
  chat_order: number;
}

/**
 * Task 3.6 (D10) — batched `listCachedCustomerMessagesSince`: one query
 * for many (chat, scope) targets, each with its own floor. The window
 * function caps each (connection, device, chat, scope) partition at 50
 * rows oldest-first — exactly what the per-scope call returns — so
 * callers can dedup by message id (first scope wins) and process each
 * chat exactly as the single-chat path does.
 *
 * Review fix (phase 3, item 5): the partition MUST include the scope
 * (scope_order) — without it, two targets over the same connection
 * shared one 50-row window and the chat returned 50 rows in total
 * instead of 50 per scope.
 */
export function listCachedCustomerMessagesSinceMany(
  targets: CachedCustomerMessagesSinceTarget[],
  limitPerTarget = 50,
): CachedCustomerMessagesSinceRow[] {
  if (targets.length === 0) return [];
  const safeLimit = Math.max(1, Math.min(limitPerTarget, 100));
  const values = targets.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
  const params: SQLInputValue[] = [];
  for (const t of targets) {
    params.push(t.connectionId, t.deviceId, t.chatJid, t.sinceMs, t.scopeOrder, t.chatOrder);
  }
  const rows = queryAll<CachedCustomerMessagesSinceRow & {rn: number}>(
    `WITH targets(connection_id, device_id, chat_jid, floor_ms, scope_order, chat_order) AS (
       VALUES ${values}
     ),
     ranked AS (
       SELECT m.connection_id, m.device_id, m.chat_jid, m.id, m.content, m.media_type,
              m.timestamp_ms, m.context_metadata, m.sender_display_name,
              t.scope_order, t.chat_order,
              ROW_NUMBER() OVER (
                PARTITION BY m.connection_id, m.device_id, m.chat_jid, t.scope_order
                ORDER BY m.timestamp_ms ASC, m.id ASC
              ) AS rn
       FROM cached_messages m
       JOIN targets t
         ON m.connection_id = t.connection_id
        AND m.device_id = t.device_id
        AND m.chat_jid = t.chat_jid
        AND m.timestamp_ms >= t.floor_ms
       WHERE m.is_from_me = 0
     )
     SELECT connection_id, device_id, chat_jid, id, content, media_type, timestamp_ms,
            context_metadata, sender_display_name, scope_order, chat_order
     FROM ranked
     WHERE rn <= ?
     ORDER BY chat_order ASC, scope_order ASC, timestamp_ms ASC, id ASC`,
    ...params,
    safeLimit,
  );
  return rows;
}

/**
 * Phase 5 (multi-gateway): chat keys may carry `connection_id`. Without it
 * the legacy bare behaviour is unchanged. With it the queries match the
 * exact (connection, device, chat) triples plus the transitional ('',
 * device, chat) triples (see scoped-read.ts), and map keys are
 * `connection::device::chat`. Presence unions the scopes: a '' row counts
 * for every requested connection of that (device, chat), an exact row
 * wins over a '' row for the same requested key.
 */
export function getChatsMessagePresenceMap(
  chats: ScopedChatRef[],
): Map<string, boolean | null> {
  const result = new Map<string, boolean | null>();
  if (chats.length === 0) return result;

  const scoped = isScopedChatRefList(chats);
  const requestedKeys = new Set(
    chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
  );

  if (scoped) {
    const triple = scopedChatTripleParams(chats);
    if (!triple) return result;
    // Requested scoped keys per bare (device, chat): a transitional ('')
    // row applies to every requested connection of that (device, chat).
    const keysByBare = new Map<string, string[]>();
    for (const key of requestedKeys) {
      const bare = bareChatKeyOfScoped(key);
      const list = keysByBare.get(bare);
      if (list) list.push(key);
      else keysByBare.set(bare, [key]);
    }
    const cachedRows = queryAll<{connection_id: string; device_id: string; chat_jid: string}>(
      `SELECT DISTINCT connection_id, device_id, chat_jid
       FROM cached_messages
       WHERE (connection_id, device_id, chat_jid) IN (${triple.placeholders})`,
      ...triple.params,
    );
    for (const row of cachedRows) {
      if (row.connection_id) {
        result.set(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), true);
        continue;
      }
      for (const key of keysByBare.get(`${row.device_id}::${row.chat_jid}`) ?? []) {
        if (!result.has(key)) result.set(key, true);
      }
    }

    const syncRows = queryAll<{
      connection_id: string;
      device_id: string;
      chat_jid: string;
      has_messages: number | null;
    }>(
      `SELECT connection_id, device_id, chat_jid, has_messages
       FROM chat_sync_state
       WHERE (connection_id, device_id, chat_jid) IN (${triple.placeholders})`,
      ...triple.params,
    );
    for (const row of syncRows) {
      const value = row.has_messages === 1 ? true : row.has_messages === 0 ? false : null;
      if (row.connection_id) {
        const key = scopedChatKey(row.connection_id, row.device_id, row.chat_jid);
        if (result.get(key) === true) continue;
        result.set(key, value);
        continue;
      }
      for (const key of keysByBare.get(`${row.device_id}::${row.chat_jid}`) ?? []) {
        if (result.get(key) === true) continue;
        if (!result.has(key)) result.set(key, value);
      }
    }
    return result;
  }

  const uniqueDeviceIds = Array.from(new Set(chats.map((c) => c.device_id).filter(Boolean)));
  const uniqueChatJids = Array.from(new Set(chats.map((c) => c.chat_jid).filter(Boolean)));
  if (uniqueDeviceIds.length === 0 || uniqueChatJids.length === 0) return result;

  const devicePlaceholders = uniqueDeviceIds.map(() => '?').join(', ');
  const useJidFilter = uniqueChatJids.length <= 500;
  const jidClause = useJidFilter
    ? `AND chat_jid IN (${uniqueChatJids.map(() => '?').join(', ')})`
    : '';
  const params: SQLInputValue[] = [
    ...uniqueDeviceIds,
    ...(useJidFilter ? uniqueChatJids : []),
  ];

  const cachedRows = queryAll<{connection_id: string; device_id: string; chat_jid: string}>(
    `SELECT DISTINCT connection_id, device_id, chat_jid
     FROM cached_messages
     WHERE device_id IN (${devicePlaceholders}) ${jidClause}`,
    ...params,
  );
  for (const row of cachedRows) {
    result.set(scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid), true);
  }

  const syncRows = queryAll<{connection_id: string; device_id: string; chat_jid: string; has_messages: number | null}>(
    `SELECT connection_id, device_id, chat_jid, has_messages
     FROM chat_sync_state
     WHERE device_id IN (${devicePlaceholders}) ${jidClause}`,
    ...params,
  );
  for (const row of syncRows) {
    const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
    if (result.get(key) === true) continue;
    if (row.has_messages === 1) result.set(key, true);
    else if (row.has_messages === 0) result.set(key, false);
    else result.set(key, null);
  }

  return result;
}

/** Bare `device::chat` key of a scoped `connection::device::chat` key. */
function bareChatKeyOfScoped(scopedKey: string): string {
  const first = scopedKey.indexOf('::');
  return first === -1 ? scopedKey : scopedKey.slice(first + 2);
}
