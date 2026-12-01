/**
 * Task 2.5 (U6) — catch-up after a WebSocket reconnect.
 *
 * A reconnect can silently miss messages: the server replays nothing,
 * so the client must refetch the live lists — the unified inbox, the
 * open message histories, the group unread count, the scheduled sends,
 * and the misc statuses — instead of waiting for the next event.
 * Invalidating (not refetching) keeps the current screen: active queries
 * refetch in place, no chat switch, no scroll jump. (Review fix: the
 * last three were added because they go stale during the same outage —
 * the group unread badge, schedules, and statuses are read by live
 * surfaces too; the group directory itself is not invalidated, it only
 * changes on a membership event.) (Review re-check 5: the newsletter
 * lists too — no WS feed ever pushes them, so a reconnect must refetch
 * them like the other live lists.)
 */
import type {QueryClient} from '@tanstack/react-query';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {messageQueryKeys} from '@/features/chat/message-query-keys';
import type {WsStatus} from '@/lib/ws';

/** Refetch the live lists after a reconnect. */
export function invalidateLiveQueriesAfterReconnect(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
  void queryClient.invalidateQueries({queryKey: messageQueryKeys.all});
  void queryClient.invalidateQueries({queryKey: ['unified-groups-unread']});
  void queryClient.invalidateQueries({queryKey: ['schedules']});
  void queryClient.invalidateQueries({queryKey: ['misc-statuses']});
  void queryClient.invalidateQueries({queryKey: ['newsletters']});
  void queryClient.invalidateQueries({queryKey: ['newsletter-live-updates']});
}

export interface WsReconnectTracker {
  /** True once the socket has been connected at least once. */
  hadConnected: boolean;
}

/**
 * Pure reconnect detector: a transition TO 'connected' counts as a
 * reconnect only when the socket was connected before — the first
 * connect is not one (the initial queries already fetched). The caller
 * keeps the returned state and feeds it back on the next transition.
 */
export function nextWsReconnectState(
  state: WsReconnectTracker,
  next: WsStatus,
): {state: WsReconnectTracker; reconnected: boolean} {
  if (next === 'connected') {
    return {state: {hadConnected: true}, reconnected: state.hadConnected};
  }
  return {state, reconnected: false};
}
