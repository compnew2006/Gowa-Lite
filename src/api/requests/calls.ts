import {http, results} from '@/lib/http';
import type {CallAutoRejectSettings} from '@/api/contracts/calls';

const enc = encodeURIComponent;

export async function getCallAutoRejectSettings(
  deviceId: string,
  // Review fix (2.7 residue): the route resolves the pair — a bare
  // request for a duplicated device fails closed (404).
  connectionId?: string,
): Promise<CallAutoRejectSettings> {
  return results(
    http.get(`/devices/${enc(deviceId)}/call/auto-reject`, {
      params: {connection_id: connectionId || undefined},
    }),
  );
}

export async function saveCallAutoRejectSettings(
  deviceId: string,
  payload: {enabled?: boolean; reply_message?: string; reset_message?: boolean},
  // Review fix (2.7 residue): see getCallAutoRejectSettings above.
  connectionId?: string,
): Promise<CallAutoRejectSettings> {
  return results(
    http.put(`/devices/${enc(deviceId)}/call/auto-reject`, {
      ...payload,
      ...(connectionId ? {connection_id: connectionId} : {}),
    }),
  );
}

export async function rejectCall(
  deviceId: string,
  payload: {caller_jid: string; call_id: string},
  // Review fix (2.7 residue): see getCallAutoRejectSettings above.
  connectionId?: string,
): Promise<void> {
  await http.post(`/devices/${enc(deviceId)}/call/reject`, {
    ...payload,
    ...(connectionId ? {connection_id: connectionId} : {}),
  });
}
