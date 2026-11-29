import type {PublicUser} from '../db.ts';
import type {ChatAssignmentInfo, ChatLifecycleEvent} from '../db/lifecycle-repo.ts';
import {GowaError} from '../errors.ts';
import {hasPermission} from '../rbac.ts';
import {assignChat, releaseChat} from './chat-lifecycle-assign.ts';
import {closeChat, reopenChat} from './chat-lifecycle-close.ts';
import {buildLifecycleWsPayload} from './chat-lifecycle-shared.ts';
import type {ChatLifecycleWsPayload} from './chat-lifecycle-shared.ts';

export interface BulkLifecycleItem {
  device_id: string;
  chat_jid: string;
  cached_title?: string;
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
    const itemObj = rawItem as {device_id?: unknown; chat_jid?: unknown; cached_title?: unknown};
    const dev = typeof itemObj.device_id === 'string' ? itemObj.device_id.trim() : '';
    const jid = typeof itemObj.chat_jid === 'string' ? itemObj.chat_jid.trim() : '';
    if (!dev || !jid) continue;
    const key = `${dev}::${jid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      device_id: dev,
      chat_jid: jid,
      cached_title: typeof itemObj.cached_title === 'string' ? itemObj.cached_title : undefined,
    });
  }

  if (deduped.length === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'لم يتم العثور على محادثات صالحة للتنفيذ');
  }

  const succeeded: Array<{assignment: ChatAssignmentInfo; wsPayload?: ChatLifecycleWsPayload}> = [];
  const failed: Array<{device_id: string; chat_jid: string; code: string; message: string}> = [];

  for (const item of deduped) {
    try {
      let res: {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent};
      if (action === 'close') {
        res = closeChat(actor, item.device_id, item.chat_jid, {
          reason: options?.reason,
          cachedTitle: item.cached_title,
        });
      } else if (action === 'release') {
        res = releaseChat(actor, item.device_id, item.chat_jid, {
          note: options?.note,
          cachedTitle: item.cached_title,
        });
      } else if (action === 'reopen') {
        res = reopenChat(actor, item.device_id, item.chat_jid, {
          note: options?.note,
          cachedTitle: item.cached_title,
        });
      } else {
        const targetId = options?.assignedUserId === undefined ? null : options.assignedUserId;
        res = assignChat(actor, item.device_id, item.chat_jid, targetId, {
          note: options?.note,
          cachedTitle: item.cached_title,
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

  return {succeeded, failed};
}
