import {isChatBlocked} from '../db.ts';
import {GowaError, gowaFetch, type GowaDeviceStatus} from '../gowa-client.ts';
import {
  assertConnectionReachable,
  resolveRoutingConnectionId,
  resolveSendConnectionId,
  type LiveDeviceIndex,
} from './gateway-binding.ts';

export async function assertDeviceConnected(
  deviceId: string,
  disconnectedMessage = 'هذا الحساب غير متصل حاليًا بواتساب. يرجى إعادة ربط الحساب قبل الإرسال.',
  // Stage 6 (F7): a send path passes the resolved connection (and the
  // relay's live device index when available) so an unknown device fails
  // closed here instead of being guessed onto the default gateway.
  options?: {connectionId?: string; liveIndex?: LiveDeviceIndex},
): Promise<void> {
  // Phase 3.4 — the device's connection is checked BEFORE any send:
  // first the registry state (a connection already known to be down
  // fails here with a clear error and NO network call to it), then the
  // live gateway status on that connection only.
  // Stage 6 (F7 follow-up): a non-empty connectionId passed in is already
  // resolved by the send function — trust it. Re-resolving it through the
  // strict check would 404 a device that is real on that gateway but has
  // no local DB rows yet (e.g. first send to a device known only from the
  // live gateway list). Resolve only when the caller gave none.
  const connectionId =
    options?.connectionId !== undefined && options.connectionId.trim() !== ''
      ? options.connectionId
      : options?.liveIndex !== undefined
        ? resolveSendConnectionId(deviceId, undefined, options.liveIndex)
        : resolveRoutingConnectionId(deviceId);
  assertConnectionReachable(connectionId);
  const status = await gowaFetch<GowaDeviceStatus>(
    `/devices/${encodeURIComponent(deviceId)}/status`,
    {connectionId},
  );
  if (!status?.is_logged_in) {
    throw new GowaError(409, 'DEVICE_NOT_CONNECTED', disconnectedMessage);
  }
}

export function assertChatNotBlocked(deviceId: string, chatJid: string, connectionId = ''): void {
  if (isChatBlocked(deviceId, chatJid, connectionId)) {
    throw new GowaError(
      403,
      'CHAT_BLOCKED',
      'تم حظر هذه المحادثة؛ قم بإلغاء الحظر أولًا لإرسال الرسائل.',
    );
  }
}

export async function trySyncRemoteChatState(
  deviceId: string,
  path: string,
  body: Record<string, unknown>,
  // Stage 6 (F3): the state route's resolved connection — the remote
  // sync must hit the same gateway the local write lands on.
  connectionId?: string,
): Promise<boolean> {
  try {
    // Stage 6 (F7 follow-up): same as assertDeviceConnected — a non-empty
    // connectionId here is already resolved by the state route; trust it
    // instead of re-validating against local rows.
    const resolvedConnectionId =
      connectionId !== undefined && connectionId.trim() !== ''
        ? connectionId
        : resolveRoutingConnectionId(deviceId);
    const status = await gowaFetch<GowaDeviceStatus>(
      `/devices/${encodeURIComponent(deviceId)}/status`,
      {connectionId: resolvedConnectionId},
    );
    if (status?.is_logged_in) {
      await gowaFetch(path, {
        method: 'POST',
        deviceId,
        connectionId: resolvedConnectionId,
        body,
      });
      return true;
    }
    return false;
  } catch (err) {
    if (
      !(err instanceof GowaError) ||
      (err.code !== 'GOWA_NOT_CONFIGURED' && err.status !== 502 && err.status !== 503)
    ) {
      throw err;
    }
    return false;
  }
}
