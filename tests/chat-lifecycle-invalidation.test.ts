import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el, useEffect} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {useChatLifecycleActions} from '../src/features/chat/use-chat-lifecycle-actions.ts';
import {chatLifecycleQueryKeys, messageQueryKeys} from '../src/features/chat/message-query-keys.ts';
import type {UnifiedChat} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Review fix (2.7 residue, dead invalidations) — `invalidateLifecycleScope`
 * invalidated the TRANSITIONAL ('') keys while `message-view.tsx` reads
 * the chat's REAL connection key, so the invalidation missed every live
 * reader and only the live WS sync (which invalidates `.all`) masked it.
 * The scope must invalidate the real-connection keys and leave the dead
 * transitional keys alone.
 *
 * Written RED before the fix. DOM parts use React 19 + jsdom (no JSX).
 */
let root: Root | null = null;
let container: HTMLDivElement | null = null;

const chat = {
  device_id: 'd1',
  jid: '201000000001@s.whatsapp.net',
  connection_id: 'conn-b',
} as UnifiedChat;

function Probe({
  client,
  onScope,
}: {
  client: QueryClient;
  onScope: (fn: () => void) => void;
}) {
  const {invalidateLifecycleScope} = useChatLifecycleActions({
    chat,
    displayName: 'Chat B',
    resetScroll: () => {},
    scheduleScrollToBottom: () => {},
  });
  useEffect(() => {
    onScope(invalidateLifecycleScope);
  }, [invalidateLifecycleScope, onScope]);
  return null;
}

describe('chat-lifecycle-invalidation (review fix 7)', () => {
  beforeEach(() => {
    useAuthStore.setState({language: 'ar', user: null, status: 'unauthenticated'});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    document.body.innerHTML = '';
  });

  it('invalidateLifecycleScope invalidates the real-connection keys, not the transitional ones', async () => {
    const client = new QueryClient({
      defaultOptions: {queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: Infinity}},
    });
    const realKeys: Array<readonly unknown[]> = [
      chatLifecycleQueryKeys.chat('conn-b', 'd1', '201000000001@s.whatsapp.net'),
      messageQueryKeys.chat('conn-b', 'd1', '201000000001@s.whatsapp.net'),
      ['unified-chat-notes', 'conn-b', 'd1', '201000000001@s.whatsapp.net'],
      ['unified-chat-schedules', 'conn-b', 'd1', '201000000001@s.whatsapp.net'],
      ['assignable-agents', 'conn-b', 'd1'],
    ];
    const deadKeys: Array<readonly unknown[]> = [
      chatLifecycleQueryKeys.chat('', 'd1', '201000000001@s.whatsapp.net'),
      messageQueryKeys.chat('', 'd1', '201000000001@s.whatsapp.net'),
      ['unified-chat-notes', '', 'd1', '201000000001@s.whatsapp.net'],
      ['unified-chat-schedules', '', 'd1', '201000000001@s.whatsapp.net'],
      ['assignable-agents', '', 'd1'],
    ];
    for (const key of [...realKeys, ...deadKeys]) {
      client.setQueryData(key, {stored: true});
    }
    // The inbox prefix is invalidated as a whole, not per connection.
    client.setQueryData(['unified-chats', [{connectionId: 'conn-b', deviceId: 'd1'}]], {stored: true});

    let scope: (() => void) | null = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        el(
          MemoryRouter,
          {},
          el(QueryClientProvider, {client}, el(Probe, {client, onScope: (fn) => { scope = fn; }})),
        ),
      );
    });
    assert.ok(scope, 'probe must capture invalidateLifecycleScope');
    await act(async () => {
      scope!();
    });

    for (const key of realKeys) {
      assert.equal(
        client.getQueryState(key)?.isInvalidated,
        true,
        `expected invalidated: ${JSON.stringify(key)}`,
      );
    }
    for (const key of deadKeys) {
      assert.equal(
        client.getQueryState(key)?.isInvalidated,
        false,
        `dead transitional key must be left alone: ${JSON.stringify(key)}`,
      );
    }
    assert.equal(
      client.getQueryState(['unified-chats', [{connectionId: 'conn-b', deviceId: 'd1'}]])?.isInvalidated,
      true,
      'inbox prefix must still be invalidated',
    );
  });
});
