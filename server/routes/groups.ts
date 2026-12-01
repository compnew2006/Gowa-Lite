/**
 * Group routes — thin wiring only (phase 5, task 5.3 / A2).
 *
 * Handler implementations live in `server/services/group-directory-handlers.ts`
 * (unified directory) and `server/services/group-device-handlers.ts`
 * (per-device groups). This file only maps method + path + guards to a
 * handler. No behaviour change.
 */
import type {Router} from 'express';
import {
  createApiRouter,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {
  deduplicateUnifiedDirectoryItems,
  normalizeDirectoryJid,
  resolveGroupMemberCount,
  type RawGowaGroup,
  type RawGowaNewsletter,
  type UnifiedDirectoryAccountRef,
  type UnifiedDirectoryEntry,
} from '../services/group-directory.ts';
import {
  getGroupsUnread,
  listUnifiedGroups,
  markGroupAsRead,
} from '../services/group-directory-handlers.ts';
import {
  createGroupForDevice,
  decideDeviceGroupParticipantRequests,
  exportDeviceGroupParticipants,
  getDeviceGroupInfo,
  getDeviceGroupInviteLink,
  getGroupInfoFromInviteLink,
  joinGroupWithInviteLink,
  leaveDeviceGroup,
  listDeviceGroupParticipantRequests,
  listDeviceGroupParticipants,
  listGroupsForDevice,
  manageDeviceGroupParticipants,
  renameDeviceGroup,
  setDeviceGroupAnnounce,
  setDeviceGroupLocked,
  updateDeviceGroupPhoto,
  updateDeviceGroupTopic,
} from '../services/group-device-handlers.ts';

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

  router.get('/api/unified/groups', requireAuth, requirePermission('groups', 'read'), listUnifiedGroups);
  router.get('/api/unified/groups/unread', requireAuth, requirePermission('groups', 'read'), getGroupsUnread);
  router.post('/api/unified/groups/:deviceId/:jid/read', requireAuth, requirePermission('groups', 'read'), markGroupAsRead);
  router.get('/api/devices/:deviceId/groups', requireAuth, requirePermission('groups', 'read'), listGroupsForDevice);
  router.post('/api/devices/:deviceId/groups', requireAuth, requirePermission('groups', 'write'), createGroupForDevice);
  router.post('/api/devices/:deviceId/groups/join-with-link', requireAuth, requirePermission('groups', 'write'), joinGroupWithInviteLink);
  router.get('/api/devices/:deviceId/groups/info-from-link', requireAuth, requirePermission('groups', 'read'), getGroupInfoFromInviteLink);
  router.get('/api/devices/:deviceId/groups/info', requireAuth, requirePermission('groups', 'read'), getDeviceGroupInfo);
  router.post('/api/devices/:deviceId/groups/leave', requireAuth, requirePermission('groups', 'manage'), leaveDeviceGroup);
  router.get('/api/devices/:deviceId/groups/participants', requireAuth, requirePermission('groups', 'read'), listDeviceGroupParticipants);
  router.get('/api/devices/:deviceId/groups/participants/export', requireAuth, requirePermission('groups', 'read'), exportDeviceGroupParticipants);
  router.post('/api/devices/:deviceId/groups/participants/:action', requireAuth, requirePermission('groups', 'manage'), manageDeviceGroupParticipants);
  router.get('/api/devices/:deviceId/groups/participant-requests', requireAuth, requirePermission('groups', 'read'), listDeviceGroupParticipantRequests);
  router.post('/api/devices/:deviceId/groups/participant-requests/:decision', requireAuth, requirePermission('groups', 'manage'), decideDeviceGroupParticipantRequests);
  router.post('/api/devices/:deviceId/groups/name', requireAuth, requirePermission('groups', 'manage'), renameDeviceGroup);
  router.post('/api/devices/:deviceId/groups/topic', requireAuth, requirePermission('groups', 'manage'), updateDeviceGroupTopic);
  router.post('/api/devices/:deviceId/groups/locked', requireAuth, requirePermission('groups', 'manage'), setDeviceGroupLocked);
  router.post('/api/devices/:deviceId/groups/announce', requireAuth, requirePermission('groups', 'manage'), setDeviceGroupAnnounce);
  router.get('/api/devices/:deviceId/groups/invite-link', requireAuth, requirePermission('groups', 'read'), getDeviceGroupInviteLink);
  router.post('/api/devices/:deviceId/groups/photo', requireAuth, requirePermission('groups', 'manage'), updateDeviceGroupPhoto);

  return router;
}
