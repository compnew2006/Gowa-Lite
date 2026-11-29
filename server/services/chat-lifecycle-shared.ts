import {GowaError} from '../errors.ts';
import {hasPermission, isAdminSubject} from '../rbac.ts';
import {
  isGroupJid,
  isNewsletterJid,
  isStatusBroadcastJid,
  normalizeWhatsAppJid,
} from '../../shared/whatsapp-identity.ts';
import type {PublicUser} from '../db.ts';
import type {ChatAssignmentInfo, ChatLifecycleEvent} from '../db/lifecycle-repo.ts';

/**
 * Shared internals for the chat-lifecycle modules (phase 3.2 split).
 * Only `normalizeLifecycleTarget` and `buildLifecycleWsPayload` are part of
 * the public surface — they are re-exported by `chat-lifecycle.ts`.
 * `hasSupervisorView` is the single definition of the supervisor view used
 * by the access, policy, assign and close modules.
 */

export interface ChatLifecycleWsPayload {
  code: 'CHAT_LIFECYCLE_UPDATED';
  message: string;
  device_id: string;
  result: {
    device_id: string;
    chat_jid: string;
    assignment: ChatAssignmentInfo;
    event?: ChatLifecycleEvent;
  };
}

export function hasSupervisorView(user: PublicUser): boolean {
  return isAdminSubject(user) || hasPermission(user, 'chats', 'view_all');
}

export function normalizeLifecycleTarget(
  rawDeviceId: string,
  rawChatJid: string,
): {deviceId: string; chatJid: string} {
  const deviceId = rawDeviceId.trim();
  const trimmedJid = rawChatJid.trim();
  const chatJid = normalizeWhatsAppJid(trimmedJid) || trimmedJid;

  if (!deviceId || !chatJid) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الحساب والمحادثة مطلوبان');
  }
  if (isStatusBroadcastJid(chatJid) || isNewsletterJid(chatJid) || isGroupJid(chatJid)) {
    throw new GowaError(
      400,
      'UNSUPPORTED_CHAT_TYPE',
      'لا تدعم المجموعات أو القنوات أو حالات واتساب دورة حياة المحادثات',
    );
  }
  return {deviceId, chatJid};
}

export function buildLifecycleWsPayload(
  assignment: ChatAssignmentInfo,
  event?: ChatLifecycleEvent,
): ChatLifecycleWsPayload {
  return {
    code: 'CHAT_LIFECYCLE_UPDATED',
    message: event?.event_type || assignment.status,
    device_id: assignment.device_id,
    result: {
      device_id: assignment.device_id,
      chat_jid: assignment.chat_jid,
      assignment,
      ...(event ? {event} : {}),
    },
  };
}
