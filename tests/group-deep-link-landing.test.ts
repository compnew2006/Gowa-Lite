// Review re-check 6 — groups deep-link landing wiring.
//
// findDeepLinkedGroup is tested 7/7, but the groups page's useMemo
// was not: and the server MERGES same-JID groups across connections
// into one directory item (deduplicateUnifiedDirectoryItems keeps the
// FIRST raw item's connection_id while accounts[] lists both pairs), so
// a connection=B deep link landed on the merged item and the workspace
// fetched info/participants/requests from A. This test renders the
// page with a merged item and proves connection=B selects B — and that
// a manual sidebar pick then falls back to the merged (first) pair.
//
// Written RED before the fix.
import './dialog-focus-dom.ts';

// jsdom never lays out and has no ResizeObserver; the sidebar's
// virtualizer and the resizable split workspace need both (pattern from
// multi-gateway-inbox-dom.test.ts).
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

import assert from 'node:assert/strict';
import type {AxiosResponse, InternalAxiosRequestConfig} from 'axios';
import {act, createElement as h} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Toaster} from 'sonner';
import {afterEach, beforeEach, it} from 'node:test';

import type {UnifiedDirectoryItem} from '../src/api/contracts/groups.ts';
import type {User} from '../src/api/types.ts';
import GroupsPage from '../src/pages/groups.tsx';
import {http} from '../src/lib/http.ts';
import {useAuthStore} from '../src/stores/auth.ts';

const groupJid = '120363000000000000@g.us';

const adminUser: User = {
  id: 1,
  username: 'admin',
  display_name: 'Admin',
  role: 'admin',
  role_id: 1,
  role_slug: 'admin',
  role_name: 'Admin',
  permissions: ['groups:read', 'groups:write', 'settings:read'],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'light',
  language: 'ar',
};

// The server-merged directory item: ONE item for the JID, top-level
// pair = first-seen (A), accounts[] = both pairs.
const mergedItem = {
  kind: 'group',
  connection_id: 'conn-a',
  device_id: 'd1',
  device_display_name: 'الخط',
  device_state: 'logged_in',
  accounts: [
    {connection_id: 'conn-a', device_id: 'd1', device_display_name: 'الخط أ', device_state: 'logged_in'},
    {connection_id: 'conn-b', device_id: 'd1', device_display_name: 'الخط ب', device_state: 'logged_in'},
  ],
  jid: groupJid,
  name: 'Group A',
  participant_count: 3,
  unread_count: 0,
  group: {JID: groupJid, Name: 'Group A', Topic: '', IsEphemeral: false, GroupCreated: ''},
} as unknown as UnifiedDirectoryItem;

const originalAdapter = http.defaults.adapter;
const originalCreateObjectURL = URL.createObjectURL;
const clients: QueryClient[] = [];

function stubAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  const url = config.url ?? '';
  const params = config.params as Record<string, unknown> | undefined;
  let results: unknown = {};
  if (url.includes('/unified/groups/unread')) {
    results = {total_unread: 0};
  } else if (url.includes('/unified/groups')) {
    results = {
      items: [mergedItem],
      groups_count: 1,
      newsletters_count: 0,
      accounts: [
        {id: 'd1', display_name: 'الخط أ', phone_number: '966500000001', state: 'logged_in', connection_id: 'conn-a', connection_name: 'بوابة أ'},
        {id: 'd1', display_name: 'الخط ب', phone_number: '966500000002', state: 'logged_in', connection_id: 'conn-b', connection_name: 'بوابة ب'},
      ],
      device_errors: [],
    };
  } else if (url.includes('/groups/info')) {
    const connectionId =
      (params?.connection_id as string | undefined) ??
      new URL(url, 'http://localhost').searchParams.get('connection_id') ??
      '';
    results = {
      JID: groupJid,
      Name: connectionId === 'conn-b' ? 'Group B' : 'Group A',
      Topic: '',
      IsEphemeral: false,
      GroupCreated: '',
    };
  } else if (url.includes('/messages')) {
    results = {data: [], pagination: {total: 0}};
  }
  return Promise.resolve({
    data: {code: 'SUCCESS', message: 'ok', results},
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  });
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function flushTimers(ms = 100) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function headerName(): string | null {
  return document.querySelector('h2')?.textContent ?? null;
}

beforeEach(() => {
  useAuthStore.setState({language: 'ar', user: adminUser, status: 'authenticated'});
  http.defaults.adapter = stubAdapter;
  URL.createObjectURL = () => 'blob:test-avatar';
});

afterEach(async () => {
  await flushTimers(0);
  if (root) act(() => root!.unmount());
  root = null;
  if (container) container.remove();
  container = null;
  document.body.innerHTML = '';
  for (const client of clients) client.clear();
  clients.length = 0;
  http.defaults.adapter = originalAdapter;
  URL.createObjectURL = originalCreateObjectURL;
  useAuthStore.setState({user: null, status: 'unauthenticated'});
});

it('lands a connection=B deep link on the B pair, and a manual pick falls back to the merged pair', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: {queries: {retry: false, gcTime: 0}},
  });
  clients.push(client);
  act(() => {
    root!.render(
      h(
        QueryClientProvider,
        {client},
        h(
          MemoryRouter,
          {initialEntries: [`/groups?device=d1&jid=${groupJid}&connection=conn-b`]},
          h(Toaster),
          h(GroupsPage),
        ),
      ),
    );
  });
  await flushTimers();
  assert.equal(headerName(), 'Group B');

  // Manual sidebar pick clears the deep-link target: the merged item
  // (first pair, A) is selected again.
  const row = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.includes(groupJid),
  );
  assert.ok(row, 'the sidebar row renders');
  act(() => {
    row.click();
  });
  await flushTimers();
  assert.equal(headerName(), 'Group A');
});
