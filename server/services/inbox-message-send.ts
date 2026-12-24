import crypto from 'node:crypto';
import {
  getCachedMessage,
  getDeletedChat,
  markCachedMessageRevoked,
  markChatReadForUser,
  upsertCachedMessages,
  type PublicUser,
  claimIdempotencyKey,
  completeIdempotencyKey,
  type IdempotencyMeta,
  type IdempotencyResult,
  withImmediateTransaction,
  recordChatActionEvent,
} from '../db.ts';

import {
  GowaError,
  gowaFetch,
  gowaFetchBinary,
  type GowaDownloadedMedia,
} from '../gowa-client.ts';
import {
  buildLiveDeviceIndex,
  resolveSendConnectionId,
  type LiveDeviceIndex,
} from './gateway-binding.ts';
import {
  assertCanRevokeMessage,
  assertCanStartChatIfNew,
  assertInboxChatContentAccess,
  assertInboxChatNotBlocked,
  assertInboxChatReadAccess,
  assertInboxDeviceAccess,
  assertInboxDeviceConnected,
  assertInboxSendContext,
} from '../middleware/inbox-guard.ts';
import {enforceInboxPolicyBeforeSend} from './chat-lifecycle.ts';
import {
  inferForwardMimeType,
  isNewsletterJid,
  MAX_MEDIA_UPLOAD_BYTES,
  normalizeWhatsAppJid,
  resolveGowaMediaTarget,
} from './chat-sync.ts';
import {recordMessageReaction} from './message-reactions.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

/**
 * Inbox message writes (phase 3.4): the send / send-media / reaction /
 * revoke / forward handler bodies, moved out of the route file behind the
 * same responses. Validation failures throw `GowaError` with the same
 * code/message the route used to answer directly, so `handleRouteError`
 * renders the identical JSON.
 */

/**
 * Task 0.4 (R1) — send idempotency.
 *
 * The client generates one UUID per send press and sends it as
 * `idempotency_key`; the server generates one when the client sends
 * none (a key-less retry is a new send — the key is what dedups).
 * The key is claimed `pending` BEFORE the gateway call; a retry with
 * the same key replays the stored result without a second gateway
 * call. A timed-out call leaves the key `unknown` (never resent —
 * the message may already have gone out); a gateway-rejected call
 * leaves it `failed` (the same key may re-attempt).
 *
 * A timeout cannot be told apart from a failure-after-execution
 * without querying the gateway — the plan's warning — so `unknown`
 * is terminal for dedup on purpose, and the client must verify in
 * the chat instead of blindly resending.
 */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/** A client key must be a non-empty string within the length cap; anything else is ignored (the server generates one). */
export function normalizeIdempotencyKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const key = value.trim();
  if (!key || key.length > IDEMPOTENCY_KEY_MAX_LENGTH) return undefined;
  return key;
}

/**
 * Is this a gateway timeout? Review fix 2 — the signal is the
 * dedicated `timedOut` flag on GowaError (set by gowa-client for an
 * aborted fetch and for every 504/520–524), never a message match:
 * a refused connection is the same code with the flag unset, and a
 * bare 504 carries no timeout phrase in its message at all.
 */
function isGowaTimeoutError(err: unknown): boolean {
  return err instanceof GowaError && err.timedOut === true;
}

export interface IdempotentSendResult {
  message_id: string | null;
  status: string;
  idempotency_key: string;
}

async function runIdempotentGatewaySend(
  key: string,
  meta: IdempotencyMeta,
  send: () => Promise<{message_id: string; status: string} | undefined>,
): Promise<IdempotentSendResult> {
  const claim = claimIdempotencyKey(key, meta);
  if (claim.outcome === 'replay') {
    return {...claim.result, idempotency_key: key};
  }
  if (claim.outcome === 'in-progress') {
    throw new GowaError(
      409,
      'SEND_ALREADY_IN_PROGRESS',
      'هذا الإرسال قيد التنفيذ بالفعل — انتظر اكتماله قبل إعادة المحاولة',
    );
  }
  if (claim.outcome === 'conflict') {
    throw new GowaError(
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
      'مفتاح الإرسال مستخدم لإرسال آخر — أعد المحاولة بمفتاح جديد',
    );
  }
  try {
    const sent = await send();
    const result: IdempotencyResult = {
      message_id: sent?.message_id ?? null,
      status: sent?.status ?? 'sent',
    };
    completeIdempotencyKey(key, 'sent', result);
    return {...result, idempotency_key: key};
  } catch (err) {
    if (isGowaTimeoutError(err)) {
      // F-NEW-1 — the gateway may have sent the message before the
      // timeout hit: mark `unknown` (never resend under this key) and
      // RETURN it as a 200 result instead of rethrowing. Rethrowing
      // reached the client as a generic 502, whose error toast left
      // the draft in place — so the user re-pressed with a fresh key
      // and the gateway was called a second time. As a returned
      // `unknown` the routes answer SEND_STATUS_UNKNOWN, the client
      // shows the "verify in the chat" toast, clears the draft, and a
      // manual repress replays this stored result without a second
      // gateway call.
      completeIdempotencyKey(key, 'unknown');
      return {message_id: null, status: 'unknown', idempotency_key: key};
    } else {
      // The gateway answered with an error: the send was rejected, so
      // the same key may re-attempt.
      completeIdempotencyKey(key, 'failed');
    }
    throw err;
  }
}

/**
 * Stage 6 (F7): resolve the send connection ONCE, before any guard or
 * gateway call, from the live per-connection device index. An unknown
 * device 404s (DEVICE_CONNECTION_UNKNOWN) without touching any gateway;
 * an ambiguous one 400s. Without a live index (first-use flows, tests
 * with a minimal bridge stub) the legacy default fallback still applies.
 */
function resolveSendConnection(
  deviceId: string,
  connectionId: string | undefined,
  wsBridge: GowaWsBridge,
): {connectionId: string; liveIndex?: LiveDeviceIndex} {
  const list = (wsBridge as {listUpstreamConnections?: unknown}).listUpstreamConnections;
  let liveIndex: LiveDeviceIndex | undefined;
  if (typeof list === 'function') {
    try {
      const connections = (
        list as () => Array<{connection_id: string; upstream_devices: string[]}>
      ).call(wsBridge);
      liveIndex = buildLiveDeviceIndex(connections ?? []);
    } catch {
      liveIndex = undefined;
    }
  }
  return {connectionId: resolveSendConnectionId(deviceId, connectionId, liveIndex), liveIndex};
}

export async function sendTextMessage(params: {
  user: PublicUser;
  deviceId: string;
  chatJid: string;
  message: string;
  replyMessageId?: string;
  wsBridge: GowaWsBridge;
  connectionId?: string;
  // Task 0.4 (R1): client UUID for this send press; generated when
  // absent. timeoutMs is the gateway deadline (default 15 s, the
  // gowa-client default) — injectable so tests can simulate a timeout
  // without waiting 15 s.
  idempotencyKey?: string;
  timeoutMs?: number;
}): Promise<IdempotentSendResult> {
  const {user, deviceId, chatJid, message, replyMessageId, wsBridge} = params;
  // Stage 6 (F7): authorization precedes existence — a device the user is
  // not allowed on at all is a 403, never a 404 that would leak whether it
  // exists. The scoped check runs after resolution, below.
  assertInboxDeviceAccess(user, deviceId);
  const {connectionId, liveIndex} = resolveSendConnection(deviceId, params.connectionId, wsBridge);
  assertCanStartChatIfNew(user, deviceId, chatJid, connectionId);
  await assertInboxSendContext(deviceId, chatJid, {connectionId, liveIndex});

  const policyResult = enforceInboxPolicyBeforeSend(user, deviceId, chatJid, undefined, connectionId);
  if (policyResult.lifecycleEvent) wsBridge.broadcast(policyResult.lifecycleEvent);

  const payload: Record<string, unknown> = {
    phone: chatJid,
    message,
  };
  if (replyMessageId) {
    payload.reply_message_id = replyMessageId;
  }

  const sent = await runIdempotentGatewaySend(
    normalizeIdempotencyKey(params.idempotencyKey) ?? crypto.randomUUID(),
    {userId: user.id, deviceId, chatJid, connectionId, kind: 'text'},
    () =>
      gowaFetch<{message_id: string; status: string}>('/send/message', {
        method: 'POST',
        deviceId,
        connectionId,
        body: payload,
        timeoutMs: params.timeoutMs ?? 15_000,
      }),
  );

  // Task 3.7 (D8): the cache steps run in ONE immediate transaction
  // after the gateway call succeeded — the gateway call itself stays
  // outside (a network effect cannot roll back). A failure here rolls
  // back both the cached message and the read mark; a retry with the
  // same idempotency key replays the gateway result and re-runs them.
  withImmediateTransaction(() => {
    if (sent?.message_id) {
      upsertCachedMessages(deviceId, chatJid, [
        {
          id: sent.message_id,
          chat_jid: chatJid,
          sender_jid: 'me',
          content: message,
          timestamp: new Date().toISOString(),
          is_from_me: true,
          media_type: '',
          context_metadata: replyMessageId
            ? JSON.stringify({replied_to_id: replyMessageId})
            : undefined,
          filename: '',
          url: '',
          file_length: 0,
        },
      ], {connectionId});
    }
    markChatReadForUser(user.id, deviceId, chatJid, connectionId);
  });

  return sent;
}

export async function sendMediaMessage(params: {
  user: PublicUser;
  deviceId: string;
  chatJid: string;
  fileBuffer: Buffer | null;
  rawFilename: string;
  rawMimeType: string;
  caption: string;
  wsBridge: GowaWsBridge;
  connectionId?: string;
  // Review fix 3 — client UUID for this media press (FormData field
  // `idempotency_key`); generated when absent. Same dedup contract as
  // the text send: same key replays, timeout stays `unknown`.
  idempotencyKey?: string;
}): Promise<IdempotentSendResult> {
  const {user, deviceId, chatJid, fileBuffer, rawFilename, rawMimeType, caption, wsBridge} = params;
  assertInboxDeviceAccess(user, deviceId);
  const {connectionId, liveIndex} = resolveSendConnection(deviceId, params.connectionId, wsBridge);
  if (!deviceId || !chatJid || isNewsletterJid(chatJid)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الحساب أو المحادثة غير صالح');
  }

  if (!fileBuffer || fileBuffer.byteLength === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'محتوى الملف مطلوب');
  }

  if (fileBuffer.byteLength > MAX_MEDIA_UPLOAD_BYTES) {
    throw new GowaError(413, 'PAYLOAD_TOO_LARGE', 'حجم الملف يتجاوز الحد الأقصى المسموح به (20 ميجابايت)');
  }

  if (caption.length > 4096) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'التعليق المرفق طويل جدًا (الحد الأقصى 4096 حرفًا)');
  }

  assertInboxChatNotBlocked(deviceId, chatJid, connectionId);
  assertCanStartChatIfNew(user, deviceId, chatJid, connectionId);
  const target = resolveGowaMediaTarget(rawMimeType, rawFilename);
  await assertInboxDeviceConnected(deviceId, undefined, {connectionId, liveIndex});

  const policyResult = enforceInboxPolicyBeforeSend(user, deviceId, chatJid, undefined, connectionId);
  if (policyResult.lifecycleEvent) wsBridge.broadcast(policyResult.lifecycleEvent);

  const formData = new FormData();
  formData.set('phone', chatJid);
  if (target.supportsCaption && caption) {
    formData.set('caption', caption);
  }
  const fileBytes = new Uint8Array(fileBuffer);
  formData.set(
    target.fieldName,
    new Blob([fileBytes], {type: target.mimeType}),
    target.filename,
  );

  const sent = await runIdempotentGatewaySend(
    normalizeIdempotencyKey(params.idempotencyKey) ?? crypto.randomUUID(),
    {userId: user.id, deviceId, chatJid, connectionId, kind: 'media'},
    () =>
      gowaFetch<{message_id: string; status: string}>(target.endpoint, {
        method: 'POST',
        deviceId,
        connectionId,
        formData,
        timeoutMs: 45_000,
      }),
  );

  // Task 3.7 (D8): the cache steps run in ONE immediate transaction
  // after the gateway call succeeded — the gateway call itself stays
  // outside (a network effect cannot roll back). A failure here rolls
  // back both the cached message and the read mark; a retry with the
  // same idempotency key replays the gateway result and re-runs them.
  withImmediateTransaction(() => {
    if (sent?.message_id) {
      upsertCachedMessages(deviceId, chatJid, [
        {
          id: sent.message_id,
          chat_jid: chatJid,
          sender_jid: 'me',
          content: target.supportsCaption ? caption : '',
          timestamp: new Date().toISOString(),
          is_from_me: true,
          media_type: target.mediaType,
          filename: target.filename,
          url: '',
          file_length: fileBuffer.byteLength,
        },
      ], {connectionId});
    }
    markChatReadForUser(user.id, deviceId, chatJid, connectionId);
  });

  return sent;
}

export async function reactToMessage(params: {
  user: PublicUser;
  deviceId: string;
  chatJid: string;
  messageId: string;
  emoji: string;
  wsBridge: GowaWsBridge;
  connectionId?: string;
}): Promise<{result: unknown; message: string}> {
  const {user, deviceId, chatJid, messageId, emoji, wsBridge} = params;
  if (!messageId) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الرسالة مطلوب');
  }
  assertInboxDeviceAccess(user, deviceId);
  const {connectionId, liveIndex} = resolveSendConnection(deviceId, params.connectionId, wsBridge);
  assertInboxChatContentAccess(user, deviceId, chatJid, connectionId);
  await assertInboxDeviceConnected(
    deviceId,
    'هذا الحساب غير متصل حاليًا بواتساب. يرجى إعادة ربط الحساب قبل التفاعل.',
    {connectionId, liveIndex},
  );

  const timestamp = new Date().toISOString();
  const result = await gowaFetch(`/message/${encodeURIComponent(messageId)}/reaction`, {
    method: 'POST',
    deviceId,
    connectionId,
    body: {
      phone: chatJid,
      emoji,
    },
  });

  const event = recordMessageReaction(deviceId, chatJid, messageId, {
    emoji,
    sender_jid: deviceId,
    is_from_me: true,
    timestamp,
  }, connectionId);
  if (event) wsBridge.broadcast(event);

  return {result, message: emoji ? 'تم إرسال التفاعل' : 'تمت إزالة التفاعل'};
}

export async function revokeMessage(params: {
  user: PublicUser;
  deviceId: string;
  chatJid: string;
  messageId: string;
  wsBridge: GowaWsBridge;
  connectionId?: string;
}): Promise<unknown> {
  const {user, deviceId, chatJid, messageId, wsBridge} = params;
  if (!deviceId || !chatJid || !messageId || isNewsletterJid(chatJid)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معلمات الرسالة غير صالحة');
  }

  assertInboxDeviceAccess(user, deviceId);
  const {connectionId, liveIndex} = resolveSendConnection(deviceId, params.connectionId, wsBridge);
  assertInboxChatContentAccess(user, deviceId, chatJid, connectionId);
  assertCanRevokeMessage(user, deviceId, chatJid, messageId, connectionId);
  await assertInboxDeviceConnected(
    deviceId,
    'هذا الحساب غير متصل حاليًا بواتساب. يرجى إعادة ربط الحساب قبل حذف الرسالة.',
    {connectionId, liveIndex},
  );

  const result = await gowaFetch(`/message/${encodeURIComponent(messageId)}/revoke`, {
    method: 'POST',
    deviceId,
    connectionId,
    body: {phone: chatJid},
  });

  markCachedMessageRevoked(deviceId, messageId, {chatJid, revokedBy: 'me', connectionId});
  // Review fix: a self-revoke on a deleted chat must write nothing
  // locally. The tombstone guard in markCachedMessageRevoked already
  // drops the cache write, but the 'message_revoked' lifecycle event
  // below was unguarded — one row in chat_lifecycle_events, breaking
  // the "tables stay zero" invariant after a delete. The self-revoke
  // happens "now" by definition, i.e. after the deletion, so the bare
  // existence of the tombstone is enough to drop it (there is no event
  // timestamp to compare, same rule as the timestamp-less WS revoke).
  // The broadcast is skipped with it: there is no chat to patch.
  // The gateway call above still runs — the message really is revoked
  // on WhatsApp; only the local recording is dropped.
  if (getDeletedChat(connectionId, deviceId, chatJid)) return result;
  // P2-11: the revoke shows as a system line in the chat timeline.
  recordChatActionEvent({
    deviceId,
    chatJid,
    connectionId,
    eventType: 'message_revoked',
    actorUserId: user.id,
    actorName: user.display_name,
  });
  wsBridge.broadcast({
    code: 'MESSAGE_REVOKED',
    message: 'revoked',
    device_id: deviceId,
    connection_id: connectionId,
    result: {chat_jid: chatJid, revoked_message_id: messageId},
  });

  return result;
}

export interface ForwardMessageBody {
  target_device_id?: unknown;
  target_jid?: unknown;
  content?: unknown;
  media_type?: unknown;
  filename?: unknown;
}

export async function forwardMessage(params: {
  user: PublicUser;
  sourceDeviceId: string;
  sourceChatJid: string;
  messageId: string;
  body: ForwardMessageBody;
  wsBridge: GowaWsBridge;
  // Stage 6 (F7): explicit connections for source and target when the
  // caller knows them; otherwise each is resolved from the live index.
  sourceConnectionId?: string;
  targetConnectionId?: string;
  // Task 0.4 (R1): same idempotency key as the text send (client UUID
  // for this forward press); timeoutMs is the gateway deadline for the
  // text branch (default 15 s).
  idempotencyKey?: string;
  timeoutMs?: number;
}): Promise<Record<string, unknown>> {
  const {user, sourceDeviceId, sourceChatJid, messageId, body, wsBridge} = params;
  const targetDeviceId =
    typeof body.target_device_id === 'string' && body.target_device_id.trim()
      ? body.target_device_id.trim()
      : sourceDeviceId;
  const rawTargetJid = typeof body.target_jid === 'string' ? body.target_jid.trim() : '';
  const targetJid = normalizeWhatsAppJid(rawTargetJid);

  if (!sourceDeviceId || !sourceChatJid || !messageId || isNewsletterJid(sourceChatJid)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'بيانات الرسالة المصدر غير صالحة');
  }
  if (!targetDeviceId || !targetJid || isNewsletterJid(targetJid)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'الحساب أو المستلم الهدف غير صالح');
  }

  // Stage 6 (F7): authorization precedes existence — the connection-
  // unaware checks run first so a device the user may not touch at all is
  // a 403, never a 404. Source and target may sit on different
  // connections; each is resolved once afterwards, and the scoped checks
  // below re-verify access on the exact resolved connections.
  assertInboxDeviceAccess(user, targetDeviceId);
  assertInboxChatReadAccess(
    user,
    sourceDeviceId,
    sourceChatJid,
    'ليس لديك صلاحية الوصول إلى الرسالة المصدر',
  );
  assertInboxChatContentAccess(user, sourceDeviceId, sourceChatJid);
  const sourceResolved = resolveSendConnection(sourceDeviceId, params.sourceConnectionId, wsBridge);
  const targetResolved = resolveSendConnection(targetDeviceId, params.targetConnectionId, wsBridge);
  const sourceConnectionId = sourceResolved.connectionId;
  const targetConnectionId = targetResolved.connectionId;
  assertInboxDeviceAccess(user, targetDeviceId, targetConnectionId);
  assertCanStartChatIfNew(user, targetDeviceId, targetJid, targetConnectionId);
  assertInboxChatReadAccess(
    user,
    sourceDeviceId,
    sourceChatJid,
    'ليس لديك صلاحية الوصول إلى الرسالة المصدر',
    sourceConnectionId,
  );
  assertInboxChatContentAccess(user, sourceDeviceId, sourceChatJid, sourceConnectionId);
  const cached = getCachedMessage(sourceDeviceId, sourceChatJid, messageId, sourceConnectionId);
  if (cached?.is_revoked) {
    throw new GowaError(400, 'MESSAGE_REVOKED', 'لا يمكن إعادة توجيه رسالة محذوفة');
  }

  const content = (
    cached?.content || (typeof body.content === 'string' ? body.content : '')
  ).trim();
  const mediaType = (
    cached?.media_type || (typeof body.media_type === 'string' ? body.media_type : '')
  ).trim();
  const filename = (
    cached?.filename || (typeof body.filename === 'string' ? body.filename : '')
  ).trim();
  const fallbackUrl = cached?.url?.trim() ?? '';

  if (!content && !mediaType) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'محتوى الرسالة غير متوفر لإعادة التوجيه');
  }

  await assertInboxDeviceConnected(
    targetDeviceId,
    'الحساب الهدف غير متصل حاليًا بواتساب. يرجى اختيار حساب متصل.',
    {connectionId: targetConnectionId, liveIndex: targetResolved.liveIndex},
  );

  let sent: {message_id: string | null; status: string; idempotency_key?: string} | undefined;
  let resolvedFilename = filename;
  let resolvedMediaType = mediaType;
  let resolvedLength = cached?.file_length ?? 0;

  if (mediaType) {
    let downloaded: GowaDownloadedMedia | null = null;
    try {
      const dl = await gowaFetch<GowaDownloadedMedia | null>(
        `/message/${encodeURIComponent(messageId)}/download`,
        {
          deviceId: sourceDeviceId,
          connectionId: sourceConnectionId,
          query: {phone: sourceChatJid},
          timeoutMs: 25_000,
        },
      );
      if (dl && (dl.file_path || dl.file_url)) {
        downloaded = dl;
      }
    } catch (err) {
      if (!fallbackUrl || fallbackUrl.includes('mmg.whatsapp.net')) {
        throw err;
      }
    }

    if (!downloaded && fallbackUrl && !fallbackUrl.includes('mmg.whatsapp.net')) {
      downloaded = {
        message_id: messageId,
        media_type: mediaType,
        filename,
        file_path: fallbackUrl,
        file_size: 0,
      };
    }

    const assetPath = downloaded?.file_path || downloaded?.file_url || '';
    if (!assetPath) {
      throw new GowaError(404, 'MEDIA_NOT_AVAILABLE', 'ملف الوسائط غير متوفر على الخادم لإعادة توجيهه');
    }

    const asset = await gowaFetchBinary(assetPath, {
      deviceId: sourceDeviceId,
      connectionId: sourceConnectionId,
    });
    const candidateName =
      filename || downloaded?.filename || asset.filename || 'forwarded-file';
    const mimeType = inferForwardMimeType(mediaType, candidateName, asset.contentType);
    const target = resolveGowaMediaTarget(mimeType, candidateName);

    const formData = new FormData();
    formData.set('phone', targetJid);
    formData.set('is_forwarded', 'true');
    if (target.supportsCaption && content) {
      formData.set('caption', content);
    }
    formData.set(
      target.fieldName,
      new Blob([new Uint8Array(asset.buffer)], {type: target.mimeType}),
      target.filename,
    );

    // Review fix 3 — the media forward dedups under the same key as a
    // text forward (kind 'forward', target scope). The download above
    // runs first: only the gateway POST itself is claimed, so a failed
    // download never burns the key.
    sent = await runIdempotentGatewaySend(
      normalizeIdempotencyKey(params.idempotencyKey) ?? crypto.randomUUID(),
      {userId: user.id, deviceId: targetDeviceId, chatJid: targetJid, connectionId: targetConnectionId, kind: 'forward'},
      () =>
        gowaFetch<{message_id: string; status: string}>(target.endpoint, {
          method: 'POST',
          deviceId: targetDeviceId,
          connectionId: targetConnectionId,
          formData,
          timeoutMs: 45_000,
        }),
    );
    resolvedFilename = target.filename;
    resolvedMediaType = target.mediaType;
    resolvedLength = asset.buffer.byteLength;
  } else {
    // Task 0.4 (R1): the text forward dedups under the same key as a
    // text send (the media forward above is out of 0.4's scope).
    sent = await runIdempotentGatewaySend(
      normalizeIdempotencyKey(params.idempotencyKey) ?? crypto.randomUUID(),
      {userId: user.id, deviceId: targetDeviceId, chatJid: targetJid, connectionId: targetConnectionId, kind: 'forward'},
      () =>
        gowaFetch<{message_id: string; status: string}>('/send/message', {
          method: 'POST',
          deviceId: targetDeviceId,
          connectionId: targetConnectionId,
          body: {
            phone: targetJid,
            message: content,
            is_forwarded: true,
          },
          timeoutMs: params.timeoutMs ?? 15_000,
        }),
    );
  }

  // Task 3.7 (D8): the cache steps run in ONE immediate transaction
  // after the gateway call succeeded — the gateway call itself stays
  // outside (a network effect cannot roll back). A failure here rolls
  // back both the cached message and the read mark; a retry with the
  // same idempotency key replays the gateway result and re-runs them.
  withImmediateTransaction(() => {
    if (sent?.message_id) {
      upsertCachedMessages(targetDeviceId, targetJid, [
        {
          id: sent.message_id,
          chat_jid: targetJid,
          sender_jid: 'me',
          content: mediaType && resolvedMediaType === 'audio' ? '' : content,
          timestamp: new Date().toISOString(),
          is_from_me: true,
          media_type: resolvedMediaType,
          filename: resolvedFilename,
          url: '',
          file_length: resolvedLength,
        },
      ], {connectionId: targetConnectionId});
    }
    markChatReadForUser(user.id, targetDeviceId, targetJid, targetConnectionId);
  });

  wsBridge.broadcast({
    code: 'CHAT_UPDATED',
    message: 'forwarded',
    device_id: targetDeviceId,
    connection_id: targetConnectionId,
    result: {chat_jid: targetJid, message_id: sent?.message_id},
  });

  return {
    ...(sent ?? {}),
    target_device_id: targetDeviceId,
    target_jid: targetJid,
  };
}
