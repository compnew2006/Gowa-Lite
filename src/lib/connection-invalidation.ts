/**
 * Task 2.6 (U10) — one shared invalidation for every query whose data
 * depends on the gateway / device set.
 *
 * Adding, removing, toggling, or re-adding a gateway — or creating a
 * device — used to invalidate only ['gowa-connections'], ['devices']
 * and the inbox, so every other connection-scoped list kept a stale
 * snapshot (groups, schedules, misc statuses, contacts, ...). Call
 * this helper from every connection/device mutation instead of
 * invalidating a hand-picked subset.
 *
 * Deliberately NOT included: role/user/policy/catalog queries — their
 * data does not depend on any gateway.
 */
import type {QueryClient} from '@tanstack/react-query';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {
  chatLifecycleQueryKeys,
  messageQueryKeys,
} from '@/features/chat/message-query-keys';

const CONNECTION_SCOPED_QUERY_ROOTS: Array<readonly unknown[]> = [
  ['gowa-connections'],
  ['devices'],
  UNIFIED_CHATS_QUERY_PREFIX,
  messageQueryKeys.all,
  chatLifecycleQueryKeys.all,
  ['unified-groups'],
  ['unified-groups-unread'],
  ['misc-statuses'],
  ['newsletters'],
  ['newsletter-live-updates'],
  ['schedules'],
  ['unified-chat-schedules'],
  ['account-contacts'],
  ['account-privacy'],
  // Review fix (2.6): the device-settings panels read these roots keyed
  // by the (connection, device) pair — without them a connection change
  // left business hours, close ratings, daily reset and call auto-reject
  // showing the pre-change snapshot until a manual refresh.
  ['account-business-hours'],
  ['account-close-ratings'],
  ['account-daily-reset'],
  ['call-auto-reject'],
  ['group-info'],
  ['group-participants'],
  ['group-requests'],
  ['unified-media'],
  ['assignable-agents'],
  ['unified-accounts-assign'],
  ['unified-chat-notes'],
  ['unified-chat-notes-history'],
  ['contact-avatar'],
  ['analytics'],
];

export function invalidateConnectionScopedQueries(queryClient: QueryClient): void {
  for (const queryKey of CONNECTION_SCOPED_QUERY_ROOTS) {
    void queryClient.invalidateQueries({queryKey});
  }
}
