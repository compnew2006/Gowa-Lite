import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {ChatList} from '../src/features/chat/chat-list.tsx';
import type {UnifiedChat} from '../src/api/types.ts';

/**
 * Phase 5 — ChatList renders per-connection error bars and the
 * no-enabled-connections empty state (React 19 + jsdom, no JSX: tsx does
 * not parse JSX in .ts test files, and the `npm test` glob only matches
 * `*.test.ts`).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and
 * React-rendered nodes carry __reactFiber$ trees whose inspection never
 * finishes (the test file hangs and can OOM). Compare with
 * assert.ok(a === b) instead.
 */

// jsdom never lays out: clientHeight/clientWidth are 0 and no real
// ResizeObserver exists, so @tanstack/react-virtual sees a 0px viewport
// and renders zero rows. Report a fixed 360x600 viewport and 72px rows
// (the list's estimateSize) so the first rows actually render.
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', {
  configurable: true,
  get() {
    return 600;
  },
});
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get() {
    return 360;
  },
});
class ResizeObserverStub {
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element): void {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{blockSize: 72, inlineSize: 360}],
          contentRect: {
            width: 360,
            height: 600,
            top: 0,
            left: 0,
            bottom: 600,
            right: 360,
            x: 0,
            y: 0,
          },
        } as unknown as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as unknown as {ResizeObserver?: unknown}).ResizeObserver = ResizeObserverStub;

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
  });
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

async function render(element: React.ReactElement) {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    queryClient?.clear();
    container?.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = makeQueryClient();
  const tree = el(
    QueryClientProvider,
    {client: queryClient},
    el(MemoryRouter, {}, element),
  );
  await act(async () => {
    root!.render(tree);
  });
  // Let the virtualizer's ResizeObserver/frame callbacks settle so measured
  // row sizes (72px) replace the initial 0px estimates.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  root = null;
  container = null;
  queryClient = null;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  // ContactAvatar sets gcTime: 1h on its own query, which overrides the
  // client's gcTime: 0 default and would keep the node:test process alive
  // for an hour after unmount. Clear the cache to cancel its GC timer.
  queryClient?.clear();
  container?.remove();
  root = null;
  container = null;
  queryClient = null;
});

function makeChat(overrides: Partial<UnifiedChat> & {jid: string}): UnifiedChat {
  const {jid, ...rest} = overrides;
  return {
    jid,
    name: 'Customer',
    last_message_time: new Date().toISOString(),
    ephemeral_expiration: 0,
    created_at: '',
    updated_at: '',
    archived: false,
    device_id: 'd1',
    device_display_name: 'Line A',
    device_state: 'logged_in',
    connection_id: '',
    connection_name: '',
    ...rest,
  };
}

const ACCOUNTS = [
  {
    id: 'd1',
    display_name: 'Line A',
    phone_number: null,
    state: 'logged_in' as const,
    connection_id: 'conn-a',
    connection_name: 'Gateway A',
  },
];

function renderChatList(props: {
  chats: UnifiedChat[];
  connectionErrors?: Array<{connection_id: string; connection_name: string; message: string}>;
  noEnabledConnections?: boolean;
  onRefresh?: () => void;
}) {
  const {chats, connectionErrors = [], noEnabledConnections = false, onRefresh = () => {}} = props;
  return render(
    el(ChatList, {
      chats,
      accounts: ACCOUNTS,
      connectionErrors,
      noEnabledConnections,
      selectedKey: null,
      selectedDeviceIds: [],
      search: '',
      hasMedia: false,
      unreadOnly: false,
      favouritesOnly: false,
      isLoading: false,
      isFetching: false,
      errorMessage: null,
      onSelectedDeviceIdsChange: () => {},
      onSearchChange: () => {},
      onHasMediaChange: () => {},
      onUnreadOnlyChange: () => {},
      onFavouritesOnlyChange: () => {},
      onRefresh,
      onSelect: () => {},
    }),
  );
}

describe('multi-gateway-inbox-dom', () => {
  it('shows the A chat plus an amber error bar for down B, with a working retry', async () => {
    let refreshCalls = 0;
    const chatA = makeChat({
      jid: '201000000001@s.whatsapp.net',
      name: 'Chat on gateway-a',
      connection_id: 'conn-a',
      connection_name: 'Gateway A',
    });
    await renderChatList({
      chats: [chatA],
      connectionErrors: [
        {connection_id: 'conn-b', connection_name: 'Gateway B', message: 'gateway down'},
      ],
      onRefresh: () => {
        refreshCalls += 1;
      },
    });
    const text = container?.textContent ?? '';
    assert.ok(text.includes('Chat on gateway-a'), 'the surviving A chat must render');
    assert.ok(!text.includes('Chat on gateway-b'), 'no B chat may render');
    assert.ok(text.includes('Gateway B'), 'the error bar must name the down connection');
    assert.ok(text.includes('تعذر الوصول'), 'the error bar must carry the Arabic title');
    const retry = Array.from(container?.querySelectorAll('button') ?? []).find((b) =>
      (b.textContent ?? '').includes('إعادة المحاولة'),
    );
    assert.ok(retry, 'the error bar must offer a retry button');
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent('click', {bubbles: true}));
    });
    assert.equal(refreshCalls, 1, 'retry must call onRefresh');
  });

  it('shows the instructional empty state when no connection is enabled', async () => {
    await renderChatList({chats: [], noEnabledConnections: true});
    const text = container?.textContent ?? '';
    assert.ok(text.includes('لا توجد اتصالات مفعّلة'), 'empty-state title must render');
    assert.ok(
      text.includes('فعّل اتصالًا واحدًا على الأقل'),
      'empty-state description must render',
    );
    const settingsLink = container?.querySelector('a[href="/settings"]');
    assert.ok(settingsLink, 'empty state must link to Settings');
    assert.ok(
      (settingsLink?.textContent ?? '').includes('الذهاب للإعدادات'),
      'settings link must carry the go-to-settings label',
    );
  });

  it('re-rendering with both connections shows the B chat again', async () => {
    const chatA = makeChat({
      jid: '201000000001@s.whatsapp.net',
      name: 'Chat on gateway-a',
      connection_id: 'conn-a',
      connection_name: 'Gateway A',
    });
    const chatB = makeChat({
      jid: '201000000001@s.whatsapp.net',
      name: 'Chat on gateway-b',
      connection_id: 'conn-b',
      connection_name: 'Gateway B',
    });
    await renderChatList({
      chats: [chatA],
      connectionErrors: [
        {connection_id: 'conn-b', connection_name: 'Gateway B', message: 'gateway down'},
      ],
    });
    assert.ok(!(container?.textContent ?? '').includes('Chat on gateway-b'));
    await renderChatList({chats: [chatA, chatB]});
    const text = container?.textContent ?? '';
    assert.ok(text.includes('Chat on gateway-a'), 'A chat still renders');
    assert.ok(text.includes('Chat on gateway-b'), 'B chat returns on re-enable');
    assert.ok(!text.includes('تعذر الوصول'), 'no error bar once B is back');
  });
});
