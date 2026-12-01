/**
 * Chat lifecycle — public facade (phase 3.2 split).
 *
 * The implementation now lives in domain modules behind the same exported
 * signatures; this file only re-exports them, plus the two small helpers
 * (`syncAssignmentMetadataFromChats`, `listChatLifecycleEvents`) that belong
 * to no single domain.
 * - access: `chat-lifecycle-access.ts` (redaction / content access)
 * - policy: `chat-lifecycle-policy.ts` (inbox policy, send policy)
 * - assign: `chat-lifecycle-assign.ts` (claim / assign / release / agents)
 * - close: `chat-lifecycle-close.ts` (close / reopen)
 * - incoming: `chat-lifecycle-incoming.ts` (customer-message reopen)
 * - bulk: `chat-lifecycle-bulk.ts` (bulk lifecycle actions)
 * - shared: `chat-lifecycle-shared.ts` (supervisor view, target
 *   normalization, WS payload builder)
 */
import {scopedChatKey} from '../../shared/gateway-identity.ts';
import {parseTimestampMs} from '../db.ts';
import {
  batchUpdateAssignmentMetadata,
  getChatLifecycleMap,
  listChatLifecycleEventRows,
  type ChatAssignmentInfo,
  type ChatLifecycleEvent,
} from '../db/lifecycle-repo.ts';
import {normalizeLifecycleTarget} from './chat-lifecycle-shared.ts';

export type {
  ChatAssignmentInfo,
  ChatLifecycleEvent,
  ChatLifecycleEventType,
  ChatLifecycleStatus,
  DbLifecycleChatEntry,
} from '../db/lifecycle-repo.ts';

export {
  getAssignmentStatsForDevices,
  getChatLifecycleMap,
  listAssignmentsForDevices,
  listDbChatsByLifecycleStatus,
} from '../db/lifecycle-repo.ts';

export type {ChatLifecycleWsPayload} from './chat-lifecycle-shared.ts';
export {buildLifecycleWsPayload, normalizeLifecycleTarget} from './chat-lifecycle-shared.ts';

export {
  assertChatContentAccess,
  getChatContentAccessState,
  getChatLifecycleState,
  isLifecycleApplicableJid,
  type ChatContentAccessState,
  type ChatRedactionReason,
} from './chat-lifecycle-access.ts';

export {
  enforceInboxPolicyBeforeSend,
  getInboxPolicy,
  updateInboxPolicy,
  type ClosedReplyPolicy,
  type InboxPolicy,
  type UnassignedReplyPolicy,
} from './chat-lifecycle-policy.ts';

export {
  assignChat,
  claimChat,
  listAssignableAgents,
  releaseChat,
  type AssignableAgent,
} from './chat-lifecycle-assign.ts';

export {closeChat, reopenChat} from './chat-lifecycle-close.ts';

export {
  evaluateCachedCustomerMessageReopen,
  evaluateCachedCustomerMessageReopens,
  type ReopenChatRef,
  evaluateCustomerMessagesReopen,
  handleIncomingCustomerMessageLifecycle,
  type ReopenCandidateMessage,
} from './chat-lifecycle-incoming.ts';

export {bulkChatLifecycle, type BulkLifecycleItem} from './chat-lifecycle-bulk.ts';

export type UnifiedChatTab = 'all' | 'me' | 'open' | 'pending' | 'closed';

export interface UnifiedTabCounts {
  all: number;
  me: number;
  open: number;
  pending: number;
  closed: number;
}

export function syncAssignmentMetadataFromChats(
  chats: Array<{
    connection_id?: string;
    device_id: string;
    chat_jid: string;
    name?: string;
    last_message_time?: string;
  }>,
  existingMap?: Map<string, ChatAssignmentInfo>,
): boolean {
  if (chats.length === 0) return false;
  const map = existingMap ?? getChatLifecycleMap(chats);
  const toUpdate: Array<{
    device_id: string;
    chat_jid: string;
    title: string;
    activityMs: number;
    connectionId?: string;
  }> = [];

  for (const item of chats) {
    // Phase 5: scoped lookup when the chat carries its connection, so the
    // same (device, chat) on two connections refreshes each row
    // independently instead of the first match winning for both.
    const key =
      item.connection_id !== undefined
        ? scopedChatKey(item.connection_id, item.device_id, item.chat_jid)
        : scopedChatKey('', item.device_id, item.chat_jid);
    const existing = map.get(key);
    if (!existing) continue;
    const incomingTitle = (item.name ?? '').trim();
    const incomingMs = item.last_message_time ? parseTimestampMs(item.last_message_time) : 0;
    const needsTitle = !existing.cached_title && Boolean(incomingTitle);
    const needsTime = incomingMs > existing.last_activity_ms;
    if (needsTitle || needsTime) {
      toUpdate.push({
        device_id: item.device_id,
        chat_jid: item.chat_jid,
        title: incomingTitle,
        activityMs: incomingMs,
        connectionId: item.connection_id,
      });
    }
  }

  if (toUpdate.length === 0) return false;
  batchUpdateAssignmentMetadata(toUpdate);
  return true;
}

export function listChatLifecycleEvents(
  deviceIdRaw: string,
  chatJidRaw: string,
  limit = 100,
  // Stage 6 (F2): when a connection is known, merge that scope's events
  // with the pre-migration '' scope so legacy history stays visible.
  connectionId = '',
): ChatLifecycleEvent[] {
  const {deviceId, chatJid} = normalizeLifecycleTarget(deviceIdRaw, chatJidRaw);
  if (!connectionId) return listChatLifecycleEventRows(deviceId, chatJid, limit);
  const seen = new Set<number>();
  const merged = [
    ...listChatLifecycleEventRows(deviceId, chatJid, limit, connectionId),
    ...listChatLifecycleEventRows(deviceId, chatJid, limit, ''),
  ]
    .filter((ev) => (seen.has(ev.id) ? false : (seen.add(ev.id), true)))
    .sort((a, b) => b.id - a.id)
    .slice(0, limit);
  return merged;
}
