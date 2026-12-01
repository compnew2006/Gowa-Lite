import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {QueryClient} from '@tanstack/react-query';
import {
  invalidateLiveQueriesAfterReconnect,
  nextWsReconnectState,
} from '../src/lib/ws-catchup.ts';
import {UNIFIED_CHATS_QUERY_PREFIX} from '../src/features/chat/inbox-query-keys.ts';
import {messageQueryKeys} from '../src/features/chat/message-query-keys.ts';

/**
 * Task 2.5 (U6) — a dropped WebSocket silently misses messages: the
 * server replays nothing, so on RECONNECT the client must refetch the
 * two live lists (unified inbox + open message histories) without
 * switching chats. A first connect is not a reconnect — the initial
 * queries already fetched. Invalidating (not refetching) keeps the
 * current screen: active queries refetch in place.
 *
 * Written RED before the fix.
 */
describe('ws-reconnect-catchup (U6)', () => {
  it('does not treat the first connect as a reconnect', () => {
    const {state, reconnected} = nextWsReconnectState({hadConnected: false}, 'connected');
    assert.equal(reconnected, false);
    assert.equal(state.hadConnected, true);
  });

  it('treats a connect after a previous connect as a reconnect', () => {
    const {reconnected} = nextWsReconnectState({hadConnected: true}, 'connected');
    assert.equal(reconnected, true);
  });

  it('does not treat connecting/disconnected as a reconnect', () => {
    assert.equal(nextWsReconnectState({hadConnected: true}, 'connecting').reconnected, false);
    assert.equal(nextWsReconnectState({hadConnected: true}, 'disconnected').reconnected, false);
    assert.equal(nextWsReconnectState({hadConnected: false}, 'disconnected').reconnected, false);
  });

  it('keeps hadConnected across a drop, so the next connect reconnects', () => {
    const dropped = nextWsReconnectState({hadConnected: true}, 'disconnected').state;
    assert.equal(dropped.hadConnected, true);
    assert.equal(nextWsReconnectState(dropped, 'connected').reconnected, true);
  });

  it('invalidates the inbox, the message-history root, the group unread count, schedules, statuses and newsletters — nothing else', () => {
    const client = new QueryClient();
    const inboxKey = [...UNIFIED_CHATS_QUERY_PREFIX, [{connectionId: '', deviceId: 'd1'}]];
    const historyKey = messageQueryKeys.history('', 'd1', '201000000001@s.whatsapp.net');
    // Review fix (2.5 catch-up): these three also go stale while the
    // socket is down — the group unread badge, the scheduled sends, and
    // the misc statuses — so a reconnect refetches them too.
    const unreadKey = ['unified-groups-unread'];
    const schedulesKey = ['schedules', '', 'd1'];
    const statusesKey = ['misc-statuses'];
    // Review re-check 5: the newsletter lists are live lists too — no
    // WS feed ever pushes them (misc.tsx), so a reconnect must refetch
    // them like the other live lists.
    const newslettersKey = ['newsletters', 'conn-a'];
    const newsletterLiveKey = ['newsletter-live-updates', 'conn-a'];
    const unrelatedKey = ['unified-groups'];
    for (const key of [inboxKey, historyKey, unreadKey, schedulesKey, statusesKey, newslettersKey, newsletterLiveKey, unrelatedKey]) {
      client.setQueryData(key, {stored: true});
    }

    invalidateLiveQueriesAfterReconnect(client);

    assert.equal(client.getQueryState(inboxKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(historyKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(unreadKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(schedulesKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(statusesKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(newslettersKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(newsletterLiveKey)?.isInvalidated, true);
    assert.equal(client.getQueryState(unrelatedKey)?.isInvalidated, false);
  });
});
