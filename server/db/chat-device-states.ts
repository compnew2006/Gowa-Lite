/**
 * Per-chat device state (pin / archive / block / delete).
 *
 * Split from `server/db/chat-states-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `chat-states-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { scopedChatKey } from '../../shared/gateway-identity.ts';
import { db, queryAll, queryOne, withImmediateTransaction } from './connection.ts';
import { normalizeScopedDeviceRefs, scopedDevicePairParams, type ScopedDeviceRef } from './scoped-read.ts';

// =========================================================================
// Chat Row Menu: Device States, User Preferences (Mute/Favourites) & Lists
// =========================================================================
export interface ChatDeviceState {
  device_id: string;
  chat_jid: string;
  is_pinned: boolean;
  pinned_at_ms: number;
  archived_override: boolean | null;
  is_blocked: boolean;
  blocked_at_ms: number;
  cleared_before_ms: number;
  deleted_before_ms: number;
  updated_at: number;
}

interface ChatDeviceStateRow {
  device_id: string;
  chat_jid: string;
  is_pinned: number;
  pinned_at_ms: number;
  archived_override: number | null;
  is_blocked: number;
  blocked_at_ms: number;
  cleared_before_ms: number;
  deleted_before_ms: number;
  updated_at: number;
}

function hydrateChatDeviceState(row: ChatDeviceStateRow): ChatDeviceState {
  return {
    device_id: row.device_id,
    chat_jid: row.chat_jid,
    is_pinned: row.is_pinned === 1,
    pinned_at_ms: Number(row.pinned_at_ms) || 0,
    archived_override:
      row.archived_override === null || row.archived_override === undefined
        ? null
        : row.archived_override === 1,
    is_blocked: row.is_blocked === 1,
    blocked_at_ms: Number(row.blocked_at_ms) || 0,
    cleared_before_ms: Number(row.cleared_before_ms) || 0,
    deleted_before_ms: Number(row.deleted_before_ms) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

export function getChatDeviceState(deviceId: string, chatJid: string, connectionId = ''): ChatDeviceState | null {
  const row = queryOne<ChatDeviceStateRow>(
    `SELECT device_id, chat_jid, is_pinned, pinned_at_ms, archived_override,
            is_blocked, blocked_at_ms, cleared_before_ms, deleted_before_ms, updated_at
     FROM chat_device_states
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
    connectionId,
    deviceId,
    chatJid,
  );
  return row ? hydrateChatDeviceState(row) : null;
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — SQL and keys
 * unchanged) or scoped (connection, device) pairs. In scoped mode the
 * query matches the exact pairs plus the transitional ('', device) pairs,
 * and map keys are `connection::device::chat`: an exact-connection row
 * wins, a '' row fills every requested connection of that device that
 * has no exact row ('' writers are unscoped — see scoped-read.ts).
 */
export function getChatDeviceStatesMap(
  deviceIds: string[] | ScopedDeviceRef[],
): Map<string, ChatDeviceState> {
  const out = new Map<string, ChatDeviceState>();
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return out;

  if (!scoped) {
    const cleanIds = pairs.map((p) => p.deviceId);
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = queryAll<ChatDeviceStateRow & {connection_id: string}>(
      `SELECT connection_id, device_id, chat_jid, is_pinned, pinned_at_ms, archived_override,
              is_blocked, blocked_at_ms, cleared_before_ms, deleted_before_ms, updated_at
       FROM chat_device_states
       WHERE device_id IN (${placeholders})`,
      ...cleanIds,
    );
    // Bare device ids: rows are keyed by their OWN scoped triple (see
    // lifecycle-repo.getChatLifecycleMap) — never by the bare pair.
    for (const row of rows) {
      out.set(
        scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid),
        hydrateChatDeviceState(row),
      );
    }
    return out;
  }

  const triple = scopedDevicePairParams(pairs);
  if (!triple) return out;
  const rows = queryAll<ChatDeviceStateRow & {connection_id: string}>(
    `SELECT connection_id, device_id, chat_jid, is_pinned, pinned_at_ms, archived_override,
            is_blocked, blocked_at_ms, cleared_before_ms, deleted_before_ms, updated_at
     FROM chat_device_states
     WHERE (connection_id, device_id) IN (${triple.placeholders})`,
    ...triple.params,
  );
  const exactRows: Array<ChatDeviceStateRow & {connection_id: string}> = [];
  const transitionalRows: Array<ChatDeviceStateRow & {connection_id: string}> = [];
  for (const row of rows) {
    (row.connection_id ? exactRows : transitionalRows).push(row);
  }
  for (const row of exactRows) {
    out.set(
      scopedChatKey(row.connection_id, row.device_id, row.chat_jid),
      hydrateChatDeviceState(row),
    );
  }
  for (const row of transitionalRows) {
    for (const pair of pairs) {
      if (pair.deviceId !== row.device_id) continue;
      const key = scopedChatKey(pair.connectionId, row.device_id, row.chat_jid);
      if (!out.has(key)) out.set(key, hydrateChatDeviceState(row));
    }
  }
  return out;
}

export function isChatBlocked(deviceId: string, chatJid: string, connectionId = ''): boolean {
  // Stage 6 convergence: EXACT scope only. A block is a property of
  // the (connection, device, chat) triple — a block on A must never
  // block the same chat on B, and the '' scope never inherits a real
  // connection's block (or vice versa). Callers pass the resolved
  // connection (send guard, business hours, call auto-reject and close
  // ratings all resolve it before calling); a '' here means "the
  // transitional scope" and checks exactly that scope. The pre-backfill
  // '' fallback is gone: the backfill migration stamps every legacy ''
  // row to the first connection at startup, so exact reads find them.
  const rows = queryAll<{is_blocked: number}>(
    'SELECT is_blocked FROM chat_device_states WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
    connectionId,
    deviceId,
    chatJid,
  );
  return rows.some((row) => row.is_blocked === 1);
}

export function setChatPinState(
  deviceId: string,
  chatJid: string,
  pinned: boolean,
  nowMs = Date.now(),
  connectionId = '',
): ChatDeviceState {
  db.prepare(`
    INSERT INTO chat_device_states (connection_id, device_id, chat_jid, is_pinned, pinned_at_ms, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
      is_pinned = excluded.is_pinned,
      pinned_at_ms = CASE WHEN excluded.is_pinned = 1 THEN excluded.pinned_at_ms ELSE 0 END,
      updated_at = excluded.updated_at
  `).run(connectionId, deviceId, chatJid, pinned ? 1 : 0, pinned ? nowMs : 0, nowMs);
  return getChatDeviceState(deviceId, chatJid, connectionId)!;
}

export function setChatArchiveOverride(
  deviceId: string,
  chatJid: string,
  archived: boolean,
  nowMs = Date.now(),
  connectionId = '',
): ChatDeviceState {
  db.prepare(`
    INSERT INTO chat_device_states (connection_id, device_id, chat_jid, archived_override, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
      archived_override = excluded.archived_override,
      updated_at = excluded.updated_at
  `).run(connectionId, deviceId, chatJid, archived ? 1 : 0, nowMs);
  return getChatDeviceState(deviceId, chatJid, connectionId)!;
}

export function setChatBlockedState(
  deviceId: string,
  chatJid: string,
  blocked: boolean,
  nowMs = Date.now(),
  connectionId = '',
): ChatDeviceState {
  db.prepare(`
    INSERT INTO chat_device_states (connection_id, device_id, chat_jid, is_blocked, blocked_at_ms, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
      is_blocked = excluded.is_blocked,
      blocked_at_ms = CASE WHEN excluded.is_blocked = 1 THEN excluded.blocked_at_ms ELSE 0 END,
      updated_at = excluded.updated_at
  `).run(connectionId, deviceId, chatJid, blocked ? 1 : 0, blocked ? nowMs : 0, nowMs);
  return getChatDeviceState(deviceId, chatJid, connectionId)!;
}

export function clearChatHistoryInDb(
  deviceId: string,
  chatJid: string,
  nowMs = Date.now(),
  connectionId = '',
): {clearedBeforeMs: number; deletedMessages: number} {
  return withImmediateTransaction(() => {
    db.prepare(`
      INSERT INTO chat_device_states (connection_id, device_id, chat_jid, cleared_before_ms, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
        cleared_before_ms = MAX(chat_device_states.cleared_before_ms, excluded.cleared_before_ms),
        updated_at = excluded.updated_at
    `).run(connectionId, deviceId, chatJid, nowMs, nowMs);

    const deleted = db
      .prepare('DELETE FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ?')
      .run(connectionId, deviceId, chatJid);
    db.prepare('DELETE FROM message_reaction_changes WHERE connection_id = ? AND device_id = ? AND chat_jid = ?')
      .run(connectionId, deviceId, chatJid);

    db.prepare(
      `UPDATE user_chat_read_states
       SET manual_unread = 0, updated_at = ?
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
    ).run(nowMs, connectionId, deviceId, chatJid);

    db.prepare(
      `UPDATE chat_sync_state
       SET has_messages = 0, updated_at = ?
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
    ).run(nowMs, connectionId, deviceId, chatJid);

    return {
      clearedBeforeMs: nowMs,
      deletedMessages: Number(deleted.changes),
    };
  });
}

export interface DeletedChat {
  connection_id: string;
  device_id: string;
  chat_jid: string;
  deleted_at_ms: number;
  deleted_by_user_id: number | null;
  deleted_by_name: string;
  created_at: string;
}

export function getDeletedChat(
  connectionId: string,
  deviceId: string,
  chatJid: string,
): DeletedChat | undefined {
  return queryOne<DeletedChat>(
    `SELECT connection_id, device_id, chat_jid, deleted_at_ms, deleted_by_user_id, deleted_by_name, created_at
     FROM deleted_chats
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
    connectionId,
    deviceId,
    chatJid,
  );
}

export function deleteChatInDb(
  deviceId: string,
  chatJid: string,
  nowMs = Date.now(),
  connectionId = '',
  deletedBy?: {userId: number | null; userName: string},
): {deletedBeforeMs: number} {
  return withImmediateTransaction(() => {
    db.prepare(`
      INSERT INTO chat_device_states (
        connection_id, device_id, chat_jid, is_pinned, pinned_at_ms, archived_override,
        cleared_before_ms, deleted_before_ms, updated_at
      )
      VALUES (?, ?, ?, 0, 0, NULL, ?, ?, ?)
      ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
        is_pinned = 0,
        pinned_at_ms = 0,
        archived_override = NULL,
        cleared_before_ms = MAX(chat_device_states.cleared_before_ms, excluded.cleared_before_ms),
        deleted_before_ms = MAX(chat_device_states.deleted_before_ms, excluded.deleted_before_ms),
        updated_at = excluded.updated_at
    `).run(connectionId, deviceId, chatJid, nowMs, nowMs, nowMs);

    db.prepare('DELETE FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM message_reaction_changes WHERE connection_id = ? AND device_id = ? AND chat_jid = ?')
      .run(connectionId, deviceId, chatJid);
    db.prepare('DELETE FROM chat_assignments WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM chat_lifecycle_events WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM chat_sync_state WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM user_chat_read_states WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM user_chat_preferences WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM chat_list_items WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    // Task 3.3 (D6, decision ز): everything the chat owns goes in the
    // same transaction — the notes and their edit history, the close
    // ratings, the away-reply logs and pending replies, and the
    // call-reject logs. A deleted chat leaves nothing behind to
    // re-attach if it comes back with a new message.
    db.prepare('DELETE FROM note_edit_history WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM conversation_notes WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM chat_close_ratings WHERE connection_id = ? AND device_id = ? AND chat_jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM away_reply_log WHERE connection_id = ? AND device_id = ? AND jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare('DELETE FROM pending_away_replies WHERE connection_id = ? AND device_id = ? AND jid = ?').run(
      connectionId,
      deviceId,
      chatJid,
    );
    db.prepare(
      'DELETE FROM call_auto_reject_logs WHERE connection_id = ? AND device_id = ? AND caller_jid = ?',
    ).run(connectionId, deviceId, chatJid);
    // The tombstone: audit row AND the guard the inbound path checks
    // before caching a late WS event. A second delete re-stamps it.
    db.prepare(
      `INSERT INTO deleted_chats
         (connection_id, device_id, chat_jid, deleted_at_ms, deleted_by_user_id, deleted_by_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
         deleted_at_ms = excluded.deleted_at_ms,
         deleted_by_user_id = excluded.deleted_by_user_id,
         deleted_by_name = excluded.deleted_by_name,
         created_at = excluded.created_at`,
    ).run(
      connectionId,
      deviceId,
      chatJid,
      nowMs,
      deletedBy?.userId ?? null,
      deletedBy?.userName ?? '',
      new Date(nowMs).toISOString(),
    );

    return {deletedBeforeMs: nowMs};
  });
}
