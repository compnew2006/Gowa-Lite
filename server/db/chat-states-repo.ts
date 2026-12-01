import {GowaError} from '../errors.ts';
import {scopedChatKey} from '../../shared/gateway-identity.ts';
import {db, queryAll, queryOne, withImmediateTransaction} from './connection.ts';
import {
  normalizeScopedDeviceRefs,
  scopedDevicePairParams,
  type ScopedDeviceRef,
} from './scoped-read.ts';

// =========================================================================
// Conversation Notes
// =========================================================================
export interface ConversationNote {
  id: number;
  device_id: string;
  chat_jid: string;
  created_by_id: number;
  created_by_name: string;
  content: string;
  is_pinned: boolean;
  created_at: string;
  updated_at: string;
}

interface ConversationNoteRow {
  id: number;
  device_id: string;
  chat_jid: string;
  created_by_id: number;
  created_by_name: string;
  content: string;
  is_pinned: number;
  created_at: string;
  updated_at: string;
}

function toPublicNote(row: ConversationNoteRow): ConversationNote {
  return {
    id: row.id,
    device_id: row.device_id,
    chat_jid: row.chat_jid,
    created_by_id: row.created_by_id,
    created_by_name: row.created_by_name,
    content: row.content,
    is_pinned: row.is_pinned === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listConversationNotes(deviceId: string, chatJid: string, connectionId = ''): ConversationNote[] {
  const rows = queryAll<ConversationNoteRow>(
    `SELECT id, device_id, chat_jid, created_by_id, created_by_name, content, is_pinned, created_at, updated_at
     FROM conversation_notes
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
     ORDER BY is_pinned DESC, updated_at DESC, id DESC`,
    connectionId,
    deviceId,
    chatJid,
  );
  return rows.map(toPublicNote);
}

// =========================================================================
// Note Edit History (P2-7)
// =========================================================================
export interface NoteEditHistoryEntry {
  id: number;
  note_id: number;
  device_id: string;
  chat_jid: string;
  edited_by_id: number;
  edited_by_name: string;
  previous_content: string;
  new_content: string;
  edited_at: string;
}

/**
 * Edit history of one note, newest first. Only genuine content edits are
 * recorded (see updateConversationNote): pin-only toggles and
 * unchanged-content edits leave no row behind.
 */
export function listNoteEditHistory(
  noteId: number,
  deviceId: string,
  chatJid: string,
  connectionId = '',
): NoteEditHistoryEntry[] {
  return queryAll<NoteEditHistoryEntry>(
    `SELECT id, note_id, device_id, chat_jid, edited_by_id, edited_by_name,
            previous_content, new_content, edited_at
     FROM note_edit_history
     WHERE note_id = ? AND connection_id = ? AND device_id = ? AND chat_jid = ?
     ORDER BY edited_at DESC, id DESC`,
    noteId,
    connectionId,
    deviceId,
    chatJid,
  );
}

export function getConversationNoteById(
  noteId: number,
  deviceId: string,
  chatJid: string,
  connectionId = '',
): ConversationNote | null {
  const row = queryOne<ConversationNoteRow>(
    `SELECT id, device_id, chat_jid, created_by_id, created_by_name, content, is_pinned, created_at, updated_at
     FROM conversation_notes
     WHERE id = ? AND connection_id = ? AND device_id = ? AND chat_jid = ?`,
    noteId,
    connectionId,
    deviceId,
    chatJid,
  );
  return row ? toPublicNote(row) : null;
}

export function createConversationNote(input: {
  deviceId: string;
  chatJid: string;
  createdById: number;
  createdByName: string;
  content: string;
  isPinned?: boolean;
  connectionId?: string;
}): ConversationNote {
  const nowIso = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO conversation_notes (
         connection_id, device_id, chat_jid, created_by_id, created_by_name, content, is_pinned, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.connectionId ?? '',
      input.deviceId,
      input.chatJid,
      input.createdById,
      input.createdByName,
      input.content,
      input.isPinned ? 1 : 0,
      nowIso,
      nowIso,
    );
  const created = getConversationNoteById(Number(info.lastInsertRowid), input.deviceId, input.chatJid, input.connectionId ?? '');
  if (!created) {
    throw new Error('Failed to load newly created conversation note');
  }
  return created;
}

export function updateConversationNote(
  noteId: number,
  deviceId: string,
  chatJid: string,
  patch: {content?: string; is_pinned?: boolean},
  editor?: {id: number; name: string},
  connectionId = '',
): ConversationNote | null {
  const existing = getConversationNoteById(noteId, deviceId, chatJid, connectionId);
  if (!existing) return null;

  const nextContent = patch.content !== undefined ? patch.content : existing.content;
  const nextPinned = patch.is_pinned !== undefined ? (patch.is_pinned ? 1 : 0) : existing.is_pinned ? 1 : 0;
  const nextUpdatedAt = patch.content !== undefined ? new Date().toISOString() : existing.updated_at;
  // P2-7: only a real content change writes a history row (editor + time +
  // before/after), in the same transaction as the update itself. A pin-only
  // toggle or an edit to the identical text records nothing.
  const changedContent = patch.content;
  const contentChanged = changedContent !== undefined && changedContent !== existing.content;

  return withImmediateTransaction(() => {
    db.prepare(
      `UPDATE conversation_notes
       SET content = ?, is_pinned = ?, updated_at = ?
       WHERE id = ? AND connection_id = ? AND device_id = ? AND chat_jid = ?`,
    ).run(nextContent, nextPinned, nextUpdatedAt, noteId, connectionId, deviceId, chatJid);

    if (contentChanged) {
      db.prepare(
        `INSERT INTO note_edit_history (
           note_id, connection_id, device_id, chat_jid, edited_by_id, edited_by_name,
           previous_content, new_content, edited_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        noteId,
        connectionId,
        deviceId,
        chatJid,
        editor?.id ?? 0,
        editor?.name ?? '',
        existing.content,
        changedContent,
        nextUpdatedAt,
      );
    }

    return getConversationNoteById(noteId, deviceId, chatJid, connectionId);
  });
}

export function deleteConversationNote(
  noteId: number,
  deviceId: string,
  chatJid: string,
  connectionId = '',
): boolean {
  // P2-7: history rows belong to the note — they go with it.
  db.prepare('DELETE FROM note_edit_history WHERE note_id = ? AND connection_id = ? AND device_id = ? AND chat_jid = ?')
    .run(noteId, connectionId, deviceId, chatJid);
  const info = db
    .prepare('DELETE FROM conversation_notes WHERE id = ? AND connection_id = ? AND device_id = ? AND chat_jid = ?')
    .run(noteId, connectionId, deviceId, chatJid);
  return info.changes > 0;
}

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

export interface UserChatPreference {
  is_favourite: boolean;
  muted_until_ms: number;
}

export type MuteDuration = '8h' | '1w' | 'always' | 'unmute';

export function computeMutedUntilMs(duration: MuteDuration, nowMs = Date.now()): number {
  if (duration === 'unmute') return 0;
  if (duration === 'always') return -1;
  if (duration === '8h') return nowMs + 8 * 60 * 60 * 1000;
  return nowMs + 7 * 24 * 60 * 60 * 1000;
}

export function normalizeActiveMutedUntil(rawMutedUntilMs: number, nowMs = Date.now()): number {
  if (rawMutedUntilMs === -1) return -1;
  if (rawMutedUntilMs > nowMs) return rawMutedUntilMs;
  return 0;
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — SQL and keys
 * unchanged) or scoped (connection, device) pairs (scoped keys, exact
 * row wins, '' row fills requested connections without an exact row —
 * see getChatDeviceStatesMap above).
 */
export function getUserChatPreferencesMap(
  userId: number,
  deviceIds: string[] | ScopedDeviceRef[],
  nowMs = Date.now(),
): Map<string, UserChatPreference> {
  const out = new Map<string, UserChatPreference>();
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return out;

  if (!scoped) {
    const cleanIds = pairs.map((p) => p.deviceId);
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = queryAll<{
      connection_id: string;
      device_id: string;
      chat_jid: string;
      is_favourite: number;
      muted_until_ms: number;
    }>(
      `SELECT connection_id, device_id, chat_jid, is_favourite, muted_until_ms
       FROM user_chat_preferences
       WHERE user_id = ? AND device_id IN (${placeholders})`,
      userId,
      ...cleanIds,
    );
    // Bare device ids: rows are keyed by their OWN scoped triple (see
    // lifecycle-repo.getChatLifecycleMap) — never by the bare pair.
    for (const row of rows) {
      out.set(scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid), {
        is_favourite: row.is_favourite === 1,
        muted_until_ms: normalizeActiveMutedUntil(Number(row.muted_until_ms) || 0, nowMs),
      });
    }
    return out;
  }

  const triple = scopedDevicePairParams(pairs);
  if (!triple) return out;
  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    is_favourite: number;
    muted_until_ms: number;
  }>(
    `SELECT connection_id, device_id, chat_jid, is_favourite, muted_until_ms
     FROM user_chat_preferences
     WHERE user_id = ? AND (connection_id, device_id) IN (${triple.placeholders})`,
    userId,
    ...triple.params,
  );
  const hydrate = (row: {
    is_favourite: number;
    muted_until_ms: number;
  }): UserChatPreference => ({
    is_favourite: row.is_favourite === 1,
    muted_until_ms: normalizeActiveMutedUntil(Number(row.muted_until_ms) || 0, nowMs),
  });
  for (const row of rows) {
    if (!row.connection_id) continue;
    out.set(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), hydrate(row));
  }
  for (const row of rows) {
    if (row.connection_id) continue;
    for (const pair of pairs) {
      if (pair.deviceId !== row.device_id) continue;
      const key = scopedChatKey(pair.connectionId, row.device_id, row.chat_jid);
      if (!out.has(key)) out.set(key, hydrate(row));
    }
  }
  return out;
}

// Phase 1 (multi-gateway): muted keys are scoped by the row's own
// connection_id, so the same (device, chat) muted on two connections
// yields two distinct keys (the frontend looks them up the same way).
export function getUserMutedChatKeys(userId: number, nowMs = Date.now()): string[] {
  const rows = queryAll<{connection_id: string; device_id: string; chat_jid: string}>(
    `SELECT connection_id, device_id, chat_jid
     FROM user_chat_preferences
     WHERE user_id = ? AND (muted_until_ms = -1 OR muted_until_ms > ?)`,
    userId,
    nowMs,
  );
  return rows.map((r) => scopedChatKey(r.connection_id, r.device_id, r.chat_jid));
}

export function setUserChatMute(
  userId: number,
  deviceId: string,
  chatJid: string,
  duration: MuteDuration,
  nowMs = Date.now(),
  connectionId = '',
): number {
  const mutedUntilMs = computeMutedUntilMs(duration, nowMs);
  db.prepare(`
    INSERT INTO user_chat_preferences (connection_id, user_id, device_id, chat_jid, muted_until_ms, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, user_id, device_id, chat_jid) DO UPDATE SET
      muted_until_ms = excluded.muted_until_ms,
      updated_at = excluded.updated_at
  `).run(connectionId, userId, deviceId, chatJid, mutedUntilMs, nowMs);
  return mutedUntilMs;
}

export function setUserChatFavourite(
  userId: number,
  deviceId: string,
  chatJid: string,
  favourite: boolean,
  nowMs = Date.now(),
  connectionId = '',
): boolean {
  db.prepare(`
    INSERT INTO user_chat_preferences (connection_id, user_id, device_id, chat_jid, is_favourite, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, user_id, device_id, chat_jid) DO UPDATE SET
      is_favourite = excluded.is_favourite,
      updated_at = excluded.updated_at
  `).run(connectionId, userId, deviceId, chatJid, favourite ? 1 : 0, nowMs);
  return favourite;
}

export interface ChatListSummary {
  id: number;
  name: string;
  chat_count: number;
  created_at: string;
  updated_at: string;
}

export function listChatListsForUser(userId: number): ChatListSummary[] {
  return queryAll<ChatListSummary>(
    `SELECT l.id,
            l.name,
            COUNT(i.chat_jid) AS chat_count,
            l.created_at,
            l.updated_at
     FROM chat_lists l
     LEFT JOIN chat_list_items i ON i.list_id = l.id
     WHERE l.user_id = ?
     GROUP BY l.id
     ORDER BY l.id ASC`,
    userId,
  ).map((r) => ({
    ...r,
    chat_count: Number(r.chat_count) || 0,
  }));
}

export function createChatListForUser(userId: number, rawName: string): ChatListSummary {
  const name = rawName.trim();
  if (!name) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'اسم القائمة مطلوب');
  }
  const existing = queryOne<{id: number}>(
    'SELECT id FROM chat_lists WHERE user_id = ? AND name = ? COLLATE NOCASE',
    userId,
    name,
  );
  if (existing) {
    throw new GowaError(409, 'DUPLICATE_LIST_NAME', 'توجد قائمة بهذا الاسم بالفعل');
  }
  const countRow = queryOne<{total: number}>(
    'SELECT COUNT(*) AS total FROM chat_lists WHERE user_id = ?',
    userId,
  );
  if ((countRow?.total ?? 0) >= 50) {
    throw new GowaError(400, 'LIST_LIMIT_REACHED', 'تم الوصول للحد الأقصى لعدد القوائم (50)');
  }

  const nowIso = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO chat_lists (user_id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(userId, name, nowIso, nowIso);
  return {
    id: Number(info.lastInsertRowid),
    name,
    chat_count: 0,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export function deleteChatListForUser(userId: number, listId: number): boolean {
  const info = db
    .prepare('DELETE FROM chat_lists WHERE id = ? AND user_id = ?')
    .run(listId, userId);
  return info.changes > 0;
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — SQL and keys
 * unchanged) or scoped (connection, device) pairs (scoped keys, exact
 * row wins, '' row fills requested connections without an exact row —
 * see getChatDeviceStatesMap above).
 */
export function getUserChatListMemberships(
  userId: number,
  deviceIds: string[] | ScopedDeviceRef[],
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return out;

  if (!scoped) {
    const cleanIds = pairs.map((p) => p.deviceId);
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = queryAll<{connection_id: string; list_id: number; device_id: string; chat_jid: string}>(
      `SELECT i.connection_id, i.list_id, i.device_id, i.chat_jid
       FROM chat_list_items i
       INNER JOIN chat_lists l ON l.id = i.list_id
       WHERE l.user_id = ? AND i.device_id IN (${placeholders})
       ORDER BY i.list_id ASC`,
      userId,
      ...cleanIds,
    );
    // Bare device ids: rows are keyed by their OWN scoped triple (see
    // lifecycle-repo.getChatLifecycleMap) — never by the bare pair.
    for (const row of rows) {
      const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
      const existing = out.get(key);
      if (existing) existing.push(row.list_id);
      else out.set(key, [row.list_id]);
    }
    return out;
  }

  const triple = scopedDevicePairParams(pairs);
  if (!triple) return out;
  const rows = queryAll<{connection_id: string; list_id: number; device_id: string; chat_jid: string}>(
    `SELECT i.connection_id, i.list_id, i.device_id, i.chat_jid
     FROM chat_list_items i
     INNER JOIN chat_lists l ON l.id = i.list_id
     WHERE l.user_id = ? AND (i.connection_id, i.device_id) IN (${triple.placeholders})
     ORDER BY i.list_id ASC`,
    userId,
    ...triple.params,
  );
  const add = (key: string, listId: number): void => {
    const existing = out.get(key);
    if (existing) {
      if (!existing.includes(listId)) existing.push(listId);
    } else {
      out.set(key, [listId]);
    }
  };
  for (const row of rows) {
    if (!row.connection_id) continue;
    add(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row.list_id);
  }
  for (const row of rows) {
    if (row.connection_id) continue;
    for (const pair of pairs) {
      if (pair.deviceId !== row.device_id) continue;
      add(scopedChatKey(pair.connectionId, row.device_id, row.chat_jid), row.list_id);
    }
  }
  return out;
}

export function setChatListMembership(
  userId: number,
  deviceId: string,
  chatJid: string,
  listIds: number[],
  // Task 0.3 (X1): no '' default — the caller must pass the resolved
  // write connection so a list assignment can never stamp '' again.
  connectionId: string,
): number[] {
  const uniqueIds = Array.from(new Set(listIds.filter((id) => Number.isInteger(id) && id > 0)));
  const ownedRows = queryAll<{id: number}>('SELECT id FROM chat_lists WHERE user_id = ?', userId);
  const ownedSet = new Set(ownedRows.map((r) => r.id));

  for (const id of uniqueIds) {
    if (!ownedSet.has(id)) {
      throw new GowaError(404, 'LIST_NOT_FOUND', 'إحدى القوائم المحددة غير موجودة');
    }
  }

  const nowMs = Date.now();
  return withImmediateTransaction(() => {
    db.prepare(
      `DELETE FROM chat_list_items
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
         AND list_id IN (SELECT id FROM chat_lists WHERE user_id = ?)`,
    ).run(connectionId, deviceId, chatJid, userId);

    const insertStmt = db.prepare(
      `INSERT INTO chat_list_items (connection_id, list_id, device_id, chat_jid, added_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const id of uniqueIds) {
      insertStmt.run(connectionId, id, deviceId, chatJid, nowMs);
    }
    return uniqueIds;
  });
}
