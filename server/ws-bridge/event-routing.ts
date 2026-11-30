// Phase 4 (arch-simplify): upstream-event routing for the WS bridge —
// which device an event belongs to, which user may receive it (with
// redaction), and how to reach the upstream GOWA socket. Split out of
// server/ws-bridge.ts; event names and payloads are unchanged (the wire
// contract lives in src/lib/events.ts, WsEventCode).
import {parseScopedDeviceKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {normalizeWhatsAppJid} from '../../shared/whatsapp-identity.ts';
import {asRecord, unwrapGowaPayload} from '../../shared/gowa-payload.ts';
import type {GowaDevice} from '../gowa-client.ts';
import type {PublicUser} from '../db.ts';
import {hasAnyPermission, hasChatReadPermission, hasDeviceAccess, hasPermission} from '../rbac.ts';
import {listDeviceConnections} from '../services/gateway-binding.ts';
import {
  getChatContentAccessState,
  isLifecycleApplicableJid,
  type ChatRedactionReason,
} from '../services/chat-lifecycle.ts';
import {isCallOfferEventCode} from '../services/call-auto-reject.ts';
import {readGowaEventChatJid} from '../services/chat-sync.ts';

export interface GowaUpstreamEvent {
  code: string;
  message: string;
  result: unknown;
  device_id?: string;
  // Phase 4 (multi-gateway): stamped by the relay from the sub-relay
  // that received the frame — never inferred from the payload. '' /
  // absent is the transitional single-gateway id.
  connection_id?: string;
}

function findInDeviceList(devices: GowaDevice[], source: string, sessionId: string): string | undefined {
  if (!Array.isArray(devices)) return undefined;
  if (sessionId) return devices.find((device) => device.id === sessionId)?.id;
  const jid = normalizeWhatsAppJid(source);
  const candidates = devices.filter((device) => device.id === source ||
    Boolean(jid && [device.jid, device.phone_number].some((value) => value && normalizeWhatsAppJid(value) === jid)));
  return candidates.length === 1 ? candidates[0].id : undefined;
}

/**
 * Phase 4 (multi-gateway): resolve which device an upstream event
 * belongs to.
 *
 * - Array form: the caller's already-scoped list (one connection) —
 *   the `connectionId` argument is ignored there.
 * - Map form: one device list per connection. With `connectionId`,
 *   match inside that connection only. Without it (legacy path),
 *   match across ALL connections and return `undefined` when the
 *   same device matches on more than one connection — never guess.
 *   Candidates are (connection_id, device_id) pairs, so a `d1` on
 *   both A and B is ambiguous even though the bare id is identical.
 */
export function findEventDevice(
  devices: GowaDevice[] | ReadonlyMap<string, GowaDevice[]>,
  source: string,
  sessionId: string,
  connectionId?: string,
): string | undefined {
  // Array form first: the caller's already-scoped list (one connection).
  if (Array.isArray(devices)) {
    return findInDeviceList(devices, source, sessionId);
  }
  if (connectionId !== undefined) {
    return findInDeviceList(devices.get(connectionId) ?? [], source, sessionId);
  }
  const pairs = new Set<string>();
  for (const [connId, list] of devices) {
    const hit = findInDeviceList(list, source, sessionId);
    if (hit) pairs.add(scopedDeviceKey(connId, hit));
  }
  if (pairs.size !== 1) return undefined;
  return parseScopedDeviceKey([...pairs][0])?.deviceId;
}

function redactWsMessageObject(
  src: Record<string, unknown>,
  reason: ChatRedactionReason,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    content: '', media_type: '', filename: '', url: '', context_metadata: '', reactions: [],
    file_length: 0, content_redacted: true, redaction_reason: reason,
  };
  for (const key of [
    'id', 'message_id', 'original_message_id', 'revoked_message_id', 'revoked_at', 'revoked_by',
    'chat_jid', 'chat_id', 'remote_jid', 'remoteJid', 'jid', 'from', 'sender_jid',
    'sender_display_name', 'from_name', 'pushname', 'timestamp', 'device_id',
  ]) {
    if (typeof src[key] === 'string') out[key] = src[key];
  }
  for (const key of ['is_from_me', 'from_me', 'is_revoked']) {
    if (typeof src[key] === 'boolean') out[key] = src[key];
  }
  for (const key of ['body', 'text', 'caption', 'replied_to_id', 'reaction', 'emoji']) {
    if (key in src) out[key] = '';
  }
  return out;
}

export function shouldDeliverWsEventToUser(
  user: PublicUser,
  payload: unknown,
): {allowed: boolean; filteredPayload?: unknown} {
  if (!user.is_active) {
    return {allowed: false};
  }
  const obj =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null;
  const code = typeof obj?.code === 'string' ? obj.code : '';
  const deviceId = typeof obj?.device_id === 'string' ? obj.device_id : '';
  // Stage 6 (F2): the event's connection (stamped by the relay, never
  // from the payload) scopes the device check to the (connection,
  // device) pair. An event with a device but NO distinguishable
  // connection is DROPPED (with a warning) when the device is known on
  // more than one connection — delivering it on a bare check would leak
  // one connection's traffic to users allowed only on the other. A
  // device known on a single connection still resolves unscoped.
  const connectionId = typeof obj?.connection_id === 'string' ? obj.connection_id : '';
  if (deviceId && !connectionId && listDeviceConnections(deviceId).length > 1) {
    console.warn(
      `[ws-bridge] dropping unscoped event for device ${deviceId} (known on several connections, code=${code || '?'})`,
    );
    return {allowed: false};
  }

  if (deviceId && !hasDeviceAccess(user, deviceId, connectionId || undefined)) {
    return {allowed: false};
  }
  if (code === 'ROLE_UPDATED') {
    return {allowed: !deviceId && hasAnyPermission(user, ['roles:read', 'users:read', 'users:write'])};
  }
  if (code === 'USERS_UPDATED') {
    return {allowed: !deviceId && hasPermission(user, 'users', 'read')};
  }
  if (code === 'CHAT_CLOSE_RATING_UPDATED') {
    return {allowed: Boolean(deviceId) && hasPermission(user, 'accounts', 'read')};
  }
  if (code === 'CALL_AUTO_REJECTED') {
    return {
      allowed: Boolean(deviceId) && hasPermission(user, 'misc', 'calls.reject'),
    };
  }
  if (isCallOfferEventCode(code)) {
    return {
      allowed: Boolean(deviceId) && hasAnyPermission(user, ['misc:calls.reject', 'chats:read']),
    };
  }
  if (code === 'CHAT_DAILY_RESET') {
    return {
      allowed: Boolean(deviceId) && hasAnyPermission(user, ['chats:read', 'accounts:read']),
    };
  }

  if (code === 'CONVERSATION_NOTE_UPDATED') {
    return {allowed: hasPermission(user, 'notes', 'read')};
  }

  if (code === 'CHAT_LIFECYCLE_UPDATED') {
    if (!hasPermission(user, 'chats', 'read')) {
      return {allowed: false};
    }
    const resultObj =
      typeof obj?.result === 'object' && obj.result !== null
        ? (obj.result as Record<string, unknown>)
        : null;
    const assignmentObj =
      typeof resultObj?.assignment === 'object' && resultObj.assignment !== null
        ? (resultObj.assignment as Record<string, unknown>)
        : null;
    const lifecycleChatJid = String(resultObj?.chat_jid || assignmentObj?.chat_jid || '').trim();
    if (deviceId && lifecycleChatJid && isLifecycleApplicableJid(lifecycleChatJid)) {
      const access = getChatContentAccessState(user, deviceId, lifecycleChatJid, connectionId);
      if (
        !access.allowed &&
        obj &&
        resultObj &&
        typeof resultObj.event === 'object' &&
        resultObj.event !== null
      ) {
        const eventObj = resultObj.event as Record<string, unknown>;
        return {
          allowed: true,
          filteredPayload: {
            ...obj,
            result: {
              ...resultObj,
              event: {...eventObj, note: ''},
            },
          },
        };
      }
    }
    return {allowed: true};
  }

  if (code === 'INBOX_POLICY_UPDATED') {
    return {allowed: hasAnyPermission(user, ['chats:read', 'settings:read', 'settings:write'])};
  }

  if (code === 'SCHEDULE_UPDATED') {
    return {allowed: hasPermission(user, 'schedules', 'read')};
  }

  if (
    code === 'LOGIN_SUCCESS' ||
    code === 'DEVICE_LOGGED_OUT' ||
    code === 'DEVICE_REMOVED'
  ) {
    return {
      allowed: hasAnyPermission(user, [
        'accounts:read',
        'chats:read',
        'groups:read',
        'misc:status.read',
      ]),
    };
  }

  if (code === 'LIST_DEVICES') {
    if (
      !hasAnyPermission(user, ['accounts:read', 'chats:read', 'groups:read', 'misc:status.read'])
    ) {
      return {allowed: false};
    }
    if (obj && Array.isArray(obj.result)) {
      // Phase 4: each device is filtered by its own (connection_id,
      // device_id) pair when the frame carries one; the relay stamps
      // connection_id on every device in a LIST_DEVICES frame.
      const filteredDevices = obj.result.filter((item) => {
        if (typeof item !== 'object' || item === null) return false;
        const id = (item as {id?: unknown}).id;
        if (typeof id !== 'string') return false;
        const itemConnectionId = (item as {connection_id?: unknown}).connection_id;
        return hasDeviceAccess(
          user,
          id,
          typeof itemConnectionId === 'string' && itemConnectionId ? itemConnectionId : undefined,
        );
      });
      return {allowed: true, filteredPayload: {...obj, result: filteredDevices}};
    }
    return {allowed: true};
  }

  const resultObj =
    typeof obj?.result === 'object' && obj.result !== null
      ? (obj.result as Record<string, unknown>)
      : null;
  const innerPayload =
    typeof resultObj?.payload === 'object' && resultObj.payload !== null
      ? (resultObj.payload as Record<string, unknown>)
      : null;
  const chatJid = readGowaEventChatJid(obj?.result);
  if ((code === 'MESSAGE' || /^MESSAGE[_.]/i.test(code)) && (!deviceId || !chatJid)) {
    return {allowed: false};
  }

  if (!hasChatReadPermission(user, chatJid)) {
    return {allowed: false};
  }

  if (code === 'MESSAGE_REACTION') {
    return {
      allowed: getChatContentAccessState(user, deviceId, chatJid, connectionId).allowed,
    };
  }

  if (obj && resultObj && deviceId && chatJid && isLifecycleApplicableJid(chatJid)) {
    const access = getChatContentAccessState(user, deviceId, chatJid, connectionId);
    if (!access.allowed && access.reason) {
      const redactedResult = redactWsMessageObject(resultObj, access.reason);
      if (innerPayload) {
        const nextPayload = redactWsMessageObject(innerPayload, access.reason);
        if (
          typeof innerPayload.message === 'object' &&
          innerPayload.message !== null
        ) {
          nextPayload.message = redactWsMessageObject(
            innerPayload.message as Record<string, unknown>,
            access.reason,
          );
        }
        redactedResult.payload = nextPayload;
      }
      if (typeof resultObj.message === 'object' && resultObj.message !== null) {
        redactedResult.message = redactWsMessageObject(
          resultObj.message as Record<string, unknown>,
          access.reason,
        );
      }
      return {
        allowed: true,
        filteredPayload: {
          ...obj,
          message: '',
          result: redactedResult,
        },
      };
    }
  }

  return {allowed: true};
}

export function buildUpstreamWsTarget(
  config: {url: string; username: string; password: string},
  deviceId: string,
  options?: {allowQueryAuth?: boolean},
): {url: string; headers?: Record<string, string>} | null {
  if (!config.url) return null;
  try {
    const httpUrl = new URL(config.url);
    httpUrl.protocol = httpUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    httpUrl.pathname = `${httpUrl.pathname.replace(/\/+$/, '')}/ws`;
    if (deviceId) {
      httpUrl.searchParams.set('device_id', deviceId);
    }
    let headers: Record<string, string> | undefined;
    if (config.username && config.password) {
      const encoded = Buffer.from(`${config.username}:${config.password}`, 'utf8').toString(
        'base64',
      );
      headers = {Authorization: `Basic ${encoded}`};
      if (options?.allowQueryAuth) {
        httpUrl.searchParams.set('authorization', encoded);
      }
    }
    return {url: httpUrl.toString(), headers};
  } catch {
    return null;
  }
}
