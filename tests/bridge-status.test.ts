import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {
  applyBridgeStatusEvent,
  extractBridgeStatus,
  isBridgeStatusFresh,
  useBridgeStatusStore,
  type BridgeConnectionStatus,
} from '../src/lib/bridge-status.ts';
import {useWsStore} from '../src/lib/ws.ts';
import {GowaConnectionsManager} from '../src/features/settings/gowa-connections-manager.tsx';
import type {GowaConnection} from '../src/api/contracts/accounts.ts';
import type {WsEvent} from '../src/lib/events.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Task 2.4 (U5) — the Settings gateway cards show only the REST snapshot
 * taken at page load, so a gateway that drops (or recovers) afterwards
 * keeps its stale badge until a manual refresh. The server already
 * re-broadcasts the full BRIDGE_STATUS frame on every per-connection
 * transition; the client must apply it to a bridge-status store, prefer
 * it over the REST snapshot in the manager, and fall back to a 30s
 * refetch when no live frame has arrived. The WS indicator in the shell
 * reads the socket state (nav.wsConnected / wsConnecting /
 * wsDisconnected — text, never colour alone).
 *
 * Written RED before the fix. DOM parts use React 19 + jsdom (no JSX);
 * compare strings only, never DOM nodes.
 */
function bridgeEvent(
  connections: BridgeConnectionStatus[],
  message: 'connected' | 'idle' = 'connected',
): WsEvent {
  return {
    code: 'BRIDGE_STATUS',
    message,
    result: {upstream_connections: connections},
  };
}

const liveConnections: BridgeConnectionStatus[] = [
  {connection_id: 'conn-a', connection_name: 'Gateway A', status: 'connected', upstream_devices: ['d1']},
  {connection_id: 'conn-b', connection_name: 'Gateway B', status: 'unreachable', upstream_devices: []},
];

describe('bridge-status (U5)', () => {
  beforeEach(() => {
    useBridgeStatusStore.setState({connections: [], receivedAt: null});
  });

  it('extracts the per-connection statuses from a BRIDGE_STATUS frame', () => {
    const extracted = extractBridgeStatus(bridgeEvent(liveConnections));
    assert.ok(extracted);
    assert.equal(extracted.message, 'connected');
    assert.deepEqual(extracted.connections, liveConnections);
  });

  it('ignores non-BRIDGE_STATUS frames and malformed results', () => {
    assert.equal(extractBridgeStatus({code: 'MESSAGE_RECEIVED', message: '', result: null}), null);
    assert.equal(
      extractBridgeStatus({code: 'BRIDGE_STATUS', message: 'connected', result: null}),
      null,
    );
    assert.equal(
      extractBridgeStatus({
        code: 'BRIDGE_STATUS',
        message: 'connected',
        result: {upstream_connections: 'nope'},
      }),
      null,
    );
  });

  it('applies a BRIDGE_STATUS frame to the store and stamps the arrival time', () => {
    const before = Date.now();
    applyBridgeStatusEvent(bridgeEvent(liveConnections, 'idle'));
    const state = useBridgeStatusStore.getState();
    assert.deepEqual(state.connections, liveConnections);
    assert.ok(state.receivedAt !== null && state.receivedAt >= before);
  });

  it('leaves the store untouched for other event codes', () => {
    applyBridgeStatusEvent(bridgeEvent(liveConnections));
    applyBridgeStatusEvent({code: 'MESSAGE_RECEIVED', message: '', result: null});
    assert.deepEqual(useBridgeStatusStore.getState().connections, liveConnections);
  });

  it('isBridgeStatusFresh: fresh within ~60s, stale after it, never without a frame', () => {
    const now = Date.now();
    assert.equal(isBridgeStatusFresh(now, now), true);
    assert.equal(isBridgeStatusFresh(now - 59_000, now), true);
    assert.equal(isBridgeStatusFresh(now - 61_000, now), false);
    assert.equal(isBridgeStatusFresh(null, now), false);
  });
});

describe('gowa-connections-manager live status (U5)', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  const restConnection: GowaConnection = {
    id: 'conn-a',
    name: 'Gateway A',
    url: 'http://gateway-a:8080',
    enabled: true,
    status: 'unreachable',
    last_error: '',
    username: '',
    has_password: false,
    has_webhook_secret: false,
    last_checked_at: 0,
    created_at: '',
    updated_at: '',
  };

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
    useBridgeStatusStore.setState({connections: [], receivedAt: null});
    useWsStore.setState({status: 'disconnected'});
  });

  async function renderManager(client: QueryClient) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        el(
          MemoryRouter,
          {},
          el(QueryClientProvider, {client}, el(GowaConnectionsManager, {canWrite: false})),
        ),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const card = document.querySelector('[data-testid="gateway-card-conn-a"]');
    assert.ok(card, 'gateway card renders');
    return card;
  }

  it('prefers the live bridge status over the stale REST snapshot', async () => {
    // The REST snapshot says unreachable; the live frame says connected.
    useWsStore.setState({status: 'connected'});
    useBridgeStatusStore.setState({connections: liveConnections, receivedAt: Date.now()});
    const client = new QueryClient({
      defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
    });
    client.setQueryData(['gowa-connections'], [restConnection]);
    client.setQueryData(['devices', ''], []);

    const card = await renderManager(client);
    assert.ok(
      card.textContent?.includes('متصل'),
      `live status must win over the REST snapshot: ${card.textContent ?? ''}`,
    );
    assert.ok(
      !card.textContent?.includes('تعذّر الوصول'),
      `stale snapshot must not show: ${card.textContent ?? ''}`,
    );
  });

  it('ignores a stale live frame (older than ~60s) and falls back to the REST snapshot', async () => {
    // Review fix (2.4 expiry): the socket is up, but the last frame is
    // 2 minutes old — the gateway may have dropped since, and the REST
    // snapshot (30s polling) is newer. The card must show REST.
    // Review re-check 4 — the REST snapshot is deliberately
    // 'unreachable' (the shared fixture's status): with a 'connected'
    // snapshot both paths showed «متصل» and the test could not tell
    // them apart, so a mutant that trusted every live frame passed.
    useWsStore.setState({status: 'connected'});
    useBridgeStatusStore.setState({
      connections: liveConnections,
      receivedAt: Date.now() - 120_000,
    });
    const client = new QueryClient({
      defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
    });
    client.setQueryData(['gowa-connections'], [restConnection]);
    client.setQueryData(['devices', ''], []);

    const card = await renderManager(client);
    assert.ok(
      card.textContent?.includes('تعذّر الوصول'),
      `stale live frame must fall back to the unreachable REST snapshot: ${card.textContent ?? ''}`,
    );
    assert.ok(
      !card.textContent?.includes('متصل'),
      `stale live status must not show: ${card.textContent ?? ''}`,
    );
  });

  it('ignores a fresh live frame while the socket is down and falls back to REST', async () => {
    // Review fix (2.4 expiry): the frame is fresh, but the socket has
    // dropped since — the gateway state it reports is no longer live.
    // Review re-check 4 — REST is 'unreachable' here for the same
    // reason as the stale-frame test: the two paths must render
    // differently, or a mutant that ignores the socket state passes.
    useWsStore.setState({status: 'disconnected'});
    useBridgeStatusStore.setState({connections: liveConnections, receivedAt: Date.now()});
    const client = new QueryClient({
      defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
    });
    client.setQueryData(['gowa-connections'], [restConnection]);
    client.setQueryData(['devices', ''], []);

    const card = await renderManager(client);
    assert.ok(
      card.textContent?.includes('تعذّر الوصول'),
      `live frame must not win while the socket is down: ${card.textContent ?? ''}`,
    );
    assert.ok(
      !card.textContent?.includes('متصل'),
      `untrusted live status must not show: ${card.textContent ?? ''}`,
    );
  });
});

describe('ws status indicator compact label (390px header, wasla #101 note)', () => {
  it('compact shows a short label that cannot ellipsis-truncate, full text in title/aria', async () => {
    const {WsStatusIndicator} = await import('../src/components/ws-status-indicator.tsx');
    useAuthStore.setState({language: 'en', user: null, status: 'unauthenticated'});
    useWsStore.setState({status: 'connected'});
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(el(WsStatusIndicator, {compact: true}));
    });
    assert.equal(container.textContent?.trim(), 'Live', 'short label fits the 390px header');
    const indicator = container.querySelector('[aria-label]');
    assert.equal(indicator?.getAttribute('aria-label'), 'Live Stream Connected');
    assert.equal(indicator?.getAttribute('title'), 'Live Stream Connected');
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useWsStore.setState({status: 'disconnected'});
  });
});
