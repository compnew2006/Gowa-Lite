import {isChatBlocked} from '../db.ts';
import {GowaError, gowaFetch, type GowaDeviceStatus} from '../gowa-client.ts';
import {
  assertConnectionReachable,
  resolveRoutingConnectionId,
} from './gateway-binding.ts';

export async function assertDeviceConnected(
  deviceId: string,
  disconnectedMessage = 'هذا الحساب غير متصل حاليًا بواتساب. يرجى إعادة ربط الحساب قبل الإرسال.',
): Promise<void> {
  // Phase 3.4 — the device's connection is checked BEFORE any send:
  // first the registry state (a connection already known to be down
  // fails here with a clear error and NO network call to it), then the
  // live gateway status on that connection only.
  const connectionId = resolveRoutingConnectionId(deviceId);
  assertConnectionReachable(connectionId);
  const status = await gowaFetch<GowaDeviceStatus>(
    `/devices/${encodeURIComponent(deviceId)}/status`,
    {connectionId},
  );
  if (!status?.is_logged_in) {
    throw new GowaError(409, 'DEVICE_NOT_CONNECTED', disconnectedMessage);
  }
}

export function assertChatNotBlocked(deviceId: string, chatJid: string): void {
  if (isChatBlocked(deviceId, chatJid)) {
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
): Promise<boolean> {
  try {
    const connectionId = resolveRoutingConnectionId(deviceId);
    const status = await gowaFetch<GowaDeviceStatus>(
      `/devices/${encodeURIComponent(deviceId)}/status`,
      {connectionId},
    );
    if (status?.is_logged_in) {
      await gowaFetch(path, {
        method: 'POST',
        deviceId,
        connectionId,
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
