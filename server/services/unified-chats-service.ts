/**
 * Unified chats service — public facade (phase 3.3 split).
 *
 * The implementation now lives in domain modules behind the same exported
 * signatures; this file only re-exports them. `chat-sync.ts` stays the
 * single sync interface with the gateway.
 * - query: `unified-chats-query.ts` (query parsing + supervisor rules)
 * - fetch: `unified-chats-fetch.ts` (remote fetch + device-state mapping)
 * - tabs: `unified-chats-tabs.ts` (tab counts + pagination)
 * - enrich: `unified-chats-enrich.ts` (unread catchup, presence,
 *   unread/lifecycle enrichment, assignment refresh)
 */
export {parseUnifiedChatsQuery, type ParsedUnifiedChatsQuery} from './unified-chats-query.ts';

export {
  fetchRemoteChatsForDevices,
  sortChatsDesc,
  type FetchTargetDevice,
  type RemoteUnifiedChat,
  type ScopedDevice,
} from './unified-chats-fetch.ts';

export {computeUnifiedTabCounts, paginateUnifiedChats} from './unified-chats-tabs.ts';

export {
  enrichUnifiedChatsWithUnreadAndLifecycle,
  refreshAssignmentsAfterRemoteFetch,
  resolveMissingChatMessagePresence,
  runInitialUnreadCatchup,
} from './unified-chats-enrich.ts';
