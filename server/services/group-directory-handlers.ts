/**
 * Group directory route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/groups.ts` — the register function
 * there only wires these handlers now. No behaviour change: each handler
 * still validates, calls its service, and answers exactly as before.
 */
import type {Response} from 'express';
import {getGroupUnreadSummaryForUser} from '../db.ts';
import {handleRouteError, readRequestConnectionId} from '../middleware/auth.ts';
import {isAdminSubject} from '../rbac.ts';
import {decodeRouteParam} from '../security.ts';
import {listUnifiedDirectory} from './group-directory.ts';
import {markGroupRead} from './group-operations.ts';
import type {AuthedRequest} from '../types.ts';

export async function listUnifiedGroups(req: AuthedRequest, res: Response): Promise<void> {
  const filterDeviceIdsRaw =
    typeof req.query.deviceIds === 'string' ? req.query.deviceIds.trim() : '';
  try {
    const results = await listUnifiedDirectory({user: req.user!, filterDeviceIdsRaw});
    res.json({code: 'SUCCESS', message: 'ok', results});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export function getGroupsUnread(req: AuthedRequest, res: Response): void {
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
}

export async function markGroupAsRead(req: AuthedRequest, res: Response): Promise<void> {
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
}
