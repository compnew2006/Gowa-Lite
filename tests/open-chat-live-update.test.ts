import assert from 'node:assert/strict';
import {QueryClient} from '@tanstack/react-query';
import {describe, it} from 'node:test';
import {
  invalidateMessageHistory,
  messageHistoryOptions,
} from '../src/features/chat/message-history-query.ts';
import {messageQueryKeys} from '../src/features/chat/message-query-keys.ts';
import {invalidateChatQueries} from '../src/lib/query-client.ts';
import {syncLiveQueryCache} from '../src/lib/live-query-sync.ts';

/**
 * Task 0.2 (U1, P0) — the open chat updates live.
 *
 * The open chat's history key is stamped with the chat's real
 * connection id (chat.connection_id), and a WS event is the sole
 * source of the connection id in the live patch/invalidate path —
 * there is no '' (TRANSITIONAL) fallback there anymore. An event
 * stamped with a connection patches that connection's open history
 * in place (no full invalidate); an event with no stamp cannot be
 * scoped, so it invalidates the message root instead of patching a
 * guessed '' key; a successful local send invalidates the history.
 */
const jid = '201000000001@s.whatsapp.net';
const chatInfo = {
  jid,
  name: 'Test',
  last_message_time: '2026-11-27T01:00:00Z',
  ephemeral_expiration: 0,
  created_at: '2026-11-26T00:00:00Z',
  updated_at: '2026-11-27T01:00:00Z',
  archived: false,
};

function message(id: string, content: string) {
  return {
    id,
    chat_jid: jid,
    sender_jid: jid,
    content,
    timestamp: '2026-11-27T01:00:00Z',
    is_from_me: false,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
  };
}

function historyData(...ids: string[]) {
  return {
    pageParams: [0],
    pages: [
      {
        pagination: {limit: 40, offset: 0, total: ids.length},
        chat_info: chatInfo,
        data: ids.map((id) => message(id, id)),
      },
    ],
  };
}

function incomingEvent(connectionId: string | undefined, id: string) {
  return {
    code: 'MESSAGE_RECEIVED',
    message: '',
    device_id: 'one',
    ...(connectionId ? {connection_id: connectionId} : {}),
    result: {
      id,
      chat_jid: jid,
      sender_jid: jid,
      content: 'world',
      timestamp: '2026-11-27T02:00:00Z',
      is_from_me: false,
      media_type: '',
      filename: '',
      url: '',
      file_length: 0,
    },
  };
}

describe('open-chat-live-update', () => {
  it('incoming-message-patches-open-chat: stamped event patches the real-keyed history without a full invalidate', () => {
    const client = new QueryClient();
    const keyA = messageQueryKeys.history('conn-A', 'one', jid);
    const keyB = messageQueryKeys.history('conn-B', 'one', jid);
    client.setQueryData(keyA, historyData('m-1'));
    client.setQueryData(keyB, historyData('m-1'));

    syncLiveQueryCache(client, incomingEvent('conn-A', 'm-2'));

    const updatedA = client.getQueryData<ReturnType<typeof historyData>>(keyA);
    assert.deepEqual(
      updatedA?.pages[0].data.map((m) => m.id),
      ['m-1', 'm-2'],
    );
    assert.equal(client.getQueryState(keyA)?.isInvalidated, false);
    const updatedB = client.getQueryData<ReturnType<typeof historyData>>(keyB);
    assert.deepEqual(
      updatedB?.pages[0].data.map((m) => m.id),
      ['m-1'],
    );
    assert.equal(client.getQueryState(keyB)?.isInvalidated, false);
  });

  it('unstamped-event-does-not-patch-transitional-key: no connection stamp means invalidate, never a guessed empty key', () => {
    const client = new QueryClient();
    const legacyKey = messageQueryKeys.history('', 'one', jid);
    const realKey = messageQueryKeys.history('conn-A', 'one', jid);
    client.setQueryData(legacyKey, historyData('m-1'));
    client.setQueryData(realKey, historyData('m-1'));

    syncLiveQueryCache(client, incomingEvent(undefined, 'm-2'));

    // Neither history is silently patched with a message the event
    // cannot attribute to its connection…
    for (const key of [legacyKey, realKey]) {
      const data = client.getQueryData<ReturnType<typeof historyData>>(key);
      assert.deepEqual(
        data?.pages[0].data.map((m) => m.id),
        ['m-1'],
      );
      // …instead both refetch, so the message still shows up.
      assert.equal(client.getQueryState(key)?.isInvalidated, true);
    }
  });

  it('send-success-invalidates-history: a successful send invalidates only that chat history', () => {
    const client = new QueryClient();
    const keyA = messageHistoryOptions('conn-A', 'one', jid).queryKey;
    const keyB = messageHistoryOptions('conn-B', 'one', jid).queryKey;
    client.setQueryData(keyA, historyData('m-1'));
    client.setQueryData(keyB, historyData('m-1'));

    invalidateMessageHistory(client, 'conn-A', 'one', jid);

    assert.equal(client.getQueryState(keyA)?.isInvalidated, true);
    assert.equal(client.getQueryState(keyB)?.isInvalidated, false);
  });

  it('invalidate-without-connection-scopes-by-device-not-connection: no stamp, no guessing', () => {
    const client = new QueryClient();
    const keyA = messageQueryKeys.history('conn-A', 'one', jid);
    const keyB = messageQueryKeys.history('conn-B', 'one', jid);
    const otherDevice = messageQueryKeys.history('conn-A', 'two', jid);
    client.setQueryData(keyA, historyData('m-1'));
    client.setQueryData(keyB, historyData('m-1'));
    client.setQueryData(otherDevice, historyData('m-1'));

    invalidateChatQueries(client, messageQueryKeys.all[0], {deviceId: 'one'});

    // Both connections of device 'one' refetch; the other device is untouched.
    assert.equal(client.getQueryState(keyA)?.isInvalidated, true);
    assert.equal(client.getQueryState(keyB)?.isInvalidated, true);
    assert.equal(client.getQueryState(otherDevice)?.isInvalidated, false);
  });
});
