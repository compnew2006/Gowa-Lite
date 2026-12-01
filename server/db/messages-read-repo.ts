/**

 * Re-export facade (phase 5, task 5.4 / A4).

 *

 * `messages-read-repo.ts` was split by responsibility into the modules below;

 * this file only re-exports them so every existing import path

 * (including `server/db.ts` and the tests) keeps working with

 * the same public surface. No behaviour change.

 */

export {
  type PendingCatchupChat,
  syncChatWatermarks,
  listPendingCatchupChats,
  clearChatCatchup,
  setChatMessagePresence,
} from './messages-watermarks.ts';

export {
  type CachedCustomerMessageRow,
  listCachedCustomerMessagesSince,
  type CachedCustomerMessagesSinceTarget,
  type CachedCustomerMessagesSinceRow,
  listCachedCustomerMessagesSinceMany,
  getChatsMessagePresenceMap,
} from './messages-cached.ts';

export { type LastMessagePreview, getLastMessagePreviews } from './messages-previews.ts';

export {
  getUnreadCountsForUser,
  getGroupUnreadSummaryForUser,
  markChatReadForUser,
  markChatUnreadForUser,
} from './messages-unread.ts';
