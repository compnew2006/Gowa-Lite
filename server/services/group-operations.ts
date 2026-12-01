import {deleteCachedAvatars, markChatReadForUser, type PublicUser} from '../db.ts';
import {GowaError, gowaFetch, gowaFetchRaw} from '../gowa-client.ts';
import {resolveOwnedDeviceConnection} from './gateway-binding.ts';
import {decodeImageUpload} from '../middleware/auth.ts';
import {assertInboxDeviceAccess} from '../middleware/inbox-guard.ts';
import {hasPermission} from '../rbac.ts';
import {extractGowaArray} from '../../shared/gowa-payload.ts';
import {isGroupJid, normalizeWhatsAppJid} from './chat-sync.ts';
import {
  hydrateGroupsFromCache,
  invalidateGroupMetaCache,
  scheduleBackgroundGroupEnrichment,
  type RawGowaGroup,
} from './group-directory.ts';

/**
 * Per-device group operations (phase 3.4): the `/api/devices/:deviceId/groups/*`
 * handler bodies, moved out of the route file behind the same responses.
 * Validation failures throw `GowaError` with the same code/message the
 * route used to answer directly, so `handleRouteError` renders the
 * identical JSON. Every operation asserts device access first; operations
 * that change group state invalidate the group-meta cache afterwards.
 */

function requireGroupId(groupId: string): void {
  if (!groupId) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف المجموعة مطلوب');
  }
}

function parseParticipants(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
}

export async function markGroupRead(params: {
  user: PublicUser;
  deviceId: string;
  rawJid: string;
  connectionId?: string;
}): Promise<{chatJid: string; lastReadSeq: number}> {
  const {user, deviceId, rawJid, connectionId} = params;
  const groupJid = normalizeWhatsAppJid(rawJid) || rawJid;
  assertInboxDeviceAccess(user, deviceId, connectionId);
  if (!groupJid || !isGroupJid(groupJid)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف المجموعة غير صالح');
  }
  const lastReadSeq = markChatReadForUser(user.id, deviceId, groupJid, connectionId ?? '');
  return {chatJid: groupJid, lastReadSeq};
}

export async function listDeviceGroups(params: {
  user: PublicUser;
  deviceId: string;
}): Promise<RawGowaGroup[]> {
  const {user, deviceId} = params;
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const data = await gowaFetch<{data?: RawGowaGroup[]; groups?: RawGowaGroup[]} | RawGowaGroup[] | null>(
    '/user/my/groups',
    {deviceId, connectionId, timeoutMs: 10_000},
  );
  const {groups: enriched, missing} = hydrateGroupsFromCache(
    deviceId,
    extractGowaArray<RawGowaGroup>(data, 'groups'),
    connectionId,
  );
  scheduleBackgroundGroupEnrichment(deviceId, missing, connectionId);
  return enriched;
}

export async function createDeviceGroup(params: {
  user: PublicUser;
  deviceId: string;
  title: string;
  participantsRaw: unknown;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, title, connectionId} = params;
  const participants = parseParticipants(params.participantsRaw);
  if (!title) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'اسم المجموعة مطلوب');
  }
  assertInboxDeviceAccess(user, deviceId, connectionId);
  const resolvedConnectionId = resolveOwnedDeviceConnection(user, deviceId, connectionId);
  const result = await gowaFetch('/group', {
    method: 'POST',
    deviceId,
    connectionId: resolvedConnectionId,
    body: {title, participants},
  });
  invalidateGroupMetaCache(deviceId, undefined, resolvedConnectionId);
  return result;
}

export async function joinGroupWithLink(params: {
  user: PublicUser;
  deviceId: string;
  link: string;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, link, connectionId: requestedConnectionId} = params;
  if (!link) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'رابط الدعوة مطلوب');
  }
  assertInboxDeviceAccess(user, deviceId, requestedConnectionId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId, requestedConnectionId);
  const result = await gowaFetch('/group/join-with-link', {
    method: 'POST',
    deviceId,
    connectionId,
    body: {link},
  });
  invalidateGroupMetaCache(deviceId, undefined, connectionId);
  return result;
}

export async function getGroupInfoFromLink(params: {
  user: PublicUser;
  deviceId: string;
  link: string;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, link, connectionId: requestedConnectionId} = params;
  if (!link) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'رابط الدعوة مطلوب');
  }
  assertInboxDeviceAccess(user, deviceId, requestedConnectionId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId, requestedConnectionId);
  return gowaFetch('/group/info-from-link', {
    deviceId,
    connectionId,
    query: {link},
  });
}

export async function getGroupInfo(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, groupId, connectionId: requestedConnectionId} = params;
  requireGroupId(groupId);
  assertInboxDeviceAccess(user, deviceId, requestedConnectionId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId, requestedConnectionId);
  return gowaFetch('/group/info', {
    deviceId,
    connectionId,
    query: {group_id: groupId},
  });
}

export async function leaveGroup(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
}): Promise<void> {
  const {user, deviceId, groupId} = params;
  requireGroupId(groupId);
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  await gowaFetch('/group/leave', {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
}

export async function listGroupParticipants(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, groupId, connectionId: requestedConnectionId} = params;
  requireGroupId(groupId);
  assertInboxDeviceAccess(user, deviceId, requestedConnectionId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId, requestedConnectionId);
  return gowaFetch('/group/participants', {
    deviceId,
    connectionId,
    query: {group_id: groupId},
  });
}

export async function exportGroupParticipants(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
}): Promise<{contentType: string; buffer: Buffer; filename?: string}> {
  const {user, deviceId, groupId} = params;
  requireGroupId(groupId);
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  return gowaFetchRaw('/group/participants/export', {
    deviceId,
    connectionId,
    query: {group_id: groupId},
  });
}

const PARTICIPANT_ACTION_PATHS: Record<string, string> = {
  add: '/group/participants',
  remove: '/group/participants/remove',
  promote: '/group/participants/promote',
  demote: '/group/participants/demote',
};

export async function manageGroupParticipants(params: {
  user: PublicUser;
  deviceId: string;
  action: string;
  groupId: string;
  participantsRaw: unknown;
}): Promise<unknown> {
  const {user, deviceId, action, groupId} = params;
  const participants = parseParticipants(params.participantsRaw);
  const upstream = PARTICIPANT_ACTION_PATHS[action];
  if (!upstream) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'إجراء المشاركين غير صالح');
  }
  if (!groupId || participants.length === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'بيانات المجموعة والأعضاء مطلوبة');
  }
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch(upstream, {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId, participants},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
  return result;
}

export async function listParticipantRequests(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, groupId, connectionId: requestedConnectionId} = params;
  requireGroupId(groupId);
  assertInboxDeviceAccess(user, deviceId, requestedConnectionId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId, requestedConnectionId);
  const result = await gowaFetch('/group/participant-requests', {
    deviceId,
    connectionId,
    query: {group_id: groupId},
  });
  return result ?? [];
}

export async function decideParticipantRequests(params: {
  user: PublicUser;
  deviceId: string;
  decision: string;
  groupId: string;
  participantsRaw: unknown;
}): Promise<unknown> {
  const {user, deviceId, decision, groupId} = params;
  const participants = parseParticipants(params.participantsRaw);
  if (decision !== 'approve' && decision !== 'reject') {
    throw new GowaError(400, 'VALIDATION_ERROR', 'قرار غير صالح');
  }
  if (!groupId || participants.length === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'بيانات الطلب غير مكتملة');
  }
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch(`/group/participant-requests/${decision}`, {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId, participants},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
  return result;
}

export async function renameGroup(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  name: string;
}): Promise<unknown> {
  const {user, deviceId, groupId, name} = params;
  if (!groupId || !name) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف المجموعة والاسم مطلوبان');
  }
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch('/group/name', {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId, name},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
  return result;
}

export async function updateGroupTopic(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  topic: string;
}): Promise<unknown> {
  const {user, deviceId, groupId, topic} = params;
  if (!groupId) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف المجموعة مطلوب');
  }
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch('/group/topic', {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId, topic},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
  return result;
}

export async function setGroupLocked(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  locked: unknown;
}): Promise<unknown> {
  const {user, deviceId, groupId, locked} = params;
  if (!groupId || typeof locked !== 'boolean') {
    throw new GowaError(400, 'VALIDATION_ERROR', 'بيانات القفل غير مكتملة');
  }
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch('/group/locked', {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId, locked},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
  return result;
}

export async function setGroupAnnounce(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  announce: unknown;
}): Promise<unknown> {
  const {user, deviceId, groupId, announce} = params;
  if (!groupId || typeof announce !== 'boolean') {
    throw new GowaError(400, 'VALIDATION_ERROR', 'بيانات وضع الإعلانات غير مكتملة');
  }
  assertInboxDeviceAccess(user, deviceId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch('/group/announce', {
    method: 'POST',
    deviceId,
    connectionId,
    body: {group_id: groupId, announce},
  });
  invalidateGroupMetaCache(deviceId, groupId, connectionId);
  return result;
}

export async function getGroupInviteLink(params: {
  user: PublicUser;
  deviceId: string;
  groupId: string;
  reset: boolean;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, groupId, reset, connectionId: requestedConnectionId} = params;
  if (!groupId) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف المجموعة مطلوب');
  }
  if (reset && !hasPermission(user, 'groups', 'manage')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية إعادة تعيين رابط دعوة المجموعة');
  }
  assertInboxDeviceAccess(user, deviceId, requestedConnectionId);
  const connectionId = resolveOwnedDeviceConnection(user, deviceId, requestedConnectionId);
  return gowaFetch('/group/invite-link', {
    deviceId,
    connectionId,
    query: {group_id: groupId, reset: reset ? true : undefined},
  });
}

export interface GroupPhotoInput {
  group_id?: unknown;
  filename?: unknown;
  mimeType?: unknown;
  dataBase64?: unknown;
}

export async function updateGroupPhoto(params: {
  user: PublicUser;
  deviceId: string;
  body: GroupPhotoInput;
}): Promise<unknown> {
  const {user, deviceId, body} = params;
  const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
  if (!groupId) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف المجموعة مطلوب');
  }
  assertInboxDeviceAccess(user, deviceId);
  const form = new FormData();
  form.append('group_id', groupId);
  if (body.dataBase64) {
    const {filename, blob} = decodeImageUpload(body.filename, body.mimeType, body.dataBase64);
    form.append('photo', blob, filename);
  }
  const connectionId = resolveOwnedDeviceConnection(user, deviceId);
  const result = await gowaFetch('/group/photo', {
    method: 'POST',
    deviceId,
    connectionId,
    formData: form,
  });
  deleteCachedAvatars(deviceId, groupId);
  return result;
}
