/**
 * Chat sync watermarks, catch-up detection and presence.
 *
 * Split from `server/db/messages-read-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `messages-read-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { type SQLInputValue } from 'node:sqlite';
import { getDeletedChat } from './chat-states-repo.ts';
import { db, parseTimestampMs, queryAll, queryOne, withImmediateTransaction } from './connection.ts';
import { scopedChatKey } from '../../shared/gateway-identity.ts';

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
