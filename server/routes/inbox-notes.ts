import type {Router} from 'express';
import {
  createConversationNote,
  deleteConversationNote,
  getConversationNoteById,
  getDeletedChat,
  listConversationNotes,
  listNoteEditHistory,
  updateConversationNote,
} from '../db.ts';
import {
  handleRouteError,
  readRequestConnectionId,
  requireAnyPermission,
  requireAuth,
  requireDeviceParamAccess,
  requirePermission,
} from '../middleware/auth.ts';
import {
  assertCanDeleteNote,
  assertCanEditNote,
  requireInboxChatAccess,
} from '../middleware/inbox-guard.ts';
import {decodeRouteParam} from '../security.ts';
import {recordChatActionEvent} from '../db/lifecycle-repo.ts';
import {getChatContentAccessState} from '../services/chat-lifecycle.ts';
import {resolveWriteConnectionIdStrict} from '../services/gateway-binding.ts';
import type {AuthedRequest} from '../types.ts';
import {
  conversationNoteCreateSchema,
  conversationNotePatchSchema,
  parsePositiveIntId,
  parseSchema,
} from '../validation/schemas.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export function registerInboxNoteRoutes(router: Router, wsBridge: GowaWsBridge): void {
  router.get(
    '/api/unified/chats/:deviceId/:jid/notes',
    requireAuth,
    requirePermission('notes', 'read'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      try {
        // Stage 6 convergence: notes are per-connection — resolve the
        // scope strictly (400 when the device is known on several
        // connections and none was given) and read that scope only.
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const access = getChatContentAccessState(req.user!, deviceId, chatJid, connectionId);
        if (!access.allowed) {
          res.json({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              notes: [],
              total: 0,
              content_redacted: true,
              redaction_reason: access.reason,
            },
          });
          return;
        }
        const notes = listConversationNotes(deviceId, chatJid, connectionId);
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: {notes, total: notes.length},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  // P2-7: edit history of one note (editor + time + before/after).
  router.get(
    '/api/unified/chats/:deviceId/:jid/notes/:noteId/history',
    requireAuth,
    requirePermission('notes', 'read'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      try {
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const access = getChatContentAccessState(req.user!, deviceId, chatJid, connectionId);
        if (!access.allowed) {
          res.json({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              history: [],
              total: 0,
              content_redacted: true,
              redaction_reason: access.reason,
            },
          });
          return;
        }
        const noteId = parsePositiveIntId(req.params.noteId, 'معرّف الملاحظة');
        const existing = getConversationNoteById(noteId, deviceId, chatJid, connectionId);
        if (!existing) {
          res.status(404).json({code: 'NOT_FOUND', message: 'الملاحظة غير موجودة'});
          return;
        }
        const history = listNoteEditHistory(noteId, deviceId, chatJid, connectionId);
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: {history, total: history.length},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/notes',
    requireAuth,
    requirePermission('notes', 'write'),
    requireInboxChatAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        // Re-review round 3, fix 3: writing a note on a deleted chat
        // 404s before any write (note row + note_added lifecycle event).
        if (getDeletedChat(connectionId, deviceId, chatJid)) {
          res.status(404).json({code: 'CHAT_DELETED', message: 'المحادثة محذوفة'});
          return;
        }
        const parsed = parseSchema(conversationNoteCreateSchema, req.body ?? {});
        const note = createConversationNote({
          deviceId,
          chatJid,
          createdById: req.user!.id,
          createdByName: req.user!.display_name,
          content: parsed.content,
          isPinned: parsed.is_pinned === true,
          connectionId,
        });
        // P2-11: the add shows as a system line in the chat timeline
        // (recorded server-side, with a short excerpt of the note text).
        recordChatActionEvent({
          deviceId,
          chatJid,
          connectionId,
          eventType: 'note_added',
          actorUserId: req.user!.id,
          actorName: req.user!.display_name,
          note: parsed.content.slice(0, 200),
        });
        wsBridge.broadcast({
          code: 'CONVERSATION_NOTE_UPDATED',
          message: 'created',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid, note_id: note.id},
        });
        res.status(201).json({code: 'SUCCESS', message: 'تمت إضافة الملاحظة', results: note});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.patch(
    '/api/unified/chats/:deviceId/:jid/notes/:noteId',
    requireAuth,
    requirePermission('notes', 'write'),
    requireInboxChatAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const noteId = parsePositiveIntId(req.params.noteId, 'معرّف الملاحظة');
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        // Re-review round 3, fix 3: same tombstone guard as the create
        // — before the note lookup, so a deleted chat answers
        // CHAT_DELETED even when the note row itself is already gone.
        if (getDeletedChat(connectionId, deviceId, chatJid)) {
          res.status(404).json({code: 'CHAT_DELETED', message: 'المحادثة محذوفة'});
          return;
        }

        const existing = getConversationNoteById(noteId, deviceId, chatJid, connectionId);
        if (!existing) {
          res.status(404).json({code: 'NOT_FOUND', message: 'الملاحظة غير موجودة'});
          return;
        }

        const parsed = parseSchema(conversationNotePatchSchema, req.body ?? {});
        const hasContent = parsed.content !== undefined;
        const hasPin = typeof parsed.is_pinned === 'boolean';

        assertCanEditNote(req.user!, existing, hasContent);

        const updated = updateConversationNote(
          noteId,
          deviceId,
          chatJid,
          {
            content: parsed.content,
            is_pinned: hasPin ? Boolean(parsed.is_pinned) : undefined,
          },
          // P2-7: the editor is recorded with the history row.
          {id: req.user!.id, name: req.user!.display_name},
          connectionId,
        );
        // P2-11: a content change shows as a system line. A pin-only
        // toggle is not a content edit — it records nothing (no noise).
        if (parsed.content !== undefined && parsed.content !== existing.content) {
          recordChatActionEvent({
            deviceId,
            chatJid,
            connectionId,
            eventType: 'note_edited',
            actorUserId: req.user!.id,
            actorName: req.user!.display_name,
            note: parsed.content.slice(0, 200),
          });
        }
        wsBridge.broadcast({
          code: 'CONVERSATION_NOTE_UPDATED',
          message: 'updated',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid, note_id: noteId},
        });
        res.json({code: 'SUCCESS', message: 'تم تحديث الملاحظة', results: updated});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.delete(
    '/api/unified/chats/:deviceId/:jid/notes/:noteId',
    requireAuth,
    requireAnyPermission(['notes:write', 'notes:delete']),
    requireInboxChatAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const noteId = parsePositiveIntId(req.params.noteId, 'معرّف الملاحظة');
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        // Re-review round 3, fix 3: same tombstone guard as the create
        // — before the note lookup or the delete.
        if (getDeletedChat(connectionId, deviceId, chatJid)) {
          res.status(404).json({code: 'CHAT_DELETED', message: 'المحادثة محذوفة'});
          return;
        }

        const existing = getConversationNoteById(noteId, deviceId, chatJid, connectionId);
        if (!existing) {
          res.status(404).json({code: 'NOT_FOUND', message: 'الملاحظة غير موجودة'});
          return;
        }
        assertCanDeleteNote(req.user!, existing);

        deleteConversationNote(noteId, deviceId, chatJid, connectionId);
        // P2-11: the deletion shows as a system line carrying an excerpt
        // of the deleted text, so the removal itself leaves a trace.
        recordChatActionEvent({
          deviceId,
          chatJid,
          connectionId,
          eventType: 'note_deleted',
          actorUserId: req.user!.id,
          actorName: req.user!.display_name,
          note: existing.content.slice(0, 200),
        });
        wsBridge.broadcast({
          code: 'CONVERSATION_NOTE_UPDATED',
          message: 'deleted',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid, note_id: noteId},
        });
        res.json({code: 'SUCCESS', message: 'تم حذف الملاحظة'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );
}
