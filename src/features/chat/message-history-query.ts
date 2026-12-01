import {infiniteQueryOptions, type QueryClient} from '@tanstack/react-query';
import {getUnifiedChatMessages} from '@/api/requests/chats';
import type {ChatInfo, ChatRedactionReason, MessageInfo, Pagination} from '@/api/types';
import {messageQueryKeys} from '@/features/chat/message-query-keys';

export const PAGE_SIZE = 40;

export type MessagesPage = {
  data: MessageInfo[];
  pagination: Pagination;
  chat_info: ChatInfo;
  content_redacted?: boolean;
  redaction_reason?: ChatRedactionReason;
  reaction_webhook_configured?: boolean;
};

function computeNextMessagePageParam(
  lastPage: MessagesPage,
  allPages: MessagesPage[],
): number | undefined {
  if (typeof lastPage.pagination.next_offset === 'number') {
    const rawCount = lastPage.pagination.raw_count ?? lastPage.data.length;
    const liveTotal = lastPage.pagination.live_total;
    if (rawCount === 0 || lastPage.data.length === 0) return undefined;
    if (typeof liveTotal === 'number' && lastPage.pagination.next_offset >= liveTotal) {
      return undefined;
    }
    return lastPage.pagination.next_offset;
  }
  const loadedCount = allPages.reduce((sum, page) => sum + page.data.length, 0);
  const totalCount = lastPage.pagination.total ?? 0;
  if (lastPage.data.length === 0 || loadedCount >= totalCount) return undefined;
  return loadedCount;
}

export function messageHistoryOptions(connectionId: string, deviceId: string, jid: string, search = '', mediaOnly = false) {
  return infiniteQueryOptions({
    queryKey: messageQueryKeys.history(connectionId, deviceId, jid, search, mediaOnly),
    initialPageParam: 0,
    queryFn: ({pageParam, signal}) =>
      getUnifiedChatMessages(deviceId, jid, {
        limit: PAGE_SIZE,
        offset: pageParam,
        search: search || undefined,
        media_only: mediaOnly || undefined,
      }, signal),
    getNextPageParam: computeNextMessagePageParam,
  });
}

// Task 0.2 (U1): a successful local send invalidates this chat's
// history (all search/media variants — the key is a prefix), so the
// sent message shows up instead of only clearing the draft.
export function invalidateMessageHistory(
  client: QueryClient,
  connectionId: string,
  deviceId: string,
  jid: string,
): void {
  void client.invalidateQueries({
    queryKey: messageQueryKeys.history(connectionId, deviceId, jid),
  });
}
