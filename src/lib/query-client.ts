import {QueryClient} from '@tanstack/react-query';
import {toWhatsAppJid} from '@/lib/phone';

export interface ChatQueryTarget {
  connectionId?: string;
  deviceId?: string;
  chatJid?: string;
}

// Phase 1 (multi-gateway): the built key is
// [rootKey, connectionId, deviceId, chatJid] — connection first, so an
// invalidation for (connection A, device d1) can never match connection
// B's queries.
//
// Task 0.2 (U1): the WS event is the sole source of the connection id
// in the live path — there is no '' (transitional) fallback here. A
// target WITH a connection id invalidates by exact key prefix. A
// target WITHOUT one cannot be scoped to a connection, so it matches
// by (device, chat) across every connection instead of guessing one:
// guessing '' would miss the real connection's cache (the U1 bug) and
// invalidate the wrong one. A modify-by-id patch (reaction/revoke) is
// still safe across connections — it only touches a history that
// already holds that message id — but a create (incoming message)
// never patches without a stamp: it invalidates, so the message is
// refetched into the right connection's history.
function matchesChatKey(
  queryKey: readonly unknown[],
  deviceId: string,
  chatJid?: string,
): boolean {
  if (queryKey[2] !== deviceId) return false;
  if (!chatJid) return true;
  const rawJid = queryKey[3];
  return typeof rawJid === 'string' && (toWhatsAppJid(rawJid) || rawJid) === chatJid;
}

export function invalidateChatQueries(
  client: QueryClient, rootKey: string, target: ChatQueryTarget,
): void {
  if (target.deviceId && target.connectionId) {
    const queryKey: unknown[] = [rootKey, target.connectionId, target.deviceId];
    if (target.chatJid) queryKey.push(target.chatJid);
    void client.invalidateQueries({queryKey});
    return;
  }
  if (target.deviceId) {
    void client.invalidateQueries({
      queryKey: [rootKey],
      predicate: (query) => matchesChatKey(query.queryKey, target.deviceId as string, target.chatJid),
    });
    return;
  }
  void client.invalidateQueries({queryKey: [rootKey]});
}

const NON_RETRYABLE_CODES = new Set([
  'GOWA_UNREACHABLE',
  'GOWA_NOT_CONFIGURED',
  'GOWA_UNAUTHORIZED',
  'NOT_GOWA_SERVER',
  'INVALID_RESPONSE',
  'PROXY_COOKIE_CHECK',
  'FORBIDDEN',
  'DEVICE_FORBIDDEN',
]);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (failureCount, error) => {
        if (failureCount >= 1) return false;
        if (typeof error === 'object' && error !== null) {
          const maybe = error as {status?: unknown; code?: unknown};
          if (typeof maybe.status === 'number' && maybe.status >= 400 && maybe.status < 500) {
            return false;
          }
          if (typeof maybe.code === 'string' && NON_RETRYABLE_CODES.has(maybe.code)) {
            return false;
          }
        }
        return true;
      },
      refetchOnWindowFocus: false,
    },
  },
});
