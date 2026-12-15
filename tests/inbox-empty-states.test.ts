import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {ChatList} from '../src/features/chat/chat-list.tsx';
import {unifiedChatsQueryKey} from '../src/features/chat/inbox-query-keys.ts';
import {MessageViewHeader} from '../src/features/chat/message-view-header.tsx';
import ChatsPage from '../src/pages/chats.tsx';
import type {AccountSummary, UnifiedChat, User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * PR26 (D27, UI item 5): inbox empty states + mobile two screens.
 * Distinct states with controlled data: no linked account (+ «ربط واتساب»
 * for the authorized only), no chats yet (+ next step), no search/filter
 * results (+ «مسح البحث والفلاتر» clearing search AND filters together),
 * loading vs error, calm second panel, status filters in one row,
 * display filters separately labelled, multi-number account name in
 * list + header, toolbar accessible names. Written RED before the fix.
 * Mobile two-screens is a proposed improvement, not a confirmed bug.
 */

Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', {
  configurable: true,
  get() { return 600; },
});
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get() { return 360; },
});
class ResizeObserverStub {
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) { this.callback = callback; }
  observe(target: Element): void {
    this.callback([{
      target,
      borderBoxSize: [{blockSize: 72, inlineSize: 360}],
      contentRect: {width: 360, height: 600, top: 0, left: 0, bottom: 600, right: 360, x: 0, y: 0},
    } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as unknown as {ResizeObserver?: unknown}).ResizeObserver = ResizeObserverStub;

const admin: User = {
  id: 2, username: 'shop-admin', display_name: 'Shop Admin', role: 'admin',
  role_id: 1, role_slug: 'admin', role_name: 'Admin', tenant_id: 'tnt-fake',
  permissions: [
    'chats:read', 'chats:write', 'chats:view_all', 'chats:assign', 'chats:close',
    'accounts:read', 'accounts:write', 'settings:read',
  ],
  allowed_device_ids: [], is_active: true, created_at: '', theme: 'dark', language: 'ar',
};
const agent: User = {
  ...admin, id: 3, username: 'agent', role: 'agent', role_slug: 'agent',
  permissions: ['chats:read', 'chats:write'],
};

const linkedA: AccountSummary = {
  id: 'd1', display_name: 'Sales Line', phone_number: '966500000001',
  state: 'logged_in', connection_id: '', connection_name: 'Embedded',
};
const linkedB: AccountSummary = {
  id: 'd2', display_name: 'Support Line', phone_number: '966500000002',
  state: 'logged_in', connection_id: '', connection_name: 'Embedded',
};
const unlinked: AccountSummary = {...linkedA, state: 'disconnected', phone_number: null};

function makeChat(overrides: Partial<UnifiedChat> & {jid: string}): UnifiedChat {
  const {jid, ...rest} = overrides;
  return {
    jid, name: 'عميل وهمي', last_message_time: new Date().toISOString(),
    ephemeral_expiration: 0, created_at: '', updated_at: '', archived: false,
    device_id: 'd1', device_display_name: 'Sales Line', device_state: 'logged_in',
    connection_id: '', connection_name: 'Embedded', unread_count: 0, list_ids: [],
    ...rest,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

async function render(element: React.ReactElement, seed?: (qc: QueryClient) => void) {
  if (root) {
    await act(async () => { root!.unmount(); });
    queryClient?.clear();
    container?.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 60_000}},
  });
  seed?.(queryClient);
  await act(async () => {
    root!.render(el(QueryClientProvider, {client: queryClient!},
      el(MemoryRouter, {}, element)));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

type ListProps = Partial<React.ComponentProps<typeof ChatList>>;
function chatList(props: ListProps = {}) {
  return el(ChatList, {
    headerTitle: 'الصندوق الموحد',
    chats: [], accounts: [linkedA], selectedKey: null, selectedDeviceIds: [],
    search: '', hasMedia: false, unreadOnly: false, favouritesOnly: false,
    activeTab: 'all', canViewAll: true,
    canAssign: true, canClose: true, assignedToFilter: 'all',
    tabCounts: {all: 0, me: 0, open: 0, pending: 0, closed: 0},
    isLoading: false, isFetching: false, errorMessage: null,
    onTabChange: () => {}, onAssignedToFilterChange: () => {},
    onSelectedDeviceIdsChange: () => {}, onSearchChange: () => {},
    onHasMediaChange: () => {}, onUnreadOnlyChange: () => {},
    onFavouritesOnlyChange: () => {}, onRefresh: () => {}, onSelect: () => {},
    onOpenNewChat: () => {}, onBulkLifecycle: async () => {},
    ...props,
  } as React.ComponentProps<typeof ChatList>);
}

function bodyText(): string { return document.body.textContent ?? ''; }
function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')]
    .find((b) => (b.textContent ?? '').trim() === text) as HTMLButtonElement | undefined;
}
async function click(elx: Element) {
  await act(async () => {
    elx.dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  root = null; container = null; queryClient = null;
  useAuthStore.setState({language: 'ar', user: admin, status: 'authenticated'});
  window.localStorage.clear();
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  queryClient?.clear();
  container?.remove();
  root = null; container = null; queryClient = null;
  document.body.innerHTML = '';
});

describe('PR26 inbox empty states (D27)', () => {
  it('no account at all: «مفيش حساب مرتبط» + «ربط واتساب» for the authorized', async () => {
    await render(chatList({accounts: []}));
    assert.ok(bodyText().includes('مفيش حساب مرتبط'), bodyText());
    assert.ok(!bodyText().includes('لا توجد محادثات مطابقة'), 'not the search text');
    const link = [...document.querySelectorAll('a')]
      .find((a) => (a.textContent ?? '').trim() === 'ربط واتساب');
    assert.ok(link, 'link-account action for accounts:write');
    assert.equal(link.getAttribute('href'), '/accounts');
  });

  it('no linked account: unauthorized user gets no link action', async () => {
    useAuthStore.setState({user: agent});
    await render(chatList({accounts: [unlinked]}));
    assert.ok(bodyText().includes('مفيش حساب مرتبط'), bodyText());
    assert.ok(!bodyText().includes('ربط واتساب'), 'no widened action for agent');
  });

  it('linked account, no chats yet: distinct text + next step, no search wording', async () => {
    let newChat = 0;
    await render(chatList({onOpenNewChat: () => { newChat += 1; }}));
    assert.ok(bodyText().includes('مفيش محادثات لسه'), bodyText());
    assert.ok(!bodyText().includes('مطابقة للبحث'), 'empty search is not a search result');
    const btn = buttonByText('محادثة جديدة');
    assert.ok(btn, 'next step offered');
    await click(btn);
    assert.equal(newChat, 1);
  });

  it('search with no results: right text, clear wipes search AND filters together', async () => {
    const calls: string[] = [];
    await render(chatList({
      search: 'zzz', hasMedia: true, activeTab: 'closed', assignedToFilter: 'me',
      selectedDeviceIds: ['::d1'],
      onSearchChange: (v: string) => calls.push(`search:${v}`),
      onHasMediaChange: (v: boolean) => calls.push(`media:${v}`),
      onUnreadOnlyChange: (v: boolean | ((prev: boolean) => boolean)) => calls.push(`unread:${v}`),
      onFavouritesOnlyChange: (v: boolean | ((prev: boolean) => boolean)) => calls.push(`fav:${v}`),
      onTabChange: (v: string) => calls.push(`tab:${v}`),
      onAssignedToFilterChange: (v: string) => calls.push(`assigned:${v}`),
      onSelectedDeviceIdsChange: (v: string[]) => calls.push(`devices:${v.length}`),
    }));
    assert.ok(bodyText().includes('مفيش نتائج للبحث أو الفلاتر'), bodyText());
    assert.ok(!bodyText().includes('مفيش محادثات لسه'));
    const clear = buttonByText('مسح البحث والفلاتر');
    assert.ok(clear, 'clear action present');
    await click(clear);
    assert.deepEqual(calls.sort(), [
      'assigned:all', 'devices:0', 'fav:false', 'media:false', 'search:',
      'tab:all', 'unread:false',
    ]);
  });

  it('changing search changes the empty text (no-chats -> no-results)', async () => {
    await render(chatList({search: ''}));
    assert.ok(bodyText().includes('مفيش محادثات لسه'));
    await render(chatList({search: 'zzz'}));
    assert.ok(bodyText().includes('مفيش نتائج للبحث أو الفلاتر'));
    assert.ok(!bodyText().includes('مفيش محادثات لسه'));
  });

  it('display filter alone (unread) with chats present: no-results + clear resets it', async () => {
    // Audit P1-6: the chip is a server filter — clicking it only
    // flips the controller state (unread_only), and the empty state
    // renders from the server's empty page, not a client filter.
    const chat = makeChat({jid: '201000000001@s.whatsapp.net', unread_count: 0});
    let toggled: unknown = null;
    await render(chatList({
      chats: [chat],
      onUnreadOnlyChange: (v: unknown) => { toggled = v; },
    }));
    const unread = buttonByText('غير مقروءة');
    assert.ok(unread);
    await click(unread);
    assert.equal(typeof toggled, 'function', 'chip toggles controller state');
    assert.equal((toggled as (prev: boolean) => boolean)(false), true);
    const calls: string[] = [];
    await render(chatList({
      chats: [], unreadOnly: true,
      onUnreadOnlyChange: (v: boolean | ((prev: boolean) => boolean)) => calls.push(`unread:${v}`),
    }));
    assert.ok(bodyText().includes('مفيش نتائج للبحث أو الفلاتر'), bodyText());
    const clear = buttonByText('مسح البحث والفلاتر');
    assert.ok(clear);
    await click(clear);
    assert.deepEqual(calls, ['unread:false'], 'clear resets the server chip');
  });

  it('loading and error are distinguished; error offers retry', async () => {
    await render(chatList({isLoading: true, isFetching: true}));
    assert.ok(bodyText().includes('جاري تحميل المحادثات'), bodyText());
    assert.ok(!bodyText().includes('تعذر تحميل المحادثات'));
    let refresh = 0;
    await render(chatList({
      errorMessage: 'boom-fake', onRefresh: () => { refresh += 1; },
    }));
    assert.ok(bodyText().includes('تعذر تحميل المحادثات'), bodyText());
    assert.ok(bodyText().includes('boom-fake'));
    assert.ok(!bodyText().includes('جاري تحميل المحادثات'));
    const retry = buttonByText('إعادة المحاولة') ?? buttonByText('حاول تاني');
    assert.ok(retry, 'retry action on error');
    await click(retry);
    assert.equal(refresh, 1);
  });

  it('status filters one row الكل/لي/المفتوحة/الانتظار/المغلقة; display filters separately labelled', async () => {
    await render(chatList({accounts: [linkedA, linkedB]}));
    const tablist = document.querySelector('[role="tablist"]');
    assert.ok(tablist, 'status tablist');
    assert.ok(tablist.className.includes('flex-nowrap'), `one row, got ${tablist.className}`);
    const tabs = [...tablist.querySelectorAll('[role="tab"]')]
      .map((t) => (t.textContent ?? '').replace(/[0-9٠-٩]/g, '').trim());
    assert.deepEqual(tabs, ['الكل', 'لي', 'المفتوحة', 'الانتظار', 'المغلقة']);
    const group = document.querySelector('[role="group"][aria-label="فلاتر العرض"]');
    assert.ok(group, 'display filters group labelled');
    assert.ok((group.textContent ?? '').includes('فلاتر العرض'), 'visible label');
    assert.ok((group.textContent ?? '').includes('غير مقروءة'));
    assert.ok((group.textContent ?? '').includes('وسائط فقط'));
    assert.ok(!(group.textContent ?? '').includes('المغلقة'), 'status not mixed into display');
  });

  it('toolbar buttons have clear accessible names; search input labelled', async () => {
    await render(chatList({}));
    const labels = [...document.querySelectorAll('button')]
      .map((b) => b.getAttribute('aria-label') ?? (b.textContent ?? '').trim())
      .filter(Boolean);
    for (const name of ['تحديد جماعي', 'محادثة جديدة', 'تحديث المحادثات']) {
      assert.ok(labels.includes(name), `toolbar name ${name} in ${labels.join('|')}`);
    }
    const search = document.querySelector('input[type="search"]');
    assert.ok(search?.getAttribute('aria-label'), 'search input has accessible name');
  });

  it('multi-number: same contact on two numbers shows account name in list rows', async () => {
    const chats = [
      makeChat({jid: '201000000001@s.whatsapp.net'}),
      makeChat({
        jid: '201000000001@s.whatsapp.net', device_id: 'd2',
        device_display_name: 'Support Line',
      }),
    ];
    await render(chatList({chats, accounts: [linkedA, linkedB]}));
    assert.ok(bodyText().includes('Sales Line'), bodyText());
    assert.ok(bodyText().includes('Support Line'), bodyText());
    const rows = document.querySelectorAll('[data-testid="chat-list"] li');
    assert.equal(rows.length, 2, 'two distinct rows for same contact');
  });

  it('multi-number: conversation header names the account clearly', async () => {
    const chat = makeChat({jid: '201000000001@s.whatsapp.net'});
    await render(el(MessageViewHeader, {
      chat, displayName: 'عميل وهمي', total: 3, isDeviceReady: true,
      alwaysShowBack: false, onBack: () => {}, searchOpen: false, search: '',
      onSearchChange: () => {}, onToggleSearch: () => {}, onCloseSearch: () => {},
      mediaOnly: false, onToggleMediaOnly: () => {}, selectMode: false,
      selectedMediaCount: 0, onToggleSelectMode: () => {}, drawerTab: null,
      notesCount: 0, activeScheduledCount: 0, onToggleDrawerTab: () => {},
      isHistoryPending: false, onFetchHistory: () => {},
    } as React.ComponentProps<typeof MessageViewHeader>));
    assert.ok(bodyText().includes('الحساب: Sales Line'), bodyText());
  });

  it('second panel calm when there are no chats; select prompt only when chats exist', async () => {
    const seedEmpty = (qc: QueryClient) => {
      qc.setQueryData(['devices', ''], []);
      qc.setQueryData(unifiedChatsQueryKey({
        deviceIds: [], search: '', hasMedia: false, unreadOnly: false,
        favouritesOnly: false, tab: 'all', assignedTo: '', archivedMode: 'exclude',
      }), {
        data: [], total: 0, accounts: [], device_errors: [],
        tab_counts: {all: 0, me: 0, open: 0, pending: 0, closed: 0},
        pagination: {limit: 100, offset: 0, total: 0, has_more: false},
        chat_lists: [],
      });
    };
    await render(el(ChatsPage), seedEmpty);
    assert.ok(bodyText().includes('مفيش حساب مرتبط'), bodyText());
    assert.ok(!bodyText().includes('اختر محادثة'), 'no contradicting instruction');

    const chat = makeChat({jid: '201000000001@s.whatsapp.net'});
    const seedOne = (qc: QueryClient) => {
      qc.setQueryData(['devices', ''], [{
        id: 'd1', display_name: 'Sales Line', state: 'logged_in', created_at: '',
      }]);
      qc.setQueryData(unifiedChatsQueryKey({
        deviceIds: [], search: '', hasMedia: false, unreadOnly: false,
        favouritesOnly: false, tab: 'all', assignedTo: '', archivedMode: 'exclude',
      }), {
        data: [chat], total: 1, accounts: [linkedA], device_errors: [],
        tab_counts: {all: 1, me: 0, open: 0, pending: 1, closed: 0},
        pagination: {limit: 100, offset: 0, total: 1, has_more: false},
        chat_lists: [],
      });
    };
    await render(el(ChatsPage), seedOne);
    assert.ok(bodyText().includes('اختر محادثة'), bodyText());
  });

  it('D27 repair: favourites filter empties list -> second panel calm, no select prompt', async () => {
    const chat = makeChat({jid: '201000000001@s.whatsapp.net', is_favourite: false});
    const seedOne = (qc: QueryClient) => {
      qc.setQueryData(['devices', ''], [{
        id: 'd1', display_name: 'Sales Line', state: 'logged_in', created_at: '',
      }]);
      qc.setQueryData(unifiedChatsQueryKey({
        deviceIds: [], search: '', hasMedia: false, unreadOnly: false,
        favouritesOnly: false, tab: 'all', assignedTo: '', archivedMode: 'exclude',
      }), {
        data: [chat], total: 1, accounts: [linkedA], device_errors: [],
        tab_counts: {all: 1, me: 0, open: 0, pending: 1, closed: 0},
        pagination: {limit: 100, offset: 0, total: 1, has_more: false},
        chat_lists: [],
      });
    };
    await render(el(ChatsPage), seedOne);
    assert.ok(bodyText().includes('اختر محادثة'), bodyText());
    // Audit P1-6: favourites is a server filter, so the chip query
    // is its own cache entry — seed its empty page (after render:
    // gcTime 0 collects unobserved seeds).
    queryClient!.setQueryData(
      unifiedChatsQueryKey({
        deviceIds: [], search: '', hasMedia: false, unreadOnly: false,
        favouritesOnly: true, tab: 'all', assignedTo: '',
      }),
      {
        data: [], total: 0, accounts: [linkedA], device_errors: [],
        tab_counts: {all: 1, me: 0, open: 0, pending: 1, closed: 0},
        pagination: {limit: 100, offset: 0, total: 0, has_more: false},
        chat_lists: [],
      },
    );
    const fav = buttonByText('المفضلة');
    assert.ok(fav, 'favourites filter button');
    await click(fav);
    assert.ok(bodyText().includes('مفيش نتائج للبحث أو الفلاتر'), bodyText());
    assert.ok(!bodyText().includes('اختر محادثة'),
      'second panel must not instruct choosing from an empty filtered list');
    assert.ok(bodyText().includes('الصندوق فاضي لسه'), bodyText());
  });
});
