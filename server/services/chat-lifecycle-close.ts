import {withImmediateTransaction, type PublicUser} from '../db.ts';
import {
  defaultChatAssignment,
  insertChatLifecycleEventRow,
  readChatAssignmentRowWithFallback,
  resolveKnownChatActivityMs,
  upsertChatAssignmentRow,
  type ChatAssignmentInfo,
  type ChatLifecycleEvent,
} from '../db/lifecycle-repo.ts';
import {GowaError} from '../errors.ts';
import {hasDeviceAccess, hasPermission} from '../rbac.ts';
import {expireChatCloseRatings, queueChatCloseRating} from './chat-close-rating.ts';
import {hasSupervisorView, assertChatNotDeleted, normalizeLifecycleTarget} from './chat-lifecycle-shared.ts';

export function closeChat(
  actor: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  options?: {reason?: string; cachedTitle?: string; connectionId?: string},
): {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent} {
  if (!hasPermission(actor, 'chats', 'close')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية إغلاق المحادثات');
  }
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const connectionId = options?.connectionId ?? '';
  if (!hasDeviceAccess(actor, deviceId, connectionId)) {
    throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
  }
  // Before the transaction (and before queueChatCloseRating inside it):
  // a throw here means the route never sees result.event.id, so no
  // rating prompt is sent for a deleted chat.
  assertChatNotDeleted(deviceId, chatJid, connectionId);

  return withImmediateTransaction(() => {
    const existing = readChatAssignmentRowWithFallback(deviceId, chatJid, connectionId);
    const writeConnectionId = existing?.connection_id ?? connectionId;
    const supervisor = hasSupervisorView(actor);

    if (existing?.status === 'closed') {
      return {assignment: existing};
    }

    if (
      existing?.status === 'open' &&
      existing.assigned_user_id !== null &&
      existing.assigned_user_id !== actor.id &&
      !supervisor
    ) {
      throw new GowaError(
        403,
        'FORBIDDEN',
        'لا يمكنك إغلاق محادثة مسندة لوكيل آخر',
      );
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cleanReason = (options?.reason ?? '').trim().slice(0, 500);
    const activityMs = resolveKnownChatActivityMs(
      deviceId,
      chatJid,
      existing?.last_activity_ms ?? 0,
      writeConnectionId,
    );
    const cachedTitle = (options?.cachedTitle ?? '').trim() || existing?.cached_title || '';

    const ratedUserId =
      existing?.status === 'open' && existing.assigned_user_id !== null
        ? existing.assigned_user_id
        : actor.id;
    const ratedUserName =
      existing?.status === 'open' && existing.assigned_user_id !== null
        ? (existing.assigned_user_name || actor.display_name)
        : actor.display_name;

    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      status: 'closed',
      assignedUserId: null,
      assignedAt: null,
      claimedAt: null,
      closedById: actor.id,
      closedAt: nowIso,
      closeReason: cleanReason,
      cachedTitle,
      lastActivityMs: activityMs,
      updatedAt: nowMs,
    });

    const event = insertChatLifecycleEventRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      eventType: 'closed',
      actorUserId: actor.id,
      actorName: actor.display_name,
      targetUserId: ratedUserId !== actor.id ? ratedUserId : null,
      targetName: ratedUserId !== actor.id ? ratedUserName : '',
      note: cleanReason,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    queueChatCloseRating(deviceId, chatJid, event.id, nowMs, {
      ratedUserId,
      ratedUserName,
      closedByUserId: actor.id,
    }, writeConnectionId);
    return {assignment, event};
  });
}

export function reopenChat(
  actor: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  options?: {assignToSelf?: boolean; note?: string; cachedTitle?: string; connectionId?: string},
): {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent} {
  if (!hasPermission(actor, 'chats', 'close')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية إعادة فتح المحادثات');
  }
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const connectionId = options?.connectionId ?? '';
  if (!hasDeviceAccess(actor, deviceId, connectionId)) {
    throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
  }

  return withImmediateTransaction(() => {
    const existing = readChatAssignmentRowWithFallback(deviceId, chatJid, connectionId);
    const writeConnectionId = existing?.connection_id ?? connectionId;
    if (!existing || existing.status !== 'closed') {
      return {assignment: existing ?? defaultChatAssignment(deviceId, chatJid)};
    }

    expireChatCloseRatings(deviceId, chatJid, writeConnectionId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const shouldClaim = Boolean(options?.assignToSelf) && hasPermission(actor, 'chats', 'assign');
    const activityMs = resolveKnownChatActivityMs(deviceId, chatJid, existing.last_activity_ms, writeConnectionId);
    const cachedTitle = (options?.cachedTitle ?? '').trim() || existing.cached_title || '';

    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      status: shouldClaim ? 'open' : 'pending',
      assignedUserId: shouldClaim ? actor.id : null,
      assignedAt: shouldClaim ? nowIso : null,
      claimedAt: shouldClaim ? nowIso : null,
      closedById: null,
      closedAt: null,
      closeReason: '',
      cachedTitle,
      lastActivityMs: activityMs,
      updatedAt: nowMs,
    });

    const event = insertChatLifecycleEventRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      eventType: 'reopened',
      actorUserId: actor.id,
      actorName: actor.display_name,
      targetUserId: shouldClaim ? actor.id : null,
      targetName: shouldClaim ? actor.display_name : '',
      note: options?.note,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return {assignment, event};
  });
}
