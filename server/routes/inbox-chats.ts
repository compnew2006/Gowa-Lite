import type {Router} from 'express';
import {
  clearChatHistoryInDb,
  deleteChatInDb,
  setChatArchiveOverride,
  setChatBlockedState,
  setChatPinState,
  setUserChatFavourite,
  setUserChatMute,
  markChatReadForUser,
  markChatUnreadForUser,
} from '../db.ts';
import {
  handleRouteError,
  readRequestConnectionId,
  requireAuth,
  requireDeviceParamAccess,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {getChatContentAccessState} from '../services/chat-lifecycle.ts';
import {applyChatStateWithRemoteSync} from '../services/chat-state-sync.ts';
import {resolveWriteConnectionIdStrict} from '../services/gateway-binding.ts';
import {listUnifiedChats} from '../services/unified-chats-service.ts';
import type {AuthedRequest} from '../types.ts';
import {
  chatArchiveBodySchema,
  chatBlockBodySchema,
  chatFavouriteBodySchema,
  chatMuteBodySchema,
  chatPinBodySchema,
  chatUnreadBodySchema,
  parseSchema,
} from '../validation/schemas.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export function registerInboxChatRoutes(router: Router, wsBridge: GowaWsBridge): void {
  router.get(
    '/api/unified/chats',
    requireAuth,
    requirePermission('chats', 'read'),
    async (req: AuthedRequest, res) => {
      try {
        const results = await listUnifiedChats({
          user: req.user!,
          queryParams: req.query as Record<string, unknown>,
          wsBridge,
        });
        res.json({code: 'SUCCESS', message: 'ok', results});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/read',
    requireAuth,
    requirePermission('chats', 'read'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      try {
        // Stage 6 (F3): resolve the write connection ONCE, strictly — an
        // ambiguous device without connection_id is a 400 here, never a
        // guess; the same scope is used for the access check, the local
        // write and the remote sync below.
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const access = getChatContentAccessState(req.user!, deviceId, chatJid, connectionId);
        if (!access.allowed) {
          res.json({
            code: 'SUCCESS',
            message: 'ok',
            results: {
              chat_jid: chatJid,
              last_read_seq: 0,
              content_redacted: true,
              redaction_reason: access.reason,
            },
          });
          return;
        }
        const lastReadSeq = markChatReadForUser(
          req.user!.id,
          deviceId,
          chatJid,
          connectionId,
        );
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: {chat_jid: chatJid, last_read_seq: lastReadSeq},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/archive',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const {archived} = parseSchema(chatArchiveBodySchema, req.body ?? {});
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));

        const {local: state, syncedRemote} = await applyChatStateWithRemoteSync({
          deviceId,
          connectionId,
          path: `/chat/${encodeURIComponent(chatJid)}/archive`,
          body: {archived},
          applyLocal: () =>
            setChatArchiveOverride(deviceId, chatJid, archived, Date.now(), connectionId),
        });
        wsBridge.broadcast({
          code: 'CHAT_UPDATED',
          message: archived ? 'archived' : 'unarchived',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid},
        });
        res.json({
          code: 'SUCCESS',
          message: archived ? 'تمت أرشفة المحادثة' : 'تم إلغاء أرشفة المحادثة',
          results: {
            chat_jid: chatJid,
            archived: Boolean(state.archived_override),
            synced_remote: syncedRemote,
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/pin',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const {pinned} = parseSchema(chatPinBodySchema, req.body ?? {});
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));

        const {local: state, syncedRemote} = await applyChatStateWithRemoteSync({
          deviceId,
          connectionId,
          path: `/chat/${encodeURIComponent(chatJid)}/pin`,
          body: {pinned},
          applyLocal: () =>
            setChatPinState(deviceId, chatJid, pinned, Date.now(), connectionId),
        });
        wsBridge.broadcast({
          code: 'CHAT_UPDATED',
          message: pinned ? 'pinned' : 'unpinned',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid},
        });
        res.json({
          code: 'SUCCESS',
          message: pinned ? 'تم تثبيت المحادثة' : 'تم إلغاء تثبيت المحادثة',
          results: {
            chat_jid: chatJid,
            is_pinned: state.is_pinned,
            pinned_at_ms: state.pinned_at_ms,
            synced_remote: syncedRemote,
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/mute',
    requireAuth,
    requirePermission('chats', 'read'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const {duration} = parseSchema(chatMuteBodySchema, req.body ?? {});
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const mutedUntilMs = setUserChatMute(
          req.user!.id,
          deviceId,
          chatJid,
          duration,
          Date.now(),
          connectionId,
        );
        res.json({
          code: 'SUCCESS',
          message: duration === 'unmute' ? 'تم إلغاء كتم الإشعارات' : 'تم كتم إشعارات المحادثة',
          results: {chat_jid: chatJid, muted_until_ms: mutedUntilMs},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/unread',
    requireAuth,
    requirePermission('chats', 'read'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const {unread} = parseSchema(chatUnreadBodySchema, req.body ?? {});
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        if (unread) {
          markChatUnreadForUser(req.user!.id, deviceId, chatJid, connectionId);
        } else {
          markChatReadForUser(req.user!.id, deviceId, chatJid, connectionId);
        }
        res.json({
          code: 'SUCCESS',
          message: unread ? 'تم التحديد كغير مقروءة' : 'تم التحديد كمقروءة',
          results: {chat_jid: chatJid, unread},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/favourite',
    requireAuth,
    requirePermission('chats', 'read'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const {favourite} = parseSchema(chatFavouriteBodySchema, req.body ?? {});
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        setUserChatFavourite(
          req.user!.id,
          deviceId,
          chatJid,
          favourite,
          Date.now(),
          connectionId,
        );
        res.json({
          code: 'SUCCESS',
          message: favourite ? 'تمت الإضافة إلى المفضلة' : 'تمت الإزالة من المفضلة',
          results: {chat_jid: chatJid, is_favourite: favourite},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/block',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const {blocked} = parseSchema(chatBlockBodySchema, req.body ?? {});
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const state = setChatBlockedState(deviceId, chatJid, blocked, Date.now(), connectionId);
        wsBridge.broadcast({
          code: 'CHAT_UPDATED',
          message: blocked ? 'blocked' : 'unblocked',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid},
        });
        res.json({
          code: 'SUCCESS',
          message: blocked ? 'تم حظر المحادثة داخل النظام' : 'تم إلغاء حظر المحادثة',
          results: {chat_jid: chatJid, is_blocked: state.is_blocked},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/clear',
    requireAuth,
    requirePermission('chats', 'revoke'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const result = clearChatHistoryInDb(deviceId, chatJid, Date.now(), connectionId);
        wsBridge.broadcast({
          code: 'CHAT_UPDATED',
          message: 'cleared',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid},
        });
        res.json({
          code: 'SUCCESS',
          message: 'تم مسح سجل رسائل المحادثة داخل النظام',
          results: {
            chat_jid: chatJid,
            cleared_before_ms: result.clearedBeforeMs,
            deleted_messages: result.deletedMessages,
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/delete',
    requireAuth,
    requirePermission('chats', 'revoke'),
    requireDeviceParamAccess,
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        const result = deleteChatInDb(deviceId, chatJid, Date.now(), connectionId, {
          userId: req.user!.id,
          userName: req.user!.display_name || req.user!.username,
        });
        wsBridge.broadcast({
          code: 'CHAT_UPDATED',
          message: 'deleted',
          device_id: deviceId,
          connection_id: connectionId,
          result: {chat_jid: chatJid},
        });
        res.json({
          code: 'SUCCESS',
          message: 'تم حذف المحادثة من النظام',
          results: {
            chat_jid: chatJid,
            deleted_before_ms: result.deletedBeforeMs,
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );
}
