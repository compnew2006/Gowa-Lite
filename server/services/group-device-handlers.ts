/**
 * Device-group route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/groups.ts` — the register function
 * there only wires these handlers now. No behaviour change: each handler
 * still validates, calls its service, and answers exactly as before.
 */
import type {Response} from 'express';
import {handleRouteError, readRequestConnectionId} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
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
  renameGroup,
  setGroupAnnounce,
  setGroupLocked,
  updateGroupPhoto,
  updateGroupTopic,
} from './group-operations.ts';
import type {AuthedRequest} from '../types.ts';

export async function listGroupsForDevice(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  try {
    const results = await listDeviceGroups({user: req.user!, deviceId});
    res.json({code: 'SUCCESS', message: 'ok', results});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function createGroupForDevice(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function joinGroupWithInviteLink(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function getGroupInfoFromInviteLink(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function getDeviceGroupInfo(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function leaveDeviceGroup(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {group_id?: unknown};
  const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
  try {
    await leaveGroup({user: req.user!, deviceId, groupId});
    res.json({code: 'SUCCESS', message: 'تمت مغادرة المجموعة'});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function listDeviceGroupParticipants(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function exportDeviceGroupParticipants(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function manageDeviceGroupParticipants(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function listDeviceGroupParticipantRequests(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function decideDeviceGroupParticipantRequests(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function renameDeviceGroup(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function updateDeviceGroupTopic(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function setDeviceGroupLocked(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {group_id?: unknown; locked?: unknown};
  const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
  try {
    const result = await setGroupLocked({user: req.user!, deviceId, groupId, locked: body.locked});
    res.json({code: 'SUCCESS', message: 'تم تحديث إعداد القفل', results: result});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function setDeviceGroupAnnounce(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {group_id?: unknown; announce?: unknown};
  const groupId = typeof body.group_id === 'string' ? body.group_id.trim() : '';
  try {
    const result = await setGroupAnnounce({user: req.user!, deviceId, groupId, announce: body.announce});
    res.json({code: 'SUCCESS', message: 'تم تحديث وضع الإعلانات', results: result});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function getDeviceGroupInviteLink(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function updateDeviceGroupPhoto(req: AuthedRequest, res: Response): Promise<void> {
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
}
