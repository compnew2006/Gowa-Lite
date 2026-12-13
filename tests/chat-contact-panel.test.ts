import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {ChatContextDrawer} from '../src/features/chat/chat-context-drawer.tsx';
import {ChatContactPanelBody} from '../src/features/chat/chat-contact-panel.tsx';
import {MessageViewHeader} from '../src/features/chat/message-view-header.tsx';
import type {ChatAssignmentSummary, UnifiedChat} from '../src/api/types.ts';

/**
 * Track B1: display-only contact details panel in the chat drawer.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and React-rendered
 * nodes carry __reactFiber$ trees whose inspection never finishes (the test
 * file hangs and can OOM). Compare with assert.ok(a === b) instead.
 */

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
  const tree = el(QueryClientProvider, {client: queryClient}, element);
  await act(async () => {
    root!.render(tree);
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

function makeLifecycle(overrides: Partial<ChatAssignmentSummary> = {}): ChatAssignmentSummary {
  return {
    status: 'open',
    assigned_user_id: 7,
    assigned_user_name: 'سارة أحمد',
    closed_by_id: null,
    closed_by_name: null,
    closed_at: null,
    close_reason: '',
    ...overrides,
  };
}

function makeChat(overrides: Partial<UnifiedChat> = {}): UnifiedChat {
  return {
    device_id: 'dev-1',
    device_display_name: 'العيينة (0026)',
    device_state: 'connected',
    jid: '201000000001@s.whatsapp.net',
    name: 'عميل الاختبار',
    last_message_time: '2026-11-29T08:00:00.000Z',
    ephemeral_expiration: 0,
    created_at: '2026-11-29T08:00:00.000Z',
    updated_at: '2026-11-29T08:00:00.000Z',
    archived: false,
    ...overrides,
  } as UnifiedChat;
}

function renderPanel(props: Partial<React.ComponentProps<typeof ChatContactPanelBody>> = {}) {
  return render(
    el(ChatContactPanelBody, {
      chat: makeChat(),
      displayName: 'عميل الاختبار',
      lifecycle: makeLifecycle(),
      currentUserId: 9,
      notesCount: 2,
      canReadNotes: true,
      onOpenNotes: () => {},
      ...props,
    }),
  );
}

function text(): string {
  return container?.textContent ?? '';
}

describe('chat contact panel body', () => {
  it('renders the open chat identity: name, phone, account and assignee', async () => {
    await renderPanel();
    const body = text();
    assert.ok(body.includes('عميل الاختبار'), 'shows the contact name');
    assert.ok(body.includes('+20 100 000 0001'), 'shows the normalized phone from the JID');
    assert.ok(body.includes('العيينة (0026)'), 'shows the account/device the chat came from');
    assert.ok(body.includes('سارة أحمد'), 'shows who the chat is assigned to');
    const panel = document.querySelector('[data-testid="chat-contact-panel"]');
    assert.ok(panel instanceof HTMLDivElement, 'panel root renders');
  });

  it('shows a phone-JID name once, not again in the phone row (wasla #103 retest)', async () => {
    await renderPanel({
      chat: makeChat({name: '201000000001@s.whatsapp.net'}),
      displayName: undefined,
    });
    const body = text();
    assert.equal(
      body.split('+20 100 000 0001').length - 1,
      1,
      'normalized number appears once (panel title), not duplicated in the phone row',
    );
    assert.ok(body.includes('رقم الهاتف') === false, 'no duplicate labelled phone row');
  });

  it('still shows the labelled identifier once for an unnamed @lid chat', async () => {
    await renderPanel({
      chat: makeChat({jid: '123456789012345@lid', name: '123456789012345@lid'}),
      displayName: undefined,
    });
    const body = text();
    assert.ok(body.includes('عميل بدون اسم'), 'unnamed label as panel title');
    assert.equal(body.split('123456789012345').length - 1, 1, 'identifier once, labelled');
  });

  it('shows the closed-by name and time for a closed chat', async () => {
    await renderPanel({
      lifecycle: makeLifecycle({
        status: 'closed',
        assigned_user_id: null,
        assigned_user_name: null,
        closed_by_id: 7,
        closed_by_name: 'سارة أحمد',
        closed_at: '2026-11-29T07:30:00.000Z',
      }),
    });
    const body = text();
    assert.ok(body.includes('سارة أحمد'), 'shows who closed the chat');
    assert.ok(body.includes('2026'), 'shows the close time');
    assert.ok(body.includes('مغلقة'), 'shows the closed status');
  });

  it('shows unassigned for a pending chat', async () => {
    await renderPanel({
      lifecycle: makeLifecycle({
        status: 'pending',
        assigned_user_id: null,
        assigned_user_name: null,
      }),
    });
    const body = text();
    assert.ok(body.includes('غير معيّن بعد'), 'pending chat shows unassigned');
    assert.ok(body.includes('سارة أحمد') === false, 'no assignee name for a pending chat');
  });

  it('shows "assigned to you" when the chat is assigned to the current user', async () => {
    await renderPanel({currentUserId: 7});
    assert.ok(text().includes('مسندة لك'), 'open chat assigned to me says so');
  });

  it('shows no status section when the chat has no lifecycle (group/channel)', async () => {
    await renderPanel({lifecycle: undefined, chat: makeChat({jid: '120363000000000000@g.us'})});
    const body = text();
    assert.ok(body.includes('الحالة') === false, 'no status row without lifecycle');
    assert.ok(body.includes('120363000000000000'), 'group JID still shown as the identifier');
  });

  it('opens the notes drawer from the notes link', async () => {
    let opened = 0;
    await renderPanel({onOpenNotes: () => {
      opened += 1;
    }});
    const link = document.querySelector('[data-testid="contact-notes-link"]');
    assert.ok(link instanceof HTMLButtonElement, 'notes link renders');
    assert.ok(text().includes('(2)'), 'notes count is shown on the link');
    act(() => {
      link.click();
    });
    assert.equal(opened, 1, 'notes link calls onOpenNotes');
  });

  it('hides the notes link without notes permission', async () => {
    await renderPanel({canReadNotes: false});
    assert.ok(
      document.querySelector('[data-testid="contact-notes-link"]') === null,
      'notes link hidden without notes:read',
    );
  });
});

describe('contact panel drawer wiring', () => {
  function renderDrawer(activeTab: 'notes' | 'scheduled' | 'contact', onTabChange: (tab: string) => void) {
    return render(
      el(ChatContextDrawer, {
        chat: makeChat(),
        displayName: 'عميل الاختبار',
        activeTab,
        lifecycle: makeLifecycle(),
        currentUserId: 9,
        notesCount: 2,
        scheduledCount: 1,
        onTabChange,
        onClose: () => {},
        onOpenCreateSchedule: () => {},
      }),
    );
  }

  it('renders the contact body when the contact tab is active', async () => {
    await renderDrawer('contact', () => {});
    assert.ok(
      document.querySelector('[data-testid="chat-contact-panel"]') !== null,
      'contact panel renders inside the context drawer',
    );
    assert.ok(text().includes('عميل الاختبار'), 'contact body shows the chat name');
  });

  it('switching tabs from the contact panel does not break the other tabs', async () => {
    const seen: string[] = [];
    await renderDrawer('contact', (tab) => {
      seen.push(tab);
    });
    const notesLink = document.querySelector('[data-testid="contact-notes-link"]');
    assert.ok(notesLink instanceof HTMLButtonElement, 'notes link renders in the drawer');
    act(() => {
      notesLink.click();
    });
    assert.ok(seen.includes('notes'), 'notes link switches the drawer to the notes tab');

    // The drawer tab list offers all three tabs; switching to scheduled
    // goes through the same onTabChange path as notes.
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    assert.equal(tabs.length, 3, 'drawer offers notes, scheduled and contact tabs');
    const scheduledTab = tabs.find((tab) => tab.textContent?.includes('المجدولة'));
    assert.ok(scheduledTab instanceof HTMLButtonElement, 'scheduled tab renders');
    act(() => {
      scheduledTab.click();
    });
    assert.ok(seen.includes('scheduled'), 'scheduled tab switches via onTabChange');
  });
});

describe('contact button in the message view header', () => {
  function renderHeader(props: Partial<React.ComponentProps<typeof MessageViewHeader>> = {}) {
    return render(
      el(MessageViewHeader, {
        chat: makeChat(),
        displayName: 'عميل الاختبار',
        total: 3,
        isDeviceReady: true,
        alwaysShowBack: false,
        searchOpen: false,
        search: '',
        onSearchChange: () => {},
        onToggleSearch: () => {},
        onCloseSearch: () => {},
        mediaOnly: false,
        onToggleMediaOnly: () => {},
        selectMode: false,
        selectedMediaCount: 0,
        onToggleSelectMode: () => {},
        drawerTab: null,
        notesCount: 2,
        activeScheduledCount: 1,
        onToggleDrawerTab: () => {},
        isHistoryPending: false,
        onFetchHistory: () => {},
        ...props,
      }),
    );
  }

  it('toggles the contact tab from the header button', async () => {
    const toggled: string[] = [];
    await renderHeader({onToggleDrawerTab: (tab) => {
      toggled.push(tab);
    }});
    const button = document.querySelector('[aria-label="بيانات العميل"]');
    assert.ok(button instanceof HTMLButtonElement, 'contact button renders in the header');
    act(() => {
      button.click();
    });
    assert.ok(toggled.includes('contact'), 'contact button toggles the contact tab');
  });

  it('marks the contact button pressed while the panel is open', async () => {
    await renderHeader({drawerTab: 'contact'});
    const pressed = document.querySelector('[aria-label="بيانات العميل"]');
    assert.ok(pressed instanceof HTMLButtonElement, 'contact button renders when open');
    assert.ok(pressed.getAttribute('aria-pressed') === 'true', 'contact button is pressed while open');
  });

  it('the notes and scheduled buttons still toggle their own tabs', async () => {
    const toggled: string[] = [];
    await renderHeader({onToggleDrawerTab: (tab) => {
      toggled.push(tab);
    }});
    const notesButton = document.querySelector('[aria-label="ملاحظات المحادثة"]');
    assert.ok(notesButton instanceof HTMLButtonElement, 'notes button renders');
    act(() => {
      notesButton.click();
    });
    const scheduledButton = document.querySelector('[aria-label="الرسائل المجدولة"]');
    assert.ok(scheduledButton instanceof HTMLButtonElement, 'scheduled button renders');
    act(() => {
      scheduledButton.click();
    });
    assert.ok(toggled.includes('notes'), 'notes button still toggles notes');
    assert.ok(toggled.includes('scheduled'), 'scheduled button still toggles scheduled');
  });
});
