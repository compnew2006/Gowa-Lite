import type {SQLInputValue} from 'node:sqlite';
import type {PublicUser} from './auth-repo.ts';
import {db, parseTimestampMs, queryAll, queryOne} from './connection.ts';

/**
 * Read states & watermarks half of `messages-repo.ts` (arch-simplify
 * phase 2, optional split 2.3): chat sync watermarks, catch-up detection,
 * presence, last-message previews, per-user unread counts and manual
 * read/unread marks. Message storage/reactions stay in `messages-repo.ts`,
 * which re-exports everything here so existing import paths keep working.
 * All functions are also re-exported through `server/db.ts`.
 */

export interface PendingCatchupChat {
  device_id: string;
  chat_jid: string;
  prev_last_message_ms: number;
  new_last_message_ms: number;
}

export function syncChatWatermarks(
  chats: Array<{device_id: string; chat_jid: string; last_message_time: string}>,
  options?: {newChatCatchupWindowMs?: number; connectionId?: string},
): PendingCatchupChat[] {
  if (chats.length === 0) return [];
  const connectionId = options?.connectionId ?? '';
  const nowMs = Date.now();
  const newChatWindowMs = options?.newChatCatchupWindowMs ?? 10 * 60_000;
  const baselineRow = queryOne<{has_rows: number}>(
    'SELECT EXISTS (SELECT 1 FROM chat_sync_state LIMIT 1) AS has_rows',
  );
  const hasBaselineSync = (baselineRow?.has_rows ?? 0) > 0;

  const selectSync = db.prepare(
    'SELECT last_message_ms, needs_catchup, catchup_prev_ms, has_messages FROM chat_sync_state WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
  );
  const selectLatestCached = db.prepare(
    'SELECT COALESCE(MAX(timestamp_ms), 0) AS max_ts FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
  );
  const upsertSync = db.prepare(`
    INSERT INTO chat_sync_state (
      connection_id, device_id, chat_jid, last_message_time, last_message_ms, needs_catchup, catchup_prev_ms, has_messages, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
      last_message_time = excluded.last_message_time,
      last_message_ms = excluded.last_message_ms,
      needs_catchup = excluded.needs_catchup,
      catchup_prev_ms = excluded.catchup_prev_ms,
      has_messages = excluded.has_messages,
      updated_at = excluded.updated_at
  `);

  db.exec('BEGIN');
  try {
    for (const chat of chats) {
      const nextMs = parseTimestampMs(chat.last_message_time);
      if (nextMs <= 0) continue;
      const existing = selectSync.get(connectionId, chat.device_id, chat.chat_jid) as
        | {last_message_ms: number; needs_catchup: number; catchup_prev_ms: number; has_messages: number | null}
        | undefined;

      if (!existing) {
        const isRecentNewChat = hasBaselineSync && nextMs >= nowMs - newChatWindowMs;
        const latestCached = isRecentNewChat
          ? (selectLatestCached.get(connectionId, chat.device_id, chat.chat_jid) as {max_ts: number})
          : null;
        const shouldCatchupNew =
          isRecentNewChat && (latestCached?.max_ts ?? 0) < nextMs - 1000;
        const initialHasMessages = (latestCached?.max_ts ?? 0) > 0 ? 1 : null;
        upsertSync.run(
          connectionId,
          chat.device_id,
          chat.chat_jid,
          chat.last_message_time,
          nextMs,
          shouldCatchupNew ? 1 : 0,
          shouldCatchupNew ? Math.max(0, nextMs - 1) : 0,
          initialHasMessages,
          nowMs,
        );
        continue;
      }

      if (nextMs > existing.last_message_ms + 500) {
        const latestCached = selectLatestCached.get(connectionId, chat.device_id, chat.chat_jid) as {
          max_ts: number;
        };
        const missingLatest = (latestCached?.max_ts ?? 0) < nextMs - 1000;
        const nextNeedsCatchup = missingLatest || existing.needs_catchup === 1 ? 1 : 0;
        const nextPrevMs =
          existing.needs_catchup === 1 && existing.catchup_prev_ms > 0
            ? existing.catchup_prev_ms
            : missingLatest
              ? existing.last_message_ms
              : 0;
        const nextHasMessages =
          (latestCached?.max_ts ?? 0) > 0
            ? 1
            : existing.has_messages === 1
              ? 1
              : null;

        upsertSync.run(
          connectionId,
          chat.device_id,
          chat.chat_jid,
          chat.last_message_time,
          nextMs,
          nextNeedsCatchup,
          nextPrevMs,
          nextHasMessages,
          nowMs,
        );
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return listPendingCatchupChats();
}

export function listPendingCatchupChats(limit = 10): PendingCatchupChat[] {
  const safeLimit = Math.max(1, Math.min(limit, 50));
  return queryAll<PendingCatchupChat>(
    `SELECT device_id,
            chat_jid,
            catchup_prev_ms AS prev_last_message_ms,
            last_message_ms AS new_last_message_ms
     FROM chat_sync_state
     WHERE needs_catchup = 1
     ORDER BY last_message_ms DESC
     LIMIT ?`,
    safeLimit,
  );
}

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

export function clearChatCatchup(deviceId: string, chatJid: string, connectionId = ''): void {
  db.prepare(
    `UPDATE chat_sync_state
     SET needs_catchup = 0, catchup_prev_ms = 0, updated_at = ?
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
  ).run(Date.now(), connectionId, deviceId, chatJid);
}

export function setChatMessagePresence(
  deviceId: string,
  chatJid: string,
  hasMessages: boolean,
  lastMessageTime?: string,
  connectionId = '',
): void {
  if (!deviceId || !chatJid) return;
  const nowMs = Date.now();
  const nextTime = lastMessageTime?.trim() || '';
  const nextMs = nextTime ? parseTimestampMs(nextTime) : 0;
  db.prepare(`
    INSERT INTO chat_sync_state (
      connection_id, device_id, chat_jid, last_message_time, last_message_ms, needs_catchup, catchup_prev_ms, has_messages, updated_at
    )
    VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
      last_message_time = CASE
        WHEN excluded.last_message_ms > chat_sync_state.last_message_ms THEN excluded.last_message_time
        ELSE chat_sync_state.last_message_time
      END,
      last_message_ms = MAX(chat_sync_state.last_message_ms, excluded.last_message_ms),
      has_messages = excluded.has_messages,
      updated_at = excluded.updated_at
  `).run(connectionId, deviceId, chatJid, nextTime, nextMs, hasMessages ? 1 : 0, nowMs);
}

export function getChatsMessagePresenceMap(
  chats: Array<{device_id: string; chat_jid: string}>,
): Map<string, boolean | null> {
  const result = new Map<string, boolean | null>();
  if (chats.length === 0) return result;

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

  const cachedRows = queryAll<{device_id: string; chat_jid: string}>(
    `SELECT DISTINCT device_id, chat_jid
     FROM cached_messages
     WHERE device_id IN (${devicePlaceholders}) ${jidClause}`,
    ...params,
  );
  for (const row of cachedRows) {
    result.set(`${row.device_id}::${row.chat_jid}`, true);
  }

  const syncRows = queryAll<{device_id: string; chat_jid: string; has_messages: number | null}>(
    `SELECT device_id, chat_jid, has_messages
     FROM chat_sync_state
     WHERE device_id IN (${devicePlaceholders}) ${jidClause}`,
    ...params,
  );
  for (const row of syncRows) {
    const key = `${row.device_id}::${row.chat_jid}`;
    if (result.get(key) === true) continue;
    if (row.has_messages === 1) result.set(key, true);
    else if (row.has_messages === 0) result.set(key, false);
    else result.set(key, null);
  }

  return result;
}

export interface LastMessagePreview {
  text: string;
  media_type: string;
}

/**
 * Last-message preview for a page of chats (P2-2), from the local
 * `cached_messages` cache — ONE batched statement for the whole page, never
 * one query per chat (no N+1). The latest row per (device, chat) wins
 * (timestamp_ms, then insertion seq); revoked rows are skipped so a revoked
 * message's text never leaks into the list, and rows with neither text nor
 * media are skipped so the preview never lands on a blank row.
 */
export function getLastMessagePreviews(
  chats: Array<{device_id: string; chat_jid: string}>,
): Map<string, LastMessagePreview> {
  const result = new Map<string, LastMessagePreview>();
  if (chats.length === 0) return result;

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

  const rows = queryAll<{
    device_id: string;
    chat_jid: string;
    content: string;
    media_type: string;
  }>(
    `SELECT device_id, chat_jid, content, media_type
     FROM (
       SELECT device_id, chat_jid, content, media_type,
              ROW_NUMBER() OVER (
                PARTITION BY device_id, chat_jid
                ORDER BY timestamp_ms DESC, seq DESC
              ) AS rn
       FROM cached_messages
       WHERE is_revoked = 0
         AND (content <> '' OR media_type <> '')
         AND device_id IN (${devicePlaceholders}) ${jidClause}
     )
     WHERE rn = 1 -- last-message-preview`,
    ...params,
  );
  const requestedKeys = new Set(chats.map((c) => `${c.device_id}::${c.chat_jid}`));
  for (const row of rows) {
    const key = `${row.device_id}::${row.chat_jid}`;
    if (!requestedKeys.has(key)) continue;
    result.set(key, {text: (row.content ?? '').trim(), media_type: row.media_type ?? ''});
  }
  return result;
}

export function getUnreadCountsForUser(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  chats: Array<{device_id: string; chat_jid: string}>,
): Map<string, number> {
  const result = new Map<string, number>();
  if (chats.length === 0) return result;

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
    device_id: string;
    chat_jid: string;
    unread_count: number;
  }>(
    `SELECT m.device_id,
            m.chat_jid,
            COUNT(*) AS unread_count
     FROM cached_messages m
     LEFT JOIN user_chat_read_states r
       ON r.user_id = ?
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
     GROUP BY m.device_id, m.chat_jid`,
    ...queryParams,
  );

  const requestedKeys = new Set(chats.map((c) => `${c.device_id}::${c.chat_jid}`));
  for (const row of rows) {
    const key = `${row.device_id}::${row.chat_jid}`;
    if (requestedKeys.has(key) && row.unread_count > 0) {
      result.set(key, Number(row.unread_count));
    }
  }

  const manualUnreadRows = queryAll<{device_id: string; chat_jid: string}>(
    `SELECT device_id, chat_jid
     FROM user_chat_read_states
     WHERE user_id = ?
       AND manual_unread = 1
       AND device_id IN (${devicePlaceholders})`,
    user.id,
    ...uniqueDeviceIds,
  );
  for (const row of manualUnreadRows) {
    const key = `${row.device_id}::${row.chat_jid}`;
    if (requestedKeys.has(key)) {
      result.set(key, Math.max(1, result.get(key) ?? 0));
    }
  }

  return result;
}

export function getGroupUnreadSummaryForUser(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  deviceIds?: string[],
): {totalUnread: number; byKey: Map<string, number>} {
  const byKey = new Map<string, number>();
  const cleanDeviceIds = deviceIds
    ? Array.from(new Set(deviceIds.map((id) => id.trim()).filter(Boolean)))
    : null;
  if (cleanDeviceIds !== null && cleanDeviceIds.length === 0) {
    return {totalUnread: 0, byKey};
  }

  const userCreatedAtMs = parseTimestampMs(user.created_at);
  const deviceClause =
    cleanDeviceIds !== null
      ? `AND m.device_id IN (${cleanDeviceIds.map(() => '?').join(', ')})`
      : '';
  const queryParams: SQLInputValue[] = [
    user.id,
    ...(cleanDeviceIds ?? []),
    userCreatedAtMs,
    userCreatedAtMs,
  ];

  const rows = queryAll<{
    device_id: string;
    chat_jid: string;
    unread_count: number;
  }>(
    `SELECT m.device_id,
            m.chat_jid,
            COUNT(*) AS unread_count
     FROM cached_messages m
     LEFT JOIN user_chat_read_states r
       ON r.user_id = ?
      AND r.device_id = m.device_id
      AND r.chat_jid = m.chat_jid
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
     GROUP BY m.device_id, m.chat_jid`,
    ...queryParams,
  );

  let totalUnread = 0;
  for (const row of rows) {
    const count = Number(row.unread_count) || 0;
    if (count > 0) {
      byKey.set(`${row.device_id}::${row.chat_jid}`, count);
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