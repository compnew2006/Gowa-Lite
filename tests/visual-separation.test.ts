import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import type {User} from '../src/api/contracts/auth.ts';
import type {UnifiedChat} from '../src/api/types.ts';
import type {UnifiedDirectoryItem} from '../src/api/contracts/groups.ts';
import type {CannedResponse} from '../src/api/types.ts';
import {Dialog} from '../src/components/ui/dialog.tsx';
import {ChatList} from '../src/features/chat/chat-list.tsx';
import {CannedResponsesPicker} from '../src/features/chat/canned-responses-picker.tsx';
import {GroupsSidebar} from '../src/features/groups/groups-sidebar.tsx';
import SettingsPage from '../src/pages/settings.tsx';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * VIS-SEP-01/02 — visual separation is a render contract, not a
 * screenshot-only property: every row list carries a hairline divider,
 * every filter strip ends with a hairline, dialog headers are divided
 * from their bodies, gateway cards have a divided footer, and the
 * Settings page orders its sections connections → canned responses →
 * inbox policy with the title above the tab strip.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in
 * .ts test files, and the `npm test` glob only matches `*.test.ts`).
 * Assertions compare class lists and text order only — never DOM nodes
 * (their __reactFiber$ trees hang Node's inspector on failure).
 */
// jsdom never lays out: clientHeight/clientWidth are 0 and no real
// ResizeObserver exists, so @tanstack/react-virtual sees a 0px viewport
// and renders zero rows (pattern from multi-gateway-inbox-dom.test.ts).
// Report a fixed 360x600 viewport and 72px rows (the list's
// estimateSize) so the first rows actually render.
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

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

const ADMIN_USER: User = {
  id: 1,
  username: 'admin',
  display_name: 'Admin',
  role: 'admin',
  role_id: 1,
  role_slug: 'admin',
  role_name: 'Admin',
  permissions: ['settings:read', 'settings:write'],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'light',
  language: 'ar',
};

function makeClient(): QueryClient {
  // ContactAvatar sets gcTime: 1h on its own query, which overrides the
  // client's default and would keep the node:test process alive for an
  // hour after unmount — gcTime: 0 + clear() in afterEach cancels it
  // (pattern from multi-gateway-inbox-dom.test.ts).
  return new QueryClient({
    defaultOptions: {
      queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: 0},
    },
  });
}

function makeSeededClient(): QueryClient {
  // Seeded data must survive mount without a refetch (same reasoning as
  // settings-error-states.test.ts): staleTime Infinity + retryOnMount
  // false + gcTime Infinity, no await between seeding and render. The
  // settings forms render no avatars, so no 1h GC timer is armed here.
  return new QueryClient({
    defaultOptions: {
      queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: Infinity},
    },
  });
}

async function render(element: React.ReactElement, client?: QueryClient) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // ChatList (useChatRowActions) and GroupsSidebar (ContactAvatar) both
  // read the QueryClient, so every render is wrapped — a caller-supplied
  // client is used when one is passed (seeded settings test).
  queryClient = client ?? makeClient();
  const tree = el(MemoryRouter, {}, el(QueryClientProvider, {client: queryClient}, element));
  await act(async () => {
    root!.render(tree);
  });
  // Let the virtualizer's ResizeObserver/frame callbacks settle so
  // measured row sizes (72px) replace the initial 0px estimates.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function mockChat(jid: string, name: string): UnifiedChat {
  return {
    device_id: 'd1',
    connection_id: 'conn-a',
    jid,
    name,
    device_display_name: 'الخط أ',
    device_state: 'logged_in',
    unread_count: 1,
    last_message_time: Date.parse('2026-12-01T10:00:00+03:00'),
    archived: false,
  } as unknown as UnifiedChat;
}

const ACCOUNTS = [
  {
    id: 'd1',
    display_name: 'الخط أ',
    phone_number: null,
    state: 'logged_in' as const,
    connection_id: 'conn-a',
    connection_name: 'بوابة أ',
  },
];

const SAMPLE_RESPONSES: CannedResponse[] = [
  {id: 1, title: 'تحية صباحية', body: 'صباح الخير، أهلًا بك.', created_by: 1, created_by_name: 'المدير', created_at: '2026-11-29T07:00:00.000Z', updated_at: '2026-11-29T07:00:00.000Z'},
  {id: 2, title: 'أسعار الطباعة', body: 'سعر الطباعة 10 ريال للصفحة.', created_by: 1, created_by_name: 'المدير', created_at: '2026-11-29T07:01:00.000Z', updated_at: '2026-11-29T07:01:00.000Z'},
];

function mockGroupItem(jid: string, name: string): UnifiedDirectoryItem {
  return {
    kind: 'group',
    connection_id: 'conn-a',
    device_id: 'd1',
    device_display_name: 'الخط أ',
    device_state: 'logged_in',
    accounts: [
      {connection_id: 'conn-a', device_id: 'd1', device_display_name: 'الخط أ', device_state: 'logged_in'},
    ],
    jid,
    name,
    participant_count: 3,
    unread_count: 0,
    group: {JID: jid, Name: name, Topic: '', IsEphemeral: false, GroupCreated: ''},
  } as unknown as UnifiedDirectoryItem;
}

describe('visual-separation (VIS-SEP-01/02)', () => {
  beforeEach(() => {
    useAuthStore.setState({language: 'ar', user: ADMIN_USER, status: 'authenticated'});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    root = null;
    // ContactAvatar's 1h gcTime would keep the process alive (see
    // makeClient): clear the cache to cancel its GC timer.
    queryClient?.clear();
    queryClient = null;
    container?.remove();
    container = null;
    document.body.innerHTML = '';
    useAuthStore.setState({user: null, status: 'unauthenticated'});
  });

  it('chat list rows are divided and the filter strip ends with a hairline', async () => {
    await render(
      el(ChatList, {
        headerTitle: 'الصندوق الموحد',
        chats: [mockChat('966511111111@s.whatsapp.net', 'Chat A'), mockChat('966522222222@s.whatsapp.net', 'Chat B')],
        accounts: ACCOUNTS,
        selectedKey: null,
        selectedDeviceIds: [],
        search: '',
        hasMedia: false,
        onSelectedDeviceIdsChange: () => {},
        onSearchChange: () => {},
        onHasMediaChange: () => {},
        onRefresh: () => {},
        onSelect: () => {},
        isLoading: false,
        isFetching: false,
        errorMessage: null,
      }),
    );
    const list = document.querySelector('[data-testid="chat-list"]');
    assert.ok(list, 'chat list renders with two chats');
    assert.ok(list.classList.contains('divide-y'), 'chat list carries divide-y');
    assert.ok(list.classList.contains('divide-border/60'), 'chat list divider uses the border token');
    const strip = document.querySelector('[data-testid="chat-list-filter-strip"]');
    assert.ok(strip, 'filter strip renders');
    assert.ok(strip.classList.contains('border-b'), 'filter strip ends with a border-b hairline');
  });

  it('canned responses picker items are divided', async () => {
    await render(
      el(CannedResponsesPicker, {responses: SAMPLE_RESPONSES, onSelect: () => {}, onClose: () => {}}),
    );
    const picker = document.querySelector('[data-testid="canned-responses-picker"]');
    assert.ok(picker, 'picker renders');
    const list = picker.querySelector('ul');
    assert.ok(list, 'picker list renders');
    assert.ok(list.classList.contains('divide-y'), 'picker list carries divide-y');
    assert.equal(picker.querySelectorAll('li').length, 2, 'both responses render');
  });

  it('dialog header is divided from its body', async () => {
    await render(
      el(Dialog, {open: true, onOpenChange: () => {}, title: 'حذف الاتصال', description: 'تأكيد الحذف', children: el('p', {}, 'body')}),
    );
    const panel = document.querySelector('[role="dialog"]');
    assert.ok(panel, 'dialog renders');
    const header = panel.querySelector('.mb-4');
    assert.ok(header, 'dialog header renders');
    assert.ok(header.classList.contains('border-b'), 'dialog header has a bottom hairline');
  });

  it('groups sidebar rows are divided and its filter strip ends with a hairline', async () => {
    await render(
      el(GroupsSidebar, {
        items: [mockGroupItem('111@g.us', 'Group A'), mockGroupItem('222@g.us', 'Group B')],
        groupsCount: 2,
        newslettersCount: 0,
        accounts: [],
        selectedKey: null,
        selectedDeviceIds: [],
        kindFilter: 'all',
        search: '',
        isLoading: false,
        isFetching: false,
        errorMessage: null,
        canAct: false,
        onSelectedDeviceIdsChange: () => {},
        onKindFilterChange: () => {},
        onSearchChange: () => {},
        onRefresh: () => {},
        onSelect: () => {},
        onOpenCreate: () => {},
        onOpenJoin: () => {},
        onOpenPreview: () => {},
      }),
    );
    const strip = document.querySelector('[data-testid="groups-filter-strip"]');
    assert.ok(strip, 'groups filter strip renders');
    assert.ok(strip.classList.contains('border-b'), 'groups filter strip ends with a border-b hairline');
    const list = strip.parentElement?.querySelector('ul.divide-y');
    assert.ok(list, 'groups directory list carries divide-y');
    assert.equal(list.querySelectorAll(':scope > li').length, 2, 'both groups render');
  });

  it('settings orders sections connections, canned responses, then inbox policy — title above the tabs', async () => {
    const client = makeSeededClient();
    client.setQueryData(['devices', ''], []);
    client.setQueryData(['gowa-connections'], [
      {id: 'conn-a', name: 'بوابة أ', url: 'http://127.0.0.1:3000', username: '', has_password: false, has_webhook_secret: false, enabled: true, status: 'connected', last_error: '', last_checked_at: 0, created_at: '', updated_at: ''},
      {id: 'conn-b', name: 'بوابة ب', url: 'http://127.0.0.1:3001', username: '', has_password: false, has_webhook_secret: false, enabled: true, status: 'connected', last_error: '', last_checked_at: 0, created_at: '', updated_at: ''},
    ]);
    client.setQueryData(['canned-responses'], SAMPLE_RESPONSES);
    client.setQueryData(['inbox-policy'], {unassigned_reply_policy: 'auto_claim', closed_reply_policy: 'block'});
    await render(el(SettingsPage, {}), client);

    const text = document.body.textContent ?? '';
    const pageTitleAt = text.indexOf('إعدادات الاتصال بخادم gowa');
    const tabAt = text.indexOf('اتصال gowa');
    const gatewaysAt = text.indexOf('اتصالات خادم gowa');
    const cannedAt = text.indexOf('الردود الجاهزة');
    const policyAt = text.indexOf('سياسة الصندوق ودورة حياة المحادثات');
    assert.ok(pageTitleAt >= 0, 'page title renders');
    assert.ok(tabAt > pageTitleAt, 'page title comes before the tab strip');
    assert.ok(gatewaysAt > 0 && cannedAt > 0 && policyAt > 0, 'all three sections render');
    assert.ok(gatewaysAt < cannedAt, 'connections come before canned responses');
    assert.ok(cannedAt < policyAt, 'canned responses come before inbox policy');

    // The connections section header and each gateway card footer are divided.
    const section = document.querySelector('section[aria-label="اتصالات خادم gowa"]');
    assert.ok(section, 'connections section renders');
    assert.ok(section.firstElementChild?.classList.contains('border-b'), 'connections header has a bottom hairline');
    const card = document.querySelector('[data-testid="gateway-card-conn-a"]');
    assert.ok(card, 'gateway card renders');
    assert.ok(card.querySelector('.border-t'), 'gateway card footer is divided from its identity block');
  });
});
