import type {SQLInputValue} from 'node:sqlite';
import type {PublicUser} from './auth-repo.ts';
import {getDeletedChat} from './chat-states-repo.ts';
import {db, parseTimestampMs, queryAll, queryOne, withImmediateTransaction} from './connection.ts';
import {scopedChatKey} from '../../shared/gateway-identity.ts';
import {
  isScopedChatRefList,
  normalizeScopedDeviceRefs,
  scopedChatTripleParams,
  scopedDevicePairParams,
  type ScopedChatRef,
  type ScopedDeviceRef,
} from './scoped-read.ts';

/**
 * Read states & watermarks half of `messages-repo.ts` (arch-simplify
 * phase 2, optional split 2.3): chat sync watermarks, catch-up detection,
 * presence, last-message previews, per-user unread counts and manual
 * read/unread marks. Message storage/reactions stay in `messages-repo.ts`,
 * which re-exports everything here so existing import paths keep working.
 * All functions are also re-exported through `server/db.ts`.
 */

export interface PendingCatchupChat {
  connection_id: string;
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

  // Task 3.6 (D10): the sync row and the latest cached message are
  // fetched for the WHOLE chat set in two queries (one IN fetch, one
  // grouped MAX) instead of two SELECTs per chat. The loop below is
  // unchanged apart from reading the maps; upserts stay per changed
  // chat (writes, not the N+1 read problem).
  const tripleGroups = chats.map(() => '(?, ?, ?)').join(', ');
  const tripleParams: SQLInputValue[] = [];
  for (const chat of chats) tripleParams.push(connectionId, chat.device_id, chat.chat_jid);
  const syncRows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    last_message_ms: number;
    needs_catchup: number;
    catchup_prev_ms: number;
    has_messages: number | null;
  }>(
    `SELECT connection_id, device_id, chat_jid, last_message_ms, needs_catchup, catchup_prev_ms, has_messages
     FROM chat_sync_state
     WHERE (connection_id, device_id, chat_jid) IN (${tripleGroups})`,
    ...tripleParams,
  );
  const syncByKey = new Map<string, (typeof syncRows)[number]>();
  for (const row of syncRows) {
    syncByKey.set(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row);
  }
  const maxRows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    max_ts: number;
  }>(
    `SELECT connection_id, device_id, chat_jid, MAX(timestamp_ms) AS max_ts
     FROM cached_messages
     WHERE (connection_id, device_id, chat_jid) IN (${tripleGroups})
     GROUP BY connection_id, device_id, chat_jid`,
    ...tripleParams,
  );
  const maxByKey = new Map<string, number>();
  for (const row of maxRows) {
    maxByKey.set(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row.max_ts);
  }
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

  // Task 3.7 (D8): an immediate transaction (re-entrant — nested use
  // becomes a SAVEPOINT) so this composes inside the inbound atomic
  // block instead of owning a deferred BEGIN.
  withImmediateTransaction(() => {
    for (const chat of chats) {
      const nextMs = parseTimestampMs(chat.last_message_time);
      if (nextMs <= 0) continue;
      const key = scopedChatKey(connectionId, chat.device_id, chat.chat_jid);
      const existing = syncByKey.get(key);

      if (!existing) {
        const isRecentNewChat = hasBaselineSync && nextMs >= nowMs - newChatWindowMs;
        const latestTs = isRecentNewChat ? (maxByKey.get(key) ?? 0) : 0;
        const shouldCatchupNew = isRecentNewChat && latestTs < nextMs - 1000;
        const initialHasMessages = latestTs > 0 ? 1 : null;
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
        const latestTs = maxByKey.get(key) ?? 0;
        const missingLatest = latestTs < nextMs - 1000;
        const nextNeedsCatchup = missingLatest || existing.needs_catchup === 1 ? 1 : 0;
        const nextPrevMs =
          existing.needs_catchup === 1 && existing.catchup_prev_ms > 0
            ? existing.catchup_prev_ms
            : missingLatest
              ? existing.last_message_ms
              : 0;
        const nextHasMessages =
          latestTs > 0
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
  });

  return listPendingCatchupChats();
}

export function listPendingCatchupChats(limit = 10): PendingCatchupChat[] {
  const safeLimit = Math.max(1, Math.min(limit, 50));
  return queryAll<PendingCatchupChat>(
    `SELECT connection_id,
            device_id,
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
  // Review fix (phase 3, re-review): opening a deleted chat must not
  // recreate its chat_sync_state row. The merge itself is safe — it
  // filters pre-deletion messages through cleared_before_ms — but this
  // presence upsert ran unguarded, so a stale tab refetching the chat
  // (or any direct fetch by JID, which checks permissions only) wrote
  // a {has_messages: 1, last_message_ms: <pre-deletion>} row for a
  // chat the list still hides. The guard sits here, not at one call
  // site, so the catch-up and enrichment callers are covered too. A
  // genuinely new message (after the deletion) passes: its timestamp
  // is newer than deleted_at_ms. No timestamp cannot prove newness
  // (nextMs is 0) and is dropped as well.
  const tombstone = getDeletedChat(connectionId, deviceId, chatJid);
  if (tombstone && nextMs <= tombstone.deleted_at_ms) return;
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
  chats: ScopedChatRef[],
): Map<string, LastMessagePreview> {
  const result = new Map<string, LastMessagePreview>();
  if (chats.length === 0) return result;

  // Phase 5 (multi-gateway): scoped keys match the exact triples plus the
  // transitional ('', device, chat) triples (see scoped-read.ts). The two
  // scopes are disjoint row sets, so the preview is the latest row across
  // both scopes (timestamp_ms, then seq) for each requested scoped key.
  if (isScopedChatRefList(chats)) {
    const triple = scopedChatTripleParams(chats);
    if (!triple) return result;
    const rows = queryAll<{
      connection_id: string;
      device_id: string;
      chat_jid: string;
      content: string;
      media_type: string;
      timestamp_ms: number;
    }>(
      `SELECT connection_id, device_id, chat_jid, content, media_type, timestamp_ms
       FROM (
         SELECT connection_id, device_id, chat_jid, content, media_type, timestamp_ms,
                ROW_NUMBER() OVER (
                  PARTITION BY connection_id, device_id, chat_jid
                  ORDER BY timestamp_ms DESC, seq DESC
                ) AS rn
         FROM cached_messages
         WHERE is_revoked = 0
           AND (content <> '' OR media_type <> '')
           AND (connection_id, device_id, chat_jid) IN (${triple.placeholders})
       )
       WHERE rn = 1 -- last-message-preview`,
      ...triple.params,
    );
    const best = new Map<string, {text: string; media_type: string; timestamp_ms: number}>();
    const consider = (
      key: string,
      row: {content: string; media_type: string; timestamp_ms: number},
    ): void => {
      const prev = best.get(key);
      const ts = Number(row.timestamp_ms) || 0;
      if (!prev || ts > prev.timestamp_ms) {
        best.set(key, {text: (row.content ?? '').trim(), media_type: row.media_type ?? '', timestamp_ms: ts});
      }
    };
    for (const row of rows) {
      if (row.connection_id) {
        consider(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row);
        continue;
      }
      for (const chat of chats) {
        if (chat.device_id === row.device_id && chat.chat_jid === row.chat_jid) {
          consider(scopedChatKey(chat.connection_id ?? '', chat.device_id, chat.chat_jid), row);
        }
      }
    }
    for (const [key, value] of best) {
      result.set(key, {text: value.text, media_type: value.media_type});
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

  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    content: string;
    media_type: string;
  }>(
    `SELECT connection_id, device_id, chat_jid, content, media_type
     FROM (
       SELECT connection_id, device_id, chat_jid, content, media_type,
              ROW_NUMBER() OVER (
                PARTITION BY connection_id, device_id, chat_jid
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
  // Bare callers pass no connection: rows are still keyed by their OWN
  // scoped triple (see lifecycle-repo.getChatLifecycleMap) — never by the
  // bare pair — so one preview per connection survives instead of the
  // latest across connections overwriting the rest.
  const requestedKeys = new Set(
    chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
  );
  for (const row of rows) {
    const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
    if (!requestedKeys.has(key)) continue;
    result.set(key, {text: (row.content ?? '').trim(), media_type: row.media_type ?? ''});
  }
  return result;
}

export function getUnreadCountsForUser(
  user: Pick<PublicUser, 'id' | 'created_at'>,
  chats: ScopedChatRef[],
): Map<string, number> {
  const result = new Map<string, number>();
  if (chats.length === 0) return result;

  // Phase 5 (multi-gateway): scoped keys match the exact triples plus the
  // transitional ('', device, chat) triples (see scoped-read.ts). The two
  // scopes are disjoint row sets, so a requested key's count is the SUM
  // of its exact-scope rows and the transitional rows of the same
  // (device, chat) — '' messages are unscoped and belong to every
  // connection carrying that chat.
  if (isScopedChatRefList(chats)) {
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