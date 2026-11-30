import {getSetting, setSetting, withImmediateTransaction, type PublicUser} from '../db.ts';
import {
  defaultChatAssignment,
  insertChatLifecycleEventRow,
  readChatAssignmentRowWithFallback,
  resolveKnownChatActivityMs,
  upsertChatAssignmentRow,
  type ChatAssignmentInfo,
} from '../db/lifecycle-repo.ts';
import {GowaError} from '../errors.ts';
import {hasPermission} from '../rbac.ts';
import {isGroupJid, normalizeWhatsAppJid} from '../../shared/whatsapp-identity.ts';
import {buildLifecycleWsPayload, hasSupervisorView, normalizeLifecycleTarget} from './chat-lifecycle-shared.ts';
import type {ChatLifecycleWsPayload} from './chat-lifecycle-shared.ts';

export type UnassignedReplyPolicy = 'auto_claim' | 'allow_without_claim' | 'require_claim';
export type ClosedReplyPolicy = 'block' | 'reopen_and_claim';

export interface InboxPolicy {
  unassigned_reply_policy: UnassignedReplyPolicy;
  closed_reply_policy: ClosedReplyPolicy;
}

const DEFAULT_INBOX_POLICY: InboxPolicy = {
  unassigned_reply_policy: 'auto_claim',
  closed_reply_policy: 'block',
};

const VALID_UNASSIGNED_POLICIES = new Set<UnassignedReplyPolicy>([
  'auto_claim',
  'allow_without_claim',
  'require_claim',
]);
const VALID_CLOSED_POLICIES = new Set<ClosedReplyPolicy>(['block', 'reopen_and_claim']);

export function getInboxPolicy(): InboxPolicy {
  const raw = getSetting('inbox_policy');
  if (!raw) return {...DEFAULT_INBOX_POLICY};
  try {
    const parsed = JSON.parse(raw) as Partial<InboxPolicy>;
    const unassigned = VALID_UNASSIGNED_POLICIES.has(
      parsed.unassigned_reply_policy as UnassignedReplyPolicy,
    )
      ? (parsed.unassigned_reply_policy as UnassignedReplyPolicy)
      : DEFAULT_INBOX_POLICY.unassigned_reply_policy;
    const closed = VALID_CLOSED_POLICIES.has(parsed.closed_reply_policy as ClosedReplyPolicy)
      ? (parsed.closed_reply_policy as ClosedReplyPolicy)
      : DEFAULT_INBOX_POLICY.closed_reply_policy;
    return {
      unassigned_reply_policy: unassigned,
      closed_reply_policy: closed,
    };
  } catch {
    return {...DEFAULT_INBOX_POLICY};
  }
}

export function updateInboxPolicy(input: {
  unassigned_reply_policy?: unknown;
  closed_reply_policy?: unknown;
}): InboxPolicy {
  const current = getInboxPolicy();
  let nextUnassigned = current.unassigned_reply_policy;
  let nextClosed = current.closed_reply_policy;

  if (input.unassigned_reply_policy !== undefined) {
    if (
      typeof input.unassigned_reply_policy !== 'string' ||
      !VALID_UNASSIGNED_POLICIES.has(input.unassigned_reply_policy as UnassignedReplyPolicy)
    ) {
      throw new GowaError(400, 'VALIDATION_ERROR', 'سياسة الرد على المحادثات غير المستلمة غير صالحة');
    }
    nextUnassigned = input.unassigned_reply_policy as UnassignedReplyPolicy;
  }

  if (input.closed_reply_policy !== undefined) {
    if (
      typeof input.closed_reply_policy !== 'string' ||
      !VALID_CLOSED_POLICIES.has(input.closed_reply_policy as ClosedReplyPolicy)
    ) {
      throw new GowaError(400, 'VALIDATION_ERROR', 'سياسة الرد على المحادثات المغلقة غير صالحة');
    }
    nextClosed = input.closed_reply_policy as ClosedReplyPolicy;
  }

  const nextPolicy: InboxPolicy = {
    unassigned_reply_policy: nextUnassigned,
    closed_reply_policy: nextClosed,
  };
  setSetting('inbox_policy', JSON.stringify(nextPolicy));
  return nextPolicy;
}

export function enforceInboxPolicyBeforeSend(
  actor: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  cachedTitle?: string,
  // Stage 6 (F2/F3): the send path's resolved connection — the assignment
  // read/write is scoped to it (exact, then the pre-migration '' row).
  connectionId = '',
): {assignment: ChatAssignmentInfo; lifecycleEvent: ChatLifecycleWsPayload | null} {
  const trimmedDevice = deviceIdRaw.trim();
  const trimmedJid = chatJidRaw.trim();
  const normalizedJid = normalizeWhatsAppJid(trimmedJid) || trimmedJid;
  if (trimmedDevice && normalizedJid && isGroupJid(normalizedJid)) {
    return {
      assignment: defaultChatAssignment(trimmedDevice, normalizedJid),
      lifecycleEvent: null,
    };
  }
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const policy = getInboxPolicy();
  const supervisor = hasSupervisorView(actor);
  const canAssign = hasPermission(actor, 'chats', 'assign');
  const canClose = hasPermission(actor, 'chats', 'close');

  return withImmediateTransaction(() => {
    const found = readChatAssignmentRowWithFallback(deviceId, chatJid, connectionId);
    const existing = found ?? defaultChatAssignment(deviceId, chatJid);
    // A found row keeps its own scope; a brand-new assignment is created
    // under the requested connection.
    const writeConnectionId = found?.connection_id ?? connectionId;

    if (existing.status === 'closed') {
      if (policy.closed_reply_policy === 'block') {
        throw new GowaError(
          409,
          'CHAT_CLOSED',
          'هذه المحادثة مغلقة حاليًا؛ يرجى إعادة فتحها قبل إرسال الرد',
          {assignment: existing},
        );
      }
      if (!canClose && !supervisor) {
        throw new GowaError(
          403,
          'FORBIDDEN',
          'ليس لديك صلاحية إعادة فتح المحادثات المغلقة',
        );
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const activityMs = resolveKnownChatActivityMs(deviceId, chatJid, Math.max(existing.last_activity_ms, nowMs), writeConnectionId);
      const assignment = upsertChatAssignmentRow({
        deviceId,
        chatJid,
        connectionId: writeConnectionId,
        status: canAssign ? 'open' : 'pending',
        assignedUserId: canAssign ? actor.id : null,
        assignedAt: canAssign ? nowIso : null,
        claimedAt: canAssign ? nowIso : null,
        closedById: null,
        closedAt: null,
        closeReason: '',
        cachedTitle: (cachedTitle ?? '').trim() || existing.cached_title,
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
        targetUserId: canAssign ? actor.id : null,
        targetName: canAssign ? actor.display_name : '',
        createdAt: nowIso,
        createdAtMs: nowMs,
      });
      return {assignment, lifecycleEvent: buildLifecycleWsPayload(assignment, event)};
    }

    if (existing.status === 'open') {
      if (
        existing.assigned_user_id !== null &&
        existing.assigned_user_id !== actor.id &&
        !supervisor
      ) {
        const ownerName = existing.assigned_user_name || 'وكيل آخر';
        throw new GowaError(
          403,
          'CHAT_ASSIGNED_TO_OTHER',
          `هذه المحادثة مسندة حاليًا إلى ${ownerName}`,
          {assignment: existing},
        );
      }
      return {assignment: existing, lifecycleEvent: null};
    }

    // Status is 'pending'
    if (policy.unassigned_reply_policy === 'require_claim') {
      throw new GowaError(
        409,
        'CLAIM_REQUIRED',
        'سياسة العمل تتطلب استلام المحادثة أولًا قبل الرد عليها',
        {assignment: existing},
      );
    }

    if (policy.unassigned_reply_policy === 'auto_claim' && canAssign) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const activityMs = resolveKnownChatActivityMs(deviceId, chatJid, Math.max(existing.last_activity_ms, nowMs), writeConnectionId);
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
        cachedTitle: (cachedTitle ?? '').trim() || existing.cached_title,
        lastActivityMs: activityMs,
        updatedAt: nowMs,
      });
      const event = insertChatLifecycleEventRow({
        deviceId,
        chatJid,
        connectionId: writeConnectionId,
        eventType: 'auto_claimed',
        actorUserId: actor.id,
        actorName: actor.display_name,
        targetUserId: actor.id,
        targetName: actor.display_name,
        createdAt: nowIso,
        createdAtMs: nowMs,
      });
      return {assignment, lifecycleEvent: buildLifecycleWsPayload(assignment, event)};
    }

    return {assignment: existing, lifecycleEvent: null};
  });
}
