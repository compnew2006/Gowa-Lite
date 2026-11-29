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

export function getChatLifecycleState(deviceIdRaw: string, chatJidRaw: string): ChatAssignmentInfo {
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  return readChatAssignmentRow(deviceId, chatJid) ?? defaultChatAssignment(deviceId, chatJid);
}

export function getChatContentAccessState(
  user: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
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

  const assignment =
    readChatAssignmentRow(deviceId, chatJid) ?? defaultChatAssignment(deviceId, chatJid);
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
): ChatAssignmentInfo {
  const state = getChatContentAccessState(user, deviceIdRaw, chatJidRaw);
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
