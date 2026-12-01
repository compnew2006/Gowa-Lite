import type {Router} from 'express';
import {getGroupUnreadSummaryForUser} from '../db.ts';
import {
  createApiRouter,
  handleRouteError,
  readRequestConnectionId,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {isAdminSubject} from '../rbac.ts';
import {decodeRouteParam} from '../security.ts';
import {
  deduplicateUnifiedDirectoryItems,
  listUnifiedDirectory,
  normalizeDirectoryJid,
  resolveGroupMemberCount,
  type RawGowaGroup,
  type RawGowaNewsletter,
  type UnifiedDirectoryAccountRef,
  type UnifiedDirectoryEntry,
} from '../services/group-directory.ts';
import {
  createDeviceGroup,
  decideParticipantRequests,
  exportGroupParticipants,
  getGroupInfo,
  getGroupInfoFromLink,
  getGroupInviteLink,
  joinGroupWithLink,
  leaveGroup,
  listDeviceGroups,
  listGroupParticipants,
  listParticipantRequests,
  manageGroupParticipants,
  markGroupRead,
  renameGroup,
  setGroupAnnounce,
  setGroupLocked,
  updateGroupPhoto,
  updateGroupTopic,
} from '../services/group-operations.ts';
import type {AuthedRequest} from '../types.ts';

export {
  deduplicateUnifiedDirectoryItems,
  normalizeDirectoryJid,
  resolveGroupMemberCount,
  type RawGowaGroup,
  type RawGowaNewsletter,
  type UnifiedDirectoryAccountRef,
  type UnifiedDirectoryEntry,
};

export function registerGroupRoutes(): Router {
  const router = createApiRouter();

  router.get(
    '/api/unified/groups',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const filterDeviceIdsRaw =
        typeof req.query.deviceIds === 'string' ? req.query.deviceIds.trim() : '';
      try {
        const results = await listUnifiedDirectory({user: req.user!, filterDeviceIdsRaw});
        res.json({code: 'SUCCESS', message: 'ok', results});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/unified/groups/unread',
    requireAuth,
    requirePermission('groups', 'read'),
    (req: AuthedRequest, res) => {
      try {
        const user = req.user!;
        const deviceIds =
          !isAdminSubject(user) && user.allowed_device_ids.length > 0
            ? user.allowed_device_ids
            : undefined;
        const summary = getGroupUnreadSummaryForUser(user, deviceIds);
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: {
            total_unread: summary.totalUnread,
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/groups/:deviceId/:jid/read',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const rawJid = decodeRouteParam(req.params.jid);
      try {
        const {chatJid, lastReadSeq} = await markGroupRead({
          user: req.user!,
          deviceId,
          rawJid,
          connectionId: readRequestConnectionId(req),
        });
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

  router.get(
    '/api/devices/:deviceId/groups',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      try {
        const results = await listDeviceGroups({user: req.user!, deviceId});
        res.json({code: 'SUCCESS', message: 'ok', results});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups',
    requireAuth,
    requirePermission('groups', 'write'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {title?: unknown; participants?: unknown};
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      try {
        const result = await createDeviceGroup({
          user: req.user!,
          deviceId,
          title,
          participantsRaw: body.participants,
        });
        res.status(201).json({code: 'SUCCESS', message: 'تم إنشاء المجموعة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/join-with-link',
    requireAuth,
    requirePermission('groups', 'write'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {link?: unknown};
      const link = typeof body.link === 'string' ? body.link.trim() : '';
      try {
        const result = await joinGroupWithLink({
          user: req.user!,
          deviceId,
          link,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'تم الانضمام للمجموعة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/groups/info-from-link',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const link = typeof req.query.link === 'string' ? req.query.link.trim() : '';
      try {
        const result = await getGroupInfoFromLink({
          user: req.user!,
          deviceId,
          link,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/groups/info',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const groupId = typeof req.query.group_id === 'string' ? req.query.group_id.trim() : '';
      try {
        const result = await getGroupInfo({
          user: req.user!,
          deviceId,
          groupId,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/leave',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {group_id?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      try {
        await leaveGroup({user: req.user!, deviceId, groupId});
        res.json({code: 'SUCCESS', message: 'تمت مغادرة المجموعة'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/groups/participants',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const groupId = typeof req.query.group_id === 'string' ? req.query.group_id.trim() : '';
      try {
        const result = await listGroupParticipants({
          user: req.user!,
          deviceId,
          groupId,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/groups/participants/export',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const groupId = typeof req.query.group_id === 'string' ? req.query.group_id.trim() : '';
      try {
        const asset = await exportGroupParticipants({user: req.user!, deviceId, groupId});
        res.setHeader('Content-Type', asset.contentType || 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="participants.csv"');
        res.send(asset.buffer);
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/participants/:action',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const action = req.params.action;
      const body = req.body as {group_id?: unknown; participants?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      try {
        const result = await manageGroupParticipants({
          user: req.user!,
          deviceId,
          action,
          groupId,
          participantsRaw: body.participants,
        });
        res.json({code: 'SUCCESS', message: 'تم تنفيذ الإجراء', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/groups/participant-requests',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const groupId = typeof req.query.group_id === 'string' ? req.query.group_id.trim() : '';
      try {
        const result = await listParticipantRequests({
          user: req.user!,
          deviceId,
          groupId,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result ?? []});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/participant-requests/:decision',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const decision = req.params.decision;
      const body = req.body as {group_id?: unknown; participants?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      try {
        const result = await decideParticipantRequests({
          user: req.user!,
          deviceId,
          decision,
          groupId,
          participantsRaw: body.participants,
        });
        res.json({code: 'SUCCESS', message: 'تم تنفيذ الطلب', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/name',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {group_id?: unknown; name?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      try {
        const result = await renameGroup({user: req.user!, deviceId, groupId, name});
        res.json({code: 'SUCCESS', message: 'تم تحديث اسم المجموعة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/topic',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {group_id?: unknown; topic?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      const topic = typeof body.topic === 'string' ? body.topic : '';
      try {
        const result = await updateGroupTopic({user: req.user!, deviceId, groupId, topic});
        res.json({code: 'SUCCESS', message: 'تم تحديث وصف المجموعة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/locked',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {group_id?: unknown; locked?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      try {
        const result = await setGroupLocked({user: req.user!, deviceId, groupId, locked: body.locked});
        res.json({code: 'SUCCESS', message: 'تم تحديث إعداد القفل', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/announce',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {group_id?: unknown; announce?: unknown};
      const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
      try {
        const result = await setGroupAnnounce({user: req.user!, deviceId, groupId, announce: body.announce});
        res.json({code: 'SUCCESS', message: 'تم تحديث وضع الإعلانات', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/groups/invite-link',
    requireAuth,
    requirePermission('groups', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const groupId = typeof req.query.group_id === 'string' ? req.query.group_id.trim() : '';
      const reset = req.query.reset === 'true';
      try {
        const result = await getGroupInviteLink({
          user: req.user!,
          deviceId,
          groupId,
          reset,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/groups/photo',
    requireAuth,
    requirePermission('groups', 'manage'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      try {
        const result = await updateGroupPhoto({
          user: req.user!,
          deviceId,
          body: req.body as {
            group_id?: unknown;
            filename?: unknown;
            mimeType?: unknown;
            dataBase64?: unknown;
          },
        });
        res.json({code: 'SUCCESS', message: 'تم تحديث صورة المجموعة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
