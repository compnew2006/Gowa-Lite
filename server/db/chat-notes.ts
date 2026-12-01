/**
 * Conversation notes and their edit history.
 *
 * Split from `server/db/chat-states-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `chat-states-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { db, queryAll, queryOne, withImmediateTransaction } from './connection.ts';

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
