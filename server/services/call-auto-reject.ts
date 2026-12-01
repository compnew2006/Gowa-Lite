import {normalizeWhatsAppJid} from '../../shared/whatsapp-identity.ts';
import {scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {asRecord, firstNonEmptyString} from '../../shared/gowa-payload.ts';
import {
  beginCallRejection,
  completeCallRejection,
  deleteSetting,
  getDeletedChat,
  getFirstEnabledConnectionId,
  listCallRejectConnectionIds,
  listGowaConnections,
  listRecentCallRejections,
  type CallAutoRejectLogEntry,
  type CallRejectStatus,
  type CallReplyStatus,
  getSetting,
  isChatBlocked,
  migrateLegacySettingToPairs,
  queryAll,
  setSetting,
  upsertCachedMessages,
} from '../db.ts';
import {gowaFetch} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';

export const DEFAULT_CALL_AUTO_REJECT_MESSAGE =
  'مرحبًا، هذا الحساب لا يستقبل المكالمات الصوتية أو المرئية. يرجى إرسال رسالتك نصيًا وسنقوم بالرد عليك في أقرب وقت.';

export type {CallAutoRejectLogEntry, CallRejectStatus, CallReplyStatus};

export interface CallAutoRejectSettings {
  device_id: string;
  enabled: boolean;
  webhook_configured: boolean;
  reply_message: string;
  default_message: string;
  is_custom_message: boolean;
  recent: CallAutoRejectLogEntry[];
}

// Review re-check 1 — auto-reject settings live under the
// (connection, device) pair, like business hours: the key is
// `call_auto_reject_enabled:<connection>::<device>`. A bare legacy key
// (`call_auto_reject_enabled:<device>`, no connection) is the
// pre-migration shape only — reads/writes below never create one.
function enabledSettingKey(deviceId: string, connectionId = ''): string {
  return connectionId
    ? `call_auto_reject_enabled:${scopedDeviceKey(connectionId, deviceId)}`
    : `call_auto_reject_enabled:${deviceId}`;
}

function messageSettingKey(deviceId: string, connectionId = ''): string {
  return connectionId
    ? `call_auto_reject_message:${scopedDeviceKey(connectionId, deviceId)}`
    : `call_auto_reject_message:${deviceId}`;
}

/**
 * Review re-check 1 — owners of a device's legacy settings: the
 * connections owning this device's reject-log rows, plus the pair being
 * accessed, else the first enabled connection. The legacy value was
 * device-wide, so every owner pair inherits it on migration — then the
 * pairs diverge independently.
 */
function rejectSettingOwners(deviceId: string, connectionId = ''): string[] {
  const owners = new Set<string>(listCallRejectConnectionIds(deviceId));
  if (connectionId) owners.add(connectionId);
  if (owners.size === 0) {
    const first = getFirstEnabledConnectionId();
    if (first) owners.add(first);
  }
  return [...owners];
}

/** Copy a legacy device-scoped value to its owner pairs (no-op when absent). */
function migrateLegacyRejectSettings(deviceId: string, connectionId = ''): void {
  const owners = rejectSettingOwners(deviceId, connectionId);
  migrateLegacySettingToPairs(
    enabledSettingKey(deviceId),
    (owner) => enabledSettingKey(deviceId, owner),
    owners,
  );
  migrateLegacySettingToPairs(
    messageSettingKey(deviceId),
    (owner) => messageSettingKey(deviceId, owner),
    owners,
  );
}

/**
 * Review re-check 1 — eager migration for every legacy device-scoped
 * auto-reject key in the settings table (run at server boot, after the
 * connection backfill). A device's value lands on its owner pairs;
 * devices with no rows land on the first enabled connection.
 */
export function migrateLegacyCallAutoRejectSettings(): void {
  const rows = queryAll<{key: string}>(
    `SELECT key FROM settings WHERE key LIKE 'call_auto_reject_enabled:%' OR key LIKE 'call_auto_reject_message:%'`,
  );
  const devices = new Set<string>();
  for (const {key} of rows) {
    const deviceId = key.replace(/^call_auto_reject_(enabled|message):/, '');
    if (deviceId && !deviceId.includes('::')) devices.add(deviceId);
  }
  for (const deviceId of devices) migrateLegacyRejectSettings(deviceId);
}

export function isCallAutoRejectEnabled(deviceId: string, connectionId = ''): boolean {
  migrateLegacyRejectSettings(deviceId, connectionId);
  // Transitional '' scope (unbound call event): the pair the settings
  // route would have resolved to — the single enabled connection, if
  // exactly one exists (the spec S2 exception). With two or more
  // enabled connections '' reads the legacy key, which the migration
  // above already consumed, so it fails closed to disabled.
  const effective = connectionId || singleEnabledConnectionId();
  return getSetting(enabledSettingKey(deviceId, effective)) === 'true';
}

/** The single enabled connection, or '' when there is not exactly one. */
function singleEnabledConnectionId(): string {
  const enabled = listGowaConnections().filter((c) => c.enabled);
  return enabled.length === 1 ? enabled[0].id : '';
}

export function getCallAutoRejectMessage(deviceId: string, connectionId = ''): {
  replyMessage: string;
  isCustom: boolean;
} {
  migrateLegacyRejectSettings(deviceId, connectionId);
  const effective = connectionId || singleEnabledConnectionId();
  const stored = getSetting(messageSettingKey(deviceId, effective));
  if (stored === null) {
    return {replyMessage: DEFAULT_CALL_AUTO_REJECT_MESSAGE, isCustom: false};
  }
  const clean = stored.trim();
  if (clean === DEFAULT_CALL_AUTO_REJECT_MESSAGE) {
    return {replyMessage: DEFAULT_CALL_AUTO_REJECT_MESSAGE, isCustom: false};
  }
  return {replyMessage: clean, isCustom: true};
}

// Stage 6 (F1 follow-up): the enable/message settings are global keys,
// but the recent log is scoped — read it under the caller's connection so
// a log written by the webhook on the real connection is visible here.
export function getCallAutoRejectSettings(deviceId: string, connectionId = ''): CallAutoRejectSettings {
  migrateLegacyRejectSettings(deviceId, connectionId);
  const {replyMessage, isCustom} = getCallAutoRejectMessage(deviceId, connectionId);
  return {
    device_id: deviceId,
    enabled: isCallAutoRejectEnabled(deviceId, connectionId),
    webhook_configured: Boolean(process.env.GOWA_WEBHOOK_SECRET?.trim()),
    reply_message: replyMessage,
    default_message: DEFAULT_CALL_AUTO_REJECT_MESSAGE,
    is_custom_message: isCustom,
    recent: listRecentCallRejections(deviceId, connectionId),
  };
}

export function updateCallAutoRejectSettings(
  deviceId: string,
  patch: {enabled?: boolean; reply_message?: string; reset_message?: boolean},
  connectionId = '',
): CallAutoRejectSettings {
  migrateLegacyRejectSettings(deviceId, connectionId);
  if (patch.enabled !== undefined) {
    setSetting(enabledSettingKey(deviceId, connectionId), String(patch.enabled));
  }
  if (patch.reset_message === true) {
    deleteSetting(messageSettingKey(deviceId, connectionId));
  } else if (patch.reply_message !== undefined) {
    const clean = patch.reply_message.trim();
    if (clean === DEFAULT_CALL_AUTO_REJECT_MESSAGE) {
      deleteSetting(messageSettingKey(deviceId, connectionId));
    } else {
      setSetting(messageSettingKey(deviceId, connectionId), clean);
    }
  }
  return getCallAutoRejectSettings(deviceId, connectionId);
}

const CALL_OFFER_CODES = new Set([
  'CALL.OFFER',
  'CALL_OFFER',
  'CALL',
  'CALL.RECEIVED',
  'CALL_RECEIVED',
]);

export function isCallOfferEventCode(code: string): boolean {
  return CALL_OFFER_CODES.has(code.trim().toUpperCase());
}

function extractCallOfferDetails(rawPayload: unknown): {
  callId: string;
  rawCaller: string;
  callerJid: string;
  callerName: string;
  autoRejected: boolean;
  isFromMe: boolean;
} | null {
  const outer = asRecord(rawPayload);
  if (!outer) return null;
  const inner = asRecord(outer.payload) ?? asRecord(outer.call) ?? outer;

  const isFromMe = Boolean(
    inner.is_from_me ?? inner.from_me ?? outer.is_from_me ?? outer.from_me,
  );
  const callId = firstNonEmptyString(
    inner.call_id,
    inner.id,
    outer.call_id,
    outer.id,
  );
  const rawCaller = firstNonEmptyString(
    inner.caller_jid,
    inner.from,
    inner.sender_jid,
    inner.chat_id,
    inner.chat_jid,
    outer.caller_jid,
    outer.from,
    outer.sender_jid,
    outer.chat_id,
    outer.chat_jid,
  );
  const callerJid = normalizeWhatsAppJid(rawCaller) || rawCaller;
  const callerName = firstNonEmptyString(
    inner.sender_display_name,
    inner.caller_name,
    inner.from_name,
    inner.pushname,
    outer.sender_display_name,
    outer.caller_name,
    outer.from_name,
  );
  const autoRejected = Boolean(inner.auto_rejected ?? outer.auto_rejected);

  if (!callId || !callerJid) return null;
  return {
    callId,
    rawCaller,
    callerJid,
    callerName,
    autoRejected,
    isFromMe,
  };
}

/**
 * Fire the gateway /call/reject for one offer. Returns true when the
 * gateway accepted the reject. Shared by the normal path and the
 * deleted-chat path (re-review round 3, fix 2) so the two can never
 * drift apart.
 */
async function rejectCallOnGateway(
  deviceId: string,
  gatewayCallerJid: string,
  callId: string,
  connectionId: string,
): Promise<boolean> {
  try {
    // Phase 3: resolved inside this try — an unroutable device fails
    // this rejection exactly like a gateway failure (status 'failed'),
    // never an unhandled throw into the webhook/WS event loop.
    await gowaFetch('/call/reject', {
      method: 'POST',
      deviceId,
      connectionId: connectionId || resolveRoutingConnectionId(deviceId),
      timeoutMs: 5_000,
      body: {
        caller_jid: gatewayCallerJid,
        call_id: callId,
      },
    });
    return true;
  } catch {
    return false;
  }
}

// Stage 6 (F1 follow-up): the connection is stamped by the caller (the
// webhook route verifies it, the relay stamps it) — never inferred. The
// idempotency row, the cached reply and the log all land under it, so a
// later fetch under the same resolved connection sees the reply.
export async function handleIncomingCallOffer(
  deviceId: string,
  rawPayload: unknown,
  onBroadcast?: (event: {
    code: string;
    message: string;
    device_id: string;
    result: unknown;
  }) => void,
  connectionId = '',
): Promise<CallAutoRejectLogEntry | null> {
  if (!deviceId || !isCallAutoRejectEnabled(deviceId, connectionId)) {
    return null;
  }

  const details = extractCallOfferDetails(rawPayload);
  if (!details || details.isFromMe) {
    return null;
  }

  // Re-review round 3, fix 2: a call offer from a deleted chat must
  // not write anything locally — no log row, no reply message, no
  // broadcast. The call is live NOW (after the deletion), so the bare
  // tombstone is enough; no timestamp comparison applies, like the
  // self-revoke guard in revokeMessage. Design decision (coordinator,
  // documented in checklist.md): the gateway /call/reject STILL fires
  // — the device's auto-reject policy still applies to a live call —
  // following the revoke precedent (the message is really revoked on
  // WhatsApp; only the local recording is dropped). The reply message
  // is dropped with the local recording: it is a cached_messages
  // write, and its gateway send exists only to serve that record.
  const tombstone = getDeletedChat(connectionId, deviceId, details.callerJid);
  if (tombstone) {
    if (!details.autoRejected) {
      const gatewayCallerJid = details.rawCaller.includes('@')
        ? details.rawCaller
        : details.callerJid;
      await rejectCallOnGateway(deviceId, gatewayCallerJid, details.callId, connectionId);
    }
    return null;
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();

  // Atomic idempotency across Webhook + WebSocket replays
  if (!beginCallRejection(deviceId, details, createdAt, nowMs, connectionId)) return null;

  let rejectStatus: CallRejectStatus = details.autoRejected ? 'already_rejected' : 'pending';
  if (!details.autoRejected) {
    const gatewayCallerJid = details.rawCaller.includes('@')
      ? details.rawCaller
      : details.callerJid;
    rejectStatus = (await rejectCallOnGateway(deviceId, gatewayCallerJid, details.callId, connectionId))
      ? 'rejected'
      : 'failed';
  }

  const {replyMessage} = getCallAutoRejectMessage(deviceId, connectionId);
  // Stage 6 convergence: the block check must read the same scope the
  // reject action runs on (resolved below for the gateway calls) — a
  // '' event connection must not silently skip a real-scope block.
  const canReplyToCaller =
    /@(s\.whatsapp\.net|lid)$/.test(details.callerJid) &&
    !isChatBlocked(deviceId, details.callerJid, connectionId || resolveRoutingConnectionId(deviceId));

  let replyStatus: CallReplyStatus = 'no_message';
  let sentMessageText = '';

  if (replyMessage.trim()) {
    if (!canReplyToCaller) {
      replyStatus = 'skipped';
    } else {
      sentMessageText = replyMessage.trim();
      try {
        const sent = await gowaFetch<{message_id?: string}>('/send/message', {
          method: 'POST',
          deviceId,
          connectionId: connectionId || resolveRoutingConnectionId(deviceId),
          timeoutMs: 5_000,
          body: {
            phone: details.callerJid,
            message: sentMessageText,
          },
        });
        const messageId =
          typeof sent?.message_id === 'string' && sent.message_id.trim()
            ? sent.message_id.trim()
            : `call-reply-${details.callId}`;
        const sentAtIso = new Date().toISOString();
        upsertCachedMessages(deviceId, details.callerJid, [
          {
            id: messageId,
            chat_jid: details.callerJid,
            sender_jid: 'me',
            content: sentMessageText,
            timestamp: sentAtIso,
            is_from_me: true,
            media_type: '',
            filename: '',
            url: '',
            file_length: 0,
          },
        ], {connectionId});
        replyStatus = 'sent';
      } catch {
        replyStatus = 'failed';
      }
    }
  }

  const entry: CallAutoRejectLogEntry = {
    device_id: deviceId,
    call_id: details.callId,
    caller_jid: details.callerJid,
    caller_name: details.callerName,
    reject_status: rejectStatus,
    reply_status: replyStatus,
    reply_message: sentMessageText,
    created_at: createdAt,
  };

  completeCallRejection(entry, connectionId);

  onBroadcast?.({
    code: 'CALL_AUTO_REJECTED',
    message: 'call_auto_rejected',
    device_id: deviceId,
    result: entry,
  });

  return entry;
}
