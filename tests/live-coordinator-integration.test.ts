import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {QueryClient} from '@tanstack/react-query';
import type {NavigateFunction} from 'react-router-dom';
import {useLiveCoordinator} from '../src/lib/live-coordinator.ts';
import {emitWsFrame, type WsEvent} from '../src/lib/events.ts';
import {useBridgeStatusStore} from '../src/lib/bridge-status.ts';
import {useWsStore} from '../src/lib/ws.ts';
import {UNIFIED_CHATS_QUERY_PREFIX} from '../src/features/chat/inbox-query-keys.ts';
import {messageQueryKeys} from '../src/features/chat/message-query-keys.ts';
import type {User} from '../src/api/types.ts';
import type {useI18n} from '../src/lib/i18n.ts';

/**
 * Review fix (2.4/2.5 wiring) — the 2.4/2.5 tests covered pure functions
 * and store reads, but nothing proved the ~20 lines of coordinator
 * wiring: that a BRIDGE_STATUS frame arriving over WS actually reaches
 * the bridge store, or that a real WS reconnect invalidates the inbox
 * and message histories through useLiveCoordinator. A regression there
 * would pass silently.
 *
 * Written RED before the fix: the negative control (no coordinator
 * mounted) fails both assertions, proving the tests are sensitive to
 * the wiring, not to the pure functions underneath.
 *
 * DOM parts use React 19 + jsdom (no JSX). `emitWsFrame` delivers
 * synchronously to batch handlers; `useWsStore.setState` drives the
 * reconnect effect through the coordinator's zustand subscription.
 */
let root: Root | null = null;
let container: HTMLDivElement | null = null;

const user = {id: 'u1', username: 'operator'} as unknown as User;
const navigate = (() => {}) as unknown as NavigateFunction;
const t = ((key: string) => key) as unknown as ReturnType<typeof useI18n>['t'];

function Probe({client}: {client: QueryClient}) {
  useLiveCoordinator({user, chatsResponse: undefined, queryClient: client, navigate, t});
  return null;
}

function bridgeFrame(): WsEvent {
  return {
    code: 'BRIDGE_STATUS',
    message: 'connected',
    result: {
      upstream_connections: [
        {
          connection_id: 'conn-b',
          connection_name: 'Gateway B',
          status: 'connected',
          upstream_devices: ['d1'],
        },
      ],
    },
  };
}

async function mountProbe(client: QueryClient) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el(Probe, {client}));
  });
}

describe('live-coordinator-integration (review fix 6)', () => {
  beforeEach(() => {
    useBridgeStatusStore.setState({connections: [], receivedAt: null});
    useWsStore.setState({status: 'disconnected'});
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
    useBridgeStatusStore.setState({connections: [], receivedAt: null});
    useWsStore.setState({status: 'disconnected'});
  });

  function makeClient(): QueryClient {
    return new QueryClient({
      defaultOptions: {queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: Infinity}},
    });
  }

  it('a BRIDGE_STATUS frame arriving over WS reaches the bridge store', async () => {
    const client = makeClient();
    await mountProbe(client);
    await act(async () => {
      emitWsFrame(bridgeFrame());
    });
    const state = useBridgeStatusStore.getState();
    assert.equal(state.connections.length, 1);
    assert.equal(state.connections[0]?.connection_id, 'conn-b');
    assert.equal(state.connections[0]?.status, 'connected');
    assert.ok(state.receivedAt !== null && state.receivedAt > 0, 'frame arrival is stamped');
  });

  it('a real WS reconnect invalidates the inbox and the message histories', async () => {
    const client = makeClient();
    const inboxKey = [...UNIFIED_CHATS_QUERY_PREFIX, [{connectionId: 'conn-b', deviceId: 'd1'}]];
    const historyKey = messageQueryKeys.chat('conn-b', 'd1', '201000000001@s.whatsapp.net');
    client.setQueryData(inboxKey, {stored: true});
    client.setQueryData(historyKey, {stored: true});
    await mountProbe(client);

    // First connect is not a reconnect: nothing is invalidated.
    await act(async () => {
      useWsStore.setState({status: 'connected'});
    });
    assert.equal(client.getQueryState(inboxKey)?.isInvalidated, false);
    assert.equal(client.getQueryState(historyKey)?.isInvalidated, false);

    // Drop, then connect again: that IS a reconnect.
    await act(async () => {
      useWsStore.setState({status: 'disconnected'});
    });
    await act(async () => {
      useWsStore.setState({status: 'connected'});
    });
    assert.equal(
      client.getQueryState(inboxKey)?.isInvalidated,
      true,
      'inbox must be invalidated after a reconnect',
    );
    assert.equal(
      client.getQueryState(historyKey)?.isInvalidated,
      true,
      'message history must be invalidated after a reconnect',
    );
  });

  it('negative control: with no coordinator mounted, a frame reaches nothing', async () => {
    await act(async () => {
      emitWsFrame(bridgeFrame());
    });
    assert.equal(useBridgeStatusStore.getState().connections.length, 0);
  });
});
