/**
 * Call auto-reject route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/misc.ts` — the register function
 * there only wires these handlers now. No behaviour change.
 */
import type {Response} from 'express';
import {gowaFetch} from '../gowa-client.ts';
import {assertDeviceAccess, handleRouteError, readRequestConnectionId} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {resolveOwnedDeviceConnection} from './gateway-binding.ts';
import {getCallAutoRejectSettings, updateCallAutoRejectSettings} from './call-auto-reject.ts';
import type {AuthedRequest} from '../types.ts';
import {callAutoRejectSettingsSchema, parseSchema} from '../validation/schemas.ts';

export function getCallAutoReject(req: AuthedRequest, res: Response): void {
  const deviceId = decodeRouteParam(req.params.deviceId);
  try {
    assertDeviceAccess(req.user, deviceId);
    const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
    res.json({code: 'SUCCESS', results: getCallAutoRejectSettings(deviceId, connectionId)});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export function putCallAutoReject(req: AuthedRequest, res: Response): void {
  const deviceId = decodeRouteParam(req.params.deviceId);
  try {
    assertDeviceAccess(req.user, deviceId);
    const body = parseSchema(callAutoRejectSettingsSchema, req.body);
    const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
    const results = updateCallAutoRejectSettings(deviceId, body, connectionId);
    res.json({code: 'SUCCESS', message: 'تم حفظ إعدادات الرفض التلقائي للمكالمات', results});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function rejectCall(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {caller_jid?: unknown; call_id?: unknown};
  const callerJid = typeof body.caller_jid === 'string' ? body.caller_jid.trim() : '';
  const callId = typeof body.call_id === 'string' ? body.call_id.trim() : '';
  if (!callerJid || !callId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف المتصل ومعرّف المكالمة مطلوبان'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    const result = await gowaFetch('/call/reject', {
      method: 'POST',
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      body: {caller_jid: callerJid, call_id: callId},
    });
    res.json({code: 'SUCCESS', message: 'تم رفض المكالمة', results: result});
  } catch (err) {
    handleRouteError(res, err);
  }
}
