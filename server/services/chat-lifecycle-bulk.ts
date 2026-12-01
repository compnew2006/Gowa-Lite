import type {PublicUser} from '../db.ts';
import {withImmediateTransaction} from '../db/connection.ts';
import type {ChatAssignmentInfo, ChatLifecycleEvent} from '../db/lifecycle-repo.ts';
import {GowaError} from '../errors.ts';
import {hasPermission} from '../rbac.ts';
import {assignChat, releaseChat} from './chat-lifecycle-assign.ts';
import {closeChat, reopenChat} from './chat-lifecycle-close.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import {buildLifecycleWsPayload} from './chat-lifecycle-shared.ts';
import type {ChatLifecycleWsPayload} from './chat-lifecycle-shared.ts';

export interface BulkLifecycleItem {
  device_id: string;
  chat_jid: string;
  cached_title?: string;
  // Stage 6 (F2/F3): per-item connection; when absent it is resolved
  // per item below (single known connection) so the write never forks a
  // shadow '' row for a real-scoped assignment.
  connection_id?: string;
}

export function bulkChatLifecycle(
  actor: PublicUser,
  itemsRaw: unknown,
  actionRaw: unknown,
  options?: {assignedUserId?: number | null; note?: string; reason?: string},
): {
  succeeded: Array<{assignment: ChatAssignmentInfo; wsPayload?: ChatLifecycleWsPayload}>;
  failed: Array<{device_id: string; chat_jid: string; code: string; message: string}>;
} {
  const action = typeof actionRaw === 'string' ? actionRaw.trim() : '';
  if (action !== 'close' && action !== 'release' && action !== 'assign' && action !== 'reopen') {
    throw new GowaError(400, 'VALIDATION_ERROR', 'الإجراء الجماعي المطلوب غير صالح');
  }

  if (action === 'close' || action === 'reopen') {
    if (!hasPermission(actor, 'chats', 'close')) {
      throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية إغلاق أو إعادة فتح المحادثات');
    }
  } else if (!hasPermission(actor, 'chats', 'assign')) {
    throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية تعيين أو تحرير المحادثات');
  }

  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'يرجى تحديد محادثة واحدة على الأقل');
  }
  if (itemsRaw.length > 100) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'الحد الأقصى للإجراء الجماعي هو 100 محادثة في المرة الواحدة');
  }

  const deduped: BulkLifecycleItem[] = [];
  const seen = new Set<string>();
  for (const rawItem of itemsRaw) {
    if (typeof rawItem !== 'object' || rawItem === null) continue;
    const itemObj = rawItem as {device_id?: unknown; chat_jid?: unknown; cached_title?: unknown; connection_id?: unknown};
    const dev = typeof itemObj.device_id === 'string' ? itemObj.device_id.trim() : '';
    const jid = typeof itemObj.chat_jid === 'string' ? itemObj.chat_jid.trim() : '';
    if (!dev || !jid) continue;
    const conn = typeof itemObj.connection_id === 'string' ? itemObj.connection_id.trim() : '';
    const key = `${conn}::${dev}::${jid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      device_id: dev,
      chat_jid: jid,
      cached_title: typeof itemObj.cached_title === 'string' ? itemObj.cached_title : undefined,
      connection_id: conn || undefined,
    });
  }

  if (deduped.length === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'لم يتم العثور على محادثات صالحة للتنفيذ');
  }

  const succeeded: Array<{assignment: ChatAssignmentInfo; wsPayload?: ChatLifecycleWsPayload}> = [];
  const failed: Array<{device_id: string; chat_jid: string; code: string; message: string}> = [];

  // Task 3.5 (D13): ONE immediate transaction for the whole bulk
  // operation. Each item's closeChat/assignChat/... runs in a nested
  // SAVEPOINT (see withImmediateTransaction), so a per-item failure
  // rolls back only that item and is recorded in `failed` — while a
  // crash (or any error escaping the loop) rolls back the entire
  // batch instead of leaving it half-applied. No gateway or WS calls
  // happen inside: the payloads are only built here and broadcast by
  // the route after this returns.
  withImmediateTransaction(() => {
    for (const item of deduped) {
      try {
        // Stage 6 (F3 follow-up): resolve the item's connection here — an
        // unresolved '' would miss a real-scoped row and fork a shadow
        // assignment. Ambiguity is a per-item failure, not a whole-request
        // failure (caught below).
        const connectionId = resolveRoutingConnectionId(item.device_id, item.connection_id);
        let res: {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent};
        if (action === 'close') {
          res = closeChat(actor, item.device_id, item.chat_jid, {
            reason: options?.reason,
            cachedTitle: item.cached_title,
            connectionId,
          });
        } else if (action === 'release') {
          res = releaseChat(actor, item.device_id, item.chat_jid, {
            note: options?.note,
            cachedTitle: item.cached_title,
            connectionId,
          });
        } else if (action === 'reopen') {
          res = reopenChat(actor, item.device_id, item.chat_jid, {
            note: options?.note,
            cachedTitle: item.cached_title,
            connectionId,
          });
        } else {
          const targetId = options?.assignedUserId === undefined ? null : options.assignedUserId;
          res = assignChat(actor, item.device_id, item.chat_jid, targetId, {
            note: options?.note,
            cachedTitle: item.cached_title,
            connectionId,
          });
        }
        succeeded.push({
          assignment: res.assignment,
          wsPayload: res.event ? buildLifecycleWsPayload(res.assignment, res.event) : undefined,
        });
      } catch (err) {
        if (err instanceof GowaError) {
          failed.push({
            device_id: item.device_id,
            chat_jid: item.chat_jid,
            code: err.code,
            message: err.message,
          });
        } else {
          failed.push({
            device_id: item.device_id,
            chat_jid: item.chat_jid,
            code: 'INTERNAL_ERROR',
            message: 'تعذر تنفيذ الإجراء لهذه المحادثة',
          });
        }
      }
    }
  });

  return {succeeded, failed};
}
