import type {Router} from 'express';
import {GowaError} from '../gowa-client.ts';
import {buildGowaAssetUrl, GOWA_MEDIA_ROUTE, sendGowaAsset} from '../media-access.ts';
import {
  handleRouteError,
  readRequestConnectionId,
  requireAnyPermission,
  requireAuth,
} from '../middleware/auth.ts';
import {
  assertInboxChatContentAccess,
  assertInboxChatReadAccess,
  assertInboxDeviceAccess,
} from '../middleware/inbox-guard.ts';
import {hasDeviceAccess} from '../rbac.ts';
import {resolveOwnedDeviceConnection} from '../services/gateway-binding.ts';
import {resolveAndCacheAvatar, resolveChatMediaDownload, resolveChatMediaThumbnail} from '../services/inbox-media.ts';
import type {AuthedRequest} from '../types.ts';

export function registerInboxMediaRoutes(router: Router): void {
  router.get(
    '/api/unified/media/download',
    requireAuth,
    requireAnyPermission(['chats:read', 'misc:status.read', 'groups:read']),
    async (req: AuthedRequest, res) => {
      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
      const messageId = typeof req.query.messageId === 'string' ? req.query.messageId.trim() : '';
      const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
      if (!deviceId || !messageId || !phone) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'معلمات الوسائط غير مكتملة'});
        return;
      }

      try {
        // Task 2.7 (U13): the same device id on two gateways is
        // ambiguous without the connection — thread it through the
        // guards and the resolution, never re-resolve by bare id.
        const requestedConnectionId = readRequestConnectionId(req);
        assertInboxChatReadAccess(
          req.user,
          deviceId,
          phone,
          'ليس لديك صلاحية الوصول إلى هذه الوسائط',
          requestedConnectionId,
        );
        assertInboxChatContentAccess(req.user!, deviceId, phone, requestedConnectionId);

        // Task 1.5 (S2): resolve the caller's own connection and bind
        // the issued proxy URL to it (signed — see media-access.ts),
        // so /api/unified/media/file serves the asset from that
        // gateway only.
        const connectionId = resolveOwnedDeviceConnection(
          req.user!,
          deviceId,
          requestedConnectionId,
        );
        const resolved = await resolveChatMediaDownload(deviceId, phone, messageId, connectionId);
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: {
            message_id: messageId,
            media_type: resolved.mediaType,
            filename: resolved.filename,
            file_size: resolved.fileSize,
            ...resolved.downloaded,
            file_path: resolved.filePath,
            proxy_url: buildGowaAssetUrl(GOWA_MEDIA_ROUTE, deviceId, phone, resolved.filePath, undefined, connectionId),
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/unified/media/thumbnail',
    requireAuth,
    requireAnyPermission(['chats:read', 'misc:status.read', 'groups:read']),
    async (req: AuthedRequest, res) => {
      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
      const messageId = typeof req.query.messageId === 'string' ? req.query.messageId.trim() : '';
      const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
      if (!deviceId || !messageId || !phone) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'معلمات الوسائط غير مكتملة'});
        return;
      }

      try {
        // Task 2.7 (U13): same pair threading as the download above.
        const requestedConnectionId = readRequestConnectionId(req);
        assertInboxChatReadAccess(
          req.user,
          deviceId,
          phone,
          'ليس لديك صلاحية الوصول إلى هذه الوسائط',
          requestedConnectionId,
        );
        assertInboxChatContentAccess(req.user!, deviceId, phone, requestedConnectionId);

        // Task 1.5 (S2): the thumbnail is fetched from the caller's
        // own connection, like the download above.
        const connectionId = resolveOwnedDeviceConnection(
          req.user!,
          deviceId,
          requestedConnectionId,
        );
        const thumbnail = await resolveChatMediaThumbnail(deviceId, phone, messageId, connectionId);
        res.setHeader('Content-Type', thumbnail.contentType);
        res.setHeader('Content-Length', String(thumbnail.buffer.byteLength));
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.setHeader('X-Thumbnail-Width', String(thumbnail.width));
        res.setHeader('X-Thumbnail-Height', String(thumbnail.height));
        res.send(thumbnail.buffer);
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    GOWA_MEDIA_ROUTE,
    requireAuth,
    requireAnyPermission(['chats:read', 'misc:status.read', 'misc:channels.manage', 'groups:read']),
    async (req: AuthedRequest, res) => {
      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
      const chatJid = typeof req.query.chatJid === 'string' ? req.query.chatJid.trim() : '';
      try {
        if (!deviceId) {
          throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الحساب مطلوب');
        }
        if (!chatJid) {
          throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية الوصول إلى هذه الوسائط');
        }
        // Task 2.7 (U13): the signed URL binds the asset to one
        // connection — the guards must check that pair, or a
        // duplicated device id fails here with AMBIGUOUS after the
        // download already succeeded.
        const signedConnectionId =
          typeof req.query.connectionId === 'string' ? req.query.connectionId.trim() : '';
        const guardConnectionId = signedConnectionId || readRequestConnectionId(req);
        assertInboxChatReadAccess(
          req.user,
          deviceId,
          chatJid,
          'ليس لديك صلاحية الوصول إلى هذه الوسائط',
          guardConnectionId,
        );
        assertInboxChatContentAccess(req.user!, deviceId, chatJid, guardConnectionId);
        // Task 1.5 (S2): the asset is served from the connection the
        // signed URL was issued for — the download route bound it
        // there, and the HMAC covers it, so it cannot be swapped to
        // another gateway. The requester must still hold that pair
        // (a URL issued to someone else is useless here). Legacy
        // signed URLs carry no connection: resolve the caller's own.
        let connectionId: string;
        if (signedConnectionId) {
          if (!hasDeviceAccess(req.user!, deviceId, signedConnectionId)) {
            throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
          }
          connectionId = signedConnectionId;
        } else {
          connectionId = resolveOwnedDeviceConnection(
            req.user!,
            deviceId,
            readRequestConnectionId(req),
          );
        }
        await sendGowaAsset(req, res, GOWA_MEDIA_ROUTE, deviceId, chatJid, connectionId);
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/unified/avatar',
    requireAuth,
    requireAnyPermission(['chats:read', 'groups:read', 'accounts:read', 'misc:status.read']),
    async (req: AuthedRequest, res) => {
      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
      const jid = typeof req.query.jid === 'string' ? req.query.jid.trim() : '';
      const force = req.query.force === 'true';

      try {
        if (!deviceId || !jid) {
          res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف الحساب والمستلم مطلوبان'});
          return;
        }
        // Task 2.7 (U13): the avatar is fetched from the caller's own
        // connection, never a guessed one.
        const requestedConnectionId = readRequestConnectionId(req);
        assertInboxDeviceAccess(req.user, deviceId, requestedConnectionId);
        if (jid === 'status@broadcast') {
          res.status(204).end();
          return;
        }

        const connectionId = resolveOwnedDeviceConnection(
          req.user!,
          deviceId,
          requestedConnectionId,
        );
        const resolved = await resolveAndCacheAvatar(deviceId, jid, force, connectionId);
        if (resolved && resolved.status === 'ok' && resolved.image_blob && resolved.image_blob.byteLength > 0) {
          res.setHeader('Content-Type', resolved.content_type || 'image/jpeg');
          res.send(Buffer.from(resolved.image_blob));
          return;
        }
        res.status(204).end();
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );
}
