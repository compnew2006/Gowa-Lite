import type {NextFunction, Response} from 'express';
import {getCachedMessage, type ConversationNote, type PublicUser} from '../db.ts';
import {GowaError} from '../errors.ts';
import {assertDeviceAccess, handleRouteError, readRequestConnectionId} from './auth.ts';
import {hasChatReadPermission, hasPermission, isAdminSubject} from '../rbac.ts';
import {decodeRouteParam} from '../security.ts';
import {
  assertChatContentAccess,
  type ChatAssignmentInfo,
} from '../services/chat-lifecycle.ts';
import {assertChatNotBlocked, assertDeviceConnected} from '../services/gowa-guards.ts';
import type {AuthedRequest} from '../types.ts';

/**
 * Shared inbox guard (phase 3.1): the one place that owns the repeated
 * account/block/content context checks for the six `inbox-*` routers.
 *
 * Layers, in the order routes apply them (all delegate, none decide here
 * with route-local logic):
 * 1. device access — the user may use this WhatsApp account
 *    (`assertDeviceAccess` from `server/middleware/auth.ts`);
 * 2. chat read permission — the user's role may read this chat kind
 *    (`hasChatReadPermission` from `server/rbac.ts`);
 * 3. chat content access — lifecycle redaction: pending / assigned to
 *    another agent / closed (`assertChatContentAccess`);
 * 4. send context — the chat is not blocked and the device is connected
 *    (`assertChatNotBlocked` / `assertDeviceConnected` from
 *    `server/services/gowa-guards.ts`).
 *
 * The redaction *response shape* (`content_redacted: true` with a reason)
 * stays in the GET routes that need it — those call
 * `getChatContentAccessState` (a service function, not local logic) and
 * branch on its result instead of throwing.
 */

export function assertInboxDeviceAccess(
  user: PublicUser | undefined,
  deviceId: string,
  connectionId?: string,
): void {
  assertDeviceAccess(user, deviceId, connectionId);
}

export function requireInboxDeviceAccess(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): void {
  try {
    assertDeviceAccess(
      req.user,
      decodeRouteParam(req.params.deviceId),
      readRequestConnectionId(req),
    );
    next();
  } catch (err) {
    handleRouteError(res, err);
  }
}

export function assertInboxChatReadAccess(
  user: PublicUser | undefined,
  deviceId: string,
  chatJid: string,
  forbiddenMessage = 'ليس لديك صلاحية تنفيذ هذا الإجراء',
  connectionId?: string,
): void {
  assertDeviceAccess(user, deviceId, connectionId);
  if (!user || !hasChatReadPermission(user, chatJid)) {
    throw new GowaError(403, 'FORBIDDEN', forbiddenMessage);
  }
}

export function assertInboxChatContentAccess(
  user: PublicUser,
  deviceIdRaw: string,
  chatJidRaw: string,
  connectionId?: string,
): ChatAssignmentInfo {
  assertDeviceAccess(user, deviceIdRaw.trim(), connectionId);
  return assertChatContentAccess(user, deviceIdRaw, chatJidRaw, connectionId);
}

/** Middleware for `:deviceId/:jid` routes that throw on redacted content. */
export function requireInboxChatAccess(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): void {
  try {
    assertInboxChatContentAccess(
      req.user!,
      decodeRouteParam(req.params.deviceId),
      decodeRouteParam(req.params.jid),
      readRequestConnectionId(req),
    );
    next();
  } catch (err) {
    handleRouteError(res, err);
  }
}

export function assertInboxChatNotBlocked(
  deviceId: string,
  chatJid: string,
  connectionId?: string,
): void {
  assertChatNotBlocked(deviceId, chatJid, connectionId);
}

export async function assertInboxDeviceConnected(
  deviceId: string,
  disconnectedMessage?: string,
  options?: {connectionId?: string; liveIndex?: Map<string, Set<string>>},
): Promise<void> {
  await assertDeviceConnected(deviceId, disconnectedMessage, options);
}

/**
 * Send-path context: blocked check first (same order as the send routes
 * used before), then the live connection check. `checkBlocked: false`
 * skips the block check for paths that never send (reaction/revoke).
 * Stage 6 (F3/F7): the resolved connection is passed in — the block
 * check and the live check both run on that connection, never on a
 * guessed default.
 */
export async function assertInboxSendContext(
  deviceId: string,
  chatJid: string,
  options?: {
    checkBlocked?: boolean;
    disconnectedMessage?: string;
    connectionId?: string;
    liveIndex?: Map<string, Set<string>>;
  },
): Promise<void> {
  if (options?.checkBlocked !== false) {
    assertInboxChatNotBlocked(deviceId, chatJid, options?.connectionId);
  }
  await assertInboxDeviceConnected(deviceId, options?.disconnectedMessage, {
    connectionId: options?.connectionId,
    liveIndex: options?.liveIndex,
  });
}

/**
 * Revoke ownership rule: `chats:revoke` may revoke anything;
 * `chats:revoke_own` only: the cached message must prove it was sent from
 * this device. Fail closed — no cached message, or no proof of ownership,
 * means refusal without calling GOWA. Stage 6 (F1): the proof is read
 * from the connection the message lives on.
 */
export function assertCanRevokeMessage(
  user: PublicUser,
  deviceId: string,
  chatJid: string,
  messageId: string,
  connectionId = '',
): void {
  if (hasPermission(user, 'chats', 'revoke')) return;
  const cached = getCachedMessage(deviceId, chatJid, messageId, connectionId);
  if (cached?.is_from_me !== true) {
    throw new GowaError(403, 'FORBIDDEN', 'لا يمكنك سحب إلا رسائلك أنت');
  }
}

function canModerateNotes(user: PublicUser): boolean {
  return isAdminSubject(user) || hasPermission(user, 'notes', 'delete');
}

/** Note edit rule: only the author may change content, unless moderator. */
export function assertCanEditNote(
  user: PublicUser,
  existing: Pick<ConversationNote, 'created_by_id'>,
  hasContent: boolean,
): void {
  if (hasContent && existing.created_by_id !== user.id && !canModerateNotes(user)) {
    throw new GowaError(403, 'FORBIDDEN', 'يمكنك تعديل ملاحظاتك فقط');
  }
}

/** Note delete rule: only the author may delete, unless moderator. */
export function assertCanDeleteNote(
  user: PublicUser,
  existing: Pick<ConversationNote, 'created_by_id'>,
): void {
  if (existing.created_by_id !== user.id && !canModerateNotes(user)) {
    throw new GowaError(403, 'FORBIDDEN', 'يمكنك حذف ملاحظاتك فقط');
  }
}
