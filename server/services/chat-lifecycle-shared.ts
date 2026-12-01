import {GowaError} from '../errors.ts';
import {hasPermission, isAdminSubject} from '../rbac.ts';
import {
  isGroupJid,
  isNewsletterJid,
  isStatusBroadcastJid,
  normalizeWhatsAppJid,
} from '../../shared/whatsapp-identity.ts';
import {getDeletedChat, type PublicUser} from '../db.ts';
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
  // Stage 6 (F2): the connection the assignment lives on, so the WS gate
  // can scope the event to the (connection, device) pair instead of
  // dropping it as unscoped when the device exists on several gateways.
  connection_id: string;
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

/**
 * Re-review round 4 — tombstone guard for the lifecycle writers.
 * `claimChat` / `assignChat` / `closeChat` upsert an assignment row (and
 * close additionally queues a pending rating whose prompt the route
 * then sends over the gateway — a live WhatsApp message), so on a
 * deleted chat they resurrect the chat's rows. The guard throws 404
 * `CHAT_DELETED` before any write, at service level, so the single
 * routes and the bulk route (which delegates to the same functions)
 * are covered in one place. Same error shape as fix 3 (`inbox-notes`
 * / schedules routes): a literal Arabic server message, no i18n key.
 * `reopenChat` / `releaseChat` deliberately do NOT call this: they
 * return early with no assignment row, so they cannot resurrect one.
 */
export function assertChatNotDeleted(deviceId: string, chatJid: string, connectionId: string): void {
  if (getDeletedChat(connectionId, deviceId, chatJid)) {
    throw new GowaError(404, 'CHAT_DELETED', 'المحادثة محذوفة');
  }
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
    connection_id: assignment.connection_id ?? '',
    result: {
      device_id: assignment.device_id,
      chat_jid: assignment.chat_jid,
      assignment,
      ...(event ? {event} : {}),
    },
  };
}
