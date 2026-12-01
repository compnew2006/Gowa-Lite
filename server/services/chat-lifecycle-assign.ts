import {getUserById, listUsers, withImmediateTransaction, type PublicUser} from '../db.ts';
import {
  defaultChatAssignment,
  getOpenChatCountsByUser,
  insertChatLifecycleEventRow,
  readChatAssignmentRowWithFallback,
  resolveKnownChatActivityMs,
  upsertChatAssignmentRow,
  type ChatAssignmentInfo,
  type ChatLifecycleEvent,
  type ChatLifecycleEventType,
} from '../db/lifecycle-repo.ts';
import {GowaError} from '../errors.ts';
import {hasAnyPermission, hasDeviceAccess, hasPermission} from '../rbac.ts';
import {hasSupervisorView, assertChatNotDeleted, normalizeLifecycleTarget} from './chat-lifecycle-shared.ts';

export interface AssignableAgent {
  id: number;
  username: string;
  display_name: string;
  role_slug: string;
  role_name: string;
  open_chat_count: number;
}

export function listAssignableAgents(deviceIdRaw: string, connectionId?: string): AssignableAgent[] {
  const deviceId = deviceIdRaw.trim();
  if (!deviceId) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الحساب مطلوب');
  }

  const countsByUser = getOpenChatCountsByUser();

  const eligible = listUsers()
    .filter(
      (u) =>
        u.is_active &&
        hasDeviceAccess(u, deviceId, connectionId) &&
        hasAnyPermission(u, ['chats:read', 'chats:write']),
    )
    .map<AssignableAgent>((u) => ({
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      role_slug: u.role_slug,
      role_name: u.role_name,
      open_chat_count: countsByUser.get(u.id) ?? 0,
    }));

  eligible.sort((a, b) => {
    if (a.open_chat_count !== b.open_chat_count) {
      return a.open_chat_count - b.open_chat_count;
    }
    return a.display_name.localeCompare(b.display_name);
  });

  return eligible;
}

export function claimChat(
  actor: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  options?: {cachedTitle?: string; connectionId?: string},
): {assignment: ChatAssignmentInfo; event: ChatLifecycleEvent} {
  if (!hasPermission(actor, 'chats', 'assign')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية استلام المحادثات');
  }
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const connectionId = options?.connectionId ?? '';
  if (!hasDeviceAccess(actor, deviceId, connectionId)) {
    throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
  }
  assertChatNotDeleted(deviceId, chatJid, connectionId);

  return withImmediateTransaction(() => {
    const existing = readChatAssignmentRowWithFallback(deviceId, chatJid, connectionId);
    const writeConnectionId = existing?.connection_id ?? connectionId;
    if (existing?.status === 'closed') {
      throw new GowaError(
        409,
        'CHAT_CLOSED',
        'هذه المحادثة مغلقة حاليًا؛ يرجى إعادة فتحها قبل الاستلام',
        {assignment: existing},
      );
    }
    if (existing?.status === 'open' && existing.assigned_user_id !== null) {
      const ownerName = existing.assigned_user_name || 'وكيل آخر';
      throw new GowaError(
        409,
        'ALREADY_CLAIMED',
        `تم استلام هذه المحادثة بالفعل بواسطة ${ownerName}`,
        {assignment: existing},
      );
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const activityMs = resolveKnownChatActivityMs(
      deviceId,
      chatJid,
      existing?.last_activity_ms ?? 0,
      writeConnectionId,
    );
    const cachedTitle = (options?.cachedTitle ?? '').trim() || existing?.cached_title || '';

    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      status: 'open',
      assignedUserId: actor.id,
      assignedAt: nowIso,
      claimedAt: nowIso,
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
      eventType: 'claimed',
      actorUserId: actor.id,
      actorName: actor.display_name,
      targetUserId: actor.id,
      targetName: actor.display_name,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return {assignment, event};
  });
}

export function assignChat(
  actor: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  targetUserId: number | null,
  options?: {note?: string; cachedTitle?: string; connectionId?: string},
): {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent} {
  if (targetUserId === null) {
    return releaseChat(actor, deviceIdRaw, chatJidRaw, options);
  }

  if (!hasPermission(actor, 'chats', 'assign')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية تعيين المحادثات');
  }
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const connectionId = options?.connectionId ?? '';
  if (!hasDeviceAccess(actor, deviceId, connectionId)) {
    throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
  }
  assertChatNotDeleted(deviceId, chatJid, connectionId);

  const targetUser = getUserById(targetUserId);
  if (!targetUser) {
    throw new GowaError(404, 'USER_NOT_FOUND', 'المستخدم المحدد غير موجود');
  }
  if (!targetUser.is_active) {
    throw new GowaError(400, 'USER_INACTIVE', 'لا يمكن تعيين محادثة إلى مستخدم معطّل');
  }
  if (!hasDeviceAccess(targetUser, deviceId, connectionId)) {
    throw new GowaError(
      403,
      'TARGET_DEVICE_FORBIDDEN',
      'المستخدم المحدد غير مخوّل للوصول إلى حساب واتساب هذا',
    );
  }
  if (!hasAnyPermission(targetUser, ['chats:read', 'chats:write'])) {
    throw new GowaError(
      400,
      'TARGET_LACKS_CHAT_PERMISSION',
      'الدور الوظيفي للمستخدم المحدد لا يشمل الوصول إلى المحادثات',
    );
  }

  return withImmediateTransaction(() => {
    const existing = readChatAssignmentRowWithFallback(deviceId, chatJid, connectionId);
    const writeConnectionId = existing?.connection_id ?? connectionId;
    const supervisor = hasSupervisorView(actor);

    if (!supervisor) {
      if (existing?.status === 'closed') {
        throw new GowaError(
          403,
          'FORBIDDEN',
          'لا يمكنك تعيين محادثة مغلقة؛ يرجى إعادة فتحها أولًا',
        );
      }
      if (
        existing?.status === 'open' &&
        existing.assigned_user_id !== null &&
        existing.assigned_user_id !== actor.id
      ) {
        throw new GowaError(
          403,
          'FORBIDDEN',
          'لا يمكنك إعادة تعيين محادثة مسندة لوكيل آخر',
        );
      }
    }

    if (existing?.status === 'open' && existing.assigned_user_id === targetUser.id) {
      return {assignment: existing};
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const isTransfer =
      existing?.status === 'open' &&
      existing.assigned_user_id !== null &&
      existing.assigned_user_id !== targetUser.id;
    const isSelfClaim = targetUser.id === actor.id && existing?.status !== 'open';
    const eventType: ChatLifecycleEventType = isTransfer
      ? 'transferred'
      : isSelfClaim
        ? 'claimed'
        : 'assigned';

    const activityMs = resolveKnownChatActivityMs(
      deviceId,
      chatJid,
      existing?.last_activity_ms ?? 0,
      writeConnectionId,
    );
    const cachedTitle = (options?.cachedTitle ?? '').trim() || existing?.cached_title || '';

    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      status: 'open',
      assignedUserId: targetUser.id,
      assignedAt: nowIso,
      claimedAt: targetUser.id === actor.id ? nowIso : existing?.claimed_at ?? null,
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
      eventType,
      actorUserId: actor.id,
      actorName: actor.display_name,
      targetUserId: targetUser.id,
      targetName: targetUser.display_name,
      note: options?.note,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return {assignment, event};
  });
}

export function releaseChat(
  actor: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  options?: {note?: string; cachedTitle?: string; connectionId?: string},
): {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent} {
  if (!hasPermission(actor, 'chats', 'assign')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية تحرير المحادثات');
  }
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const connectionId = options?.connectionId ?? '';
  if (!hasDeviceAccess(actor, deviceId, connectionId)) {
    throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
  }

  return withImmediateTransaction(() => {
    const existing = readChatAssignmentRowWithFallback(deviceId, chatJid, connectionId);
    const writeConnectionId = existing?.connection_id ?? connectionId;
    const supervisor = hasSupervisorView(actor);

    if (!existing || existing.status === 'pending') {
      return {assignment: existing ?? defaultChatAssignment(deviceId, chatJid)};
    }

    if (existing.status === 'closed' && !supervisor) {
      throw new GowaError(
        403,
        'FORBIDDEN',
        'لا يمكن تحرير محادثة مغلقة مباشرة؛ يجب إعادة فتحها أولًا',
      );
    }

    if (
      existing.status === 'open' &&
      existing.assigned_user_id !== null &&
      existing.assigned_user_id !== actor.id &&
      !supervisor
    ) {
      throw new GowaError(403, 'FORBIDDEN', 'يمكنك تحرير المحادثات المسندة إليك فقط');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const activityMs = resolveKnownChatActivityMs(deviceId, chatJid, existing.last_activity_ms, writeConnectionId);
    const cachedTitle = (options?.cachedTitle ?? '').trim() || existing.cached_title || '';

    const assignment = upsertChatAssignmentRow({
      deviceId,
      chatJid,
      connectionId: writeConnectionId,
      status: 'pending',
      assignedUserId: null,
      assignedAt: null,
      claimedAt: null,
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
      eventType: 'released',
      actorUserId: actor.id,
      actorName: actor.display_name,
      targetUserId: existing.assigned_user_id,
      targetName: existing.assigned_user_name ?? '',
      note: options?.note,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return {assignment, event};
  });
}
