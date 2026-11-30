import {GowaError} from '../errors.ts';
import {
  isGroupJid,
  isNewsletterJid,
  isStatusBroadcastJid,
  normalizeWhatsAppJid,
} from '../../shared/whatsapp-identity.ts';
import type {PublicUser} from '../db.ts';
import {
  defaultChatAssignment,
  readChatAssignmentRow,
  type ChatAssignmentInfo,
} from '../db/lifecycle-repo.ts';
import {hasSupervisorView, normalizeLifecycleTarget} from './chat-lifecycle-shared.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';

/** Chat kinds the lifecycle (and its redaction) applies to. */
export function isLifecycleApplicableJid(chatJid: string): boolean {
  const trimmed = chatJid.trim();
  if (!trimmed) return false;
  return !isStatusBroadcastJid(trimmed) && !isNewsletterJid(trimmed) && !isGroupJid(trimmed);
}

export type ChatRedactionReason = 'pending' | 'closed' | 'assigned_other';

export interface ChatContentAccessState {
  allowed: boolean;
  reason?: ChatRedactionReason;
  assignment: ChatAssignmentInfo;
}

/**
 * Stage 6 (F3 follow-up): '' means "unspecified", not the legacy scope.
 * A connection-unaware read resolves it to the device's single known
 * connection (or the default when unknown) so a real-scoped assignment
 * is never invisible to it — otherwise a lifecycle write that resolved
 * the connection (assign/close) forks a shadow '' row and a later ''
 * content check still sees the chat as pending. A non-empty connection
 * is already resolved by the caller and passes through untouched:
 * re-validating it here would 404 a device known only from the live
 * index. Several known connections without one given 400s (ambiguous).
 */
function resolveReadConnectionId(deviceId: string, connectionId: string): string {
  return connectionId ? connectionId : resolveRoutingConnectionId(deviceId, '');
}

export function getChatLifecycleState(
  deviceIdRaw: string,
  chatJidRaw: string,
  connectionId = '',
): ChatAssignmentInfo {
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  const effectiveConnectionId = resolveReadConnectionId(deviceId, connectionId);
  return (
    readChatAssignmentRow(deviceId, chatJid, effectiveConnectionId) ??
    (effectiveConnectionId
      ? readChatAssignmentRow(deviceId, chatJid, '')
      : null) ??
    defaultChatAssignment(deviceId, chatJid)
  );
}

export function getChatContentAccessState(
  user: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  // Stage 6 (F2): the connection the chat lives on. The assignment is
  // read exact-then-'' (pre-migration fallback) so a real-scope
  // assignment is never missed by a ''-only read.
  connectionId = '',
): ChatContentAccessState {
  const deviceId = deviceIdRaw.trim();
  const trimmedJid = chatJidRaw.trim();
  const chatJid = normalizeWhatsAppJid(trimmedJid) || trimmedJid;

  if (!deviceId || !chatJid || !isLifecycleApplicableJid(chatJid)) {
    return {
      allowed: true,
      assignment: defaultChatAssignment(deviceId, chatJid),
    };
  }

  const effectiveConnectionId = resolveReadConnectionId(deviceId, connectionId);
  const assignment =
    readChatAssignmentRow(deviceId, chatJid, effectiveConnectionId) ??
    (effectiveConnectionId ? readChatAssignmentRow(deviceId, chatJid, '') : null) ??
    defaultChatAssignment(deviceId, chatJid);
  if (hasSupervisorView(user)) {
    return {allowed: true, assignment};
  }
  if (assignment.status === 'open' && assignment.assigned_user_id === user.id) {
    return {allowed: true, assignment};
  }

  const reason: ChatRedactionReason =
    assignment.status === 'closed'
      ? 'closed'
      : assignment.status === 'open'
        ? 'assigned_other'
        : 'pending';

  return {allowed: false, reason, assignment};
}

export function assertChatContentAccess(
  user: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  connectionId = '',
): ChatAssignmentInfo {
  const state = getChatContentAccessState(user, deviceIdRaw, chatJidRaw, connectionId);
  if (!state.allowed) {
    throw new GowaError(
      403,
      'CHAT_CONTENT_REDACTED',
      'محتوى هذه المحادثة محجوب حاليًا حتى يتم استلامها أو فتحها',
      {redaction_reason: state.reason, assignment: state.assignment},
    );
  }
  return state.assignment;
}
