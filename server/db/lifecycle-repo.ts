/**

 * Re-export facade (phase 5, task 5.4 / A4).

 *

 * `lifecycle-repo.ts` was split by responsibility into the modules below;

 * this file only re-exports them so every existing import path

 * (including `server/db.ts` and the tests) keeps working with

 * the same public surface. No behaviour change.

 */

export {
  type ChatLifecycleStatus,
  type ChatLifecycleEventType,
  type ChatAssignmentInfo,
  type ChatLifecycleEvent,
  type DbLifecycleChatEntry,
  defaultChatAssignment,
  readChatAssignmentRow,
  readChatAssignmentRowWithFallback,
  readChatAssignmentRowsWithFallback,
  type ClosedChatReopenCandidate,
  listClosedChatsWithNewerCachedCustomerMessage,
  resolveKnownChatActivityMs,
  upsertChatAssignmentRow,
  updateChatAssignmentActivityAndTitle,
  getChatLifecycleMap,
  listAssignmentsForDevices,
  getAssignmentStatsForDevices,
  batchUpdateAssignmentMetadata,
} from './lifecycle-assignments.ts';

export {
  insertChatLifecycleEventRow,
  listDbChatsByLifecycleStatus,
  recordChatActionEvent,
  listChatLifecycleEventRows,
  getOpenChatCountsByUser,
} from './lifecycle-events.ts';
