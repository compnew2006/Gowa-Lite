import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {AppShell} from '../src/components/layout/app-shell.tsx';
import {AccountWorkspacePanel} from '../src/features/accounts/account-workspace-panel.tsx';
import type {RegistryDevice, User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Sidebar improvement (owner order 2026-12-14) + workspace tab-bar
 * overflow (Instinct #117 follow-up): task-grouped nav in rail and
 * drawer, permission hiding unchanged, drawer is a labelled dialog
 * that takes and returns focus, and the account workspace tabs
 * wrap (never a horizontal scroll strip) with real tab semantics.
 */

const tenantAdmin: User = {
  id: 2,
  username: 'shop-admin',
  display_name: 'Shop Admin',
  role: 'admin',
  role_id: 1,
  role_slug: 'admin',
  role_name: 'Admin',
  tenant_id: 'tnt-fake',
  permissions: [
    'analytics:read', 'chats:read', 'schedules:read', 'groups:read',
    'accounts:read', 'accounts:write', 'misc:status.read',
    'misc:channels.manage', 'misc:calls.reject',
    'settings:read', 'settings:write',
    'users:read', 'users:write', 'roles:read', 'roles:write',
  ],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'dark',
  language: 'ar',
};

const agent: User = {
  ...tenantAdmin,
  id: 3,
  username: 'agent-1',
  display_name: 'Agent One',
  role: 'agent',
  role_slug: 'agent',
  permissions: ['chats:read', 'schedules:read', 'accounts:read'],
};

const device: RegistryDevice = {
  id: 'dev-fake-1',
  phone_number: '966500000001',
  display_name: 'Fake Shop',
  resolved_name: 'متجر وهمي',
  state: 'disconnected',
  jid: '',
  created_at: '',
} as RegistryDevice;

let root: Root | null = null;
const clients: QueryClient[] = [];
let container: HTMLDivElement | null = null;

async function render(element: React.ReactElement, initialPath = '/dashboard') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    // gcTime: 0 — otherwise React Query's 5-minute GC timer keeps
    // the node:test process alive after unmount.
    defaultOptions: {queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: 0}},
  });
  clients.push(client);
  // The profile tab's privacy query is pre-seeded so selecting that
  // tab in the arrow-key test never fetches.
  client.setQueryData(['account-privacy', '', device.id], {});
  await act(async () => {
    root!.render(el(MemoryRouter, {initialEntries: [initialPath]},
      el(QueryClientProvider, {client}, element)));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

function bodyText(): string { return document.body.textContent ?? ''; }
function links(): HTMLAnchorElement[] { return Array.from(document.querySelectorAll('a')); }
function linkByLabel(label: string): HTMLAnchorElement | undefined {
  return links().find((a) => a.getAttribute('aria-label') === label);
}

// No server in these DOM tests: every API call settles immediately
// as a 404, so panel queries mounted by tab selection land in their
// error state instead of leaving a pending request (axios timeout).
beforeEach(() => {
  useAuthStore.setState({language: 'ar', user: tenantAdmin, status: 'authenticated'});
  window.localStorage.clear();
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  for (const client of clients.splice(0)) client.clear();
  window.localStorage.clear();
  useAuthStore.setState({user: null, status: 'unauthenticated'});
});

describe('sidebar task groups (2026-12-14)', () => {
  it('expanded rail groups nav by task with section labels', async () => {
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})));
    const text = bodyText();
    for (const label of ['العمل اليومي', 'الحسابات والأدوات', 'الإدارة']) {
      assert.ok(text.includes(label), `section label ${label} renders`);
    }
    // Grouping only: every destination is still a labelled link.
    for (const label of ['لوحة التحكم', 'المحادثات', 'المجدولة', 'المجموعات',
      'الحسابات', 'الملف والفحص', 'الحالات والقنوات والمكالمات', 'المستخدمون', 'الإعدادات']) {
      assert.ok(linkByLabel(label), `${label} is reachable from the rail`);
    }
    // Accounts precedes profile/misc inside its group.
    const order = links().map((a) => a.getAttribute('aria-label'));
    assert.ok(order.indexOf('الحسابات') < order.indexOf('الملف والفحص'),
      'accounts comes before profile & lookup');
  });

  it('permission hiding is unchanged: agent sees no admin group', async () => {
    useAuthStore.setState({language: 'ar', user: agent, status: 'authenticated'});
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})), '/chats');
    assert.ok(linkByLabel('المحادثات'), 'agent keeps chats');
    assert.ok(!linkByLabel('المستخدمون'), 'agent has no users link');
    assert.ok(!linkByLabel('الإعدادات'), 'agent has no settings link');
    assert.ok(!linkByLabel('لوحة التحكم'), 'agent has no dashboard link');
    assert.ok(!bodyText().includes('الإدارة'), 'empty admin group renders no label');
    assert.ok(!document.querySelector('[role="group"][aria-label="الإدارة"]'),
      'empty admin group renders no group either');
  });

  it('drawer is a labelled dialog, takes focus, returns it on Escape', async () => {
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})));
    const menuButton = document.querySelector('button[aria-label="فتح القائمة"]') as HTMLButtonElement;
    assert.ok(menuButton, 'menu button renders');
    await act(async () => { menuButton.click(); });
    const drawer = document.querySelector('#mobile-nav-drawer');
    assert.ok(drawer, 'drawer opens');
    assert.equal(drawer.getAttribute('role'), 'dialog');
    assert.equal(drawer.getAttribute('aria-modal'), 'true');
    assert.ok(drawer.className.includes('85vw'), 'drawer width is viewport-capped');
    assert.ok(bodyText().includes('العمل اليومي'), 'drawer is grouped too');
    const closeButton = document.querySelector('button[aria-label="إغلاق القائمة"]');
    assert.equal(document.activeElement, closeButton, 'focus lands on the close button');
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    });
    assert.ok(!document.querySelector('#mobile-nav-drawer'), 'Escape closes the drawer');
    assert.equal(document.activeElement, menuButton, 'focus returns to the menu button');
  });
});


describe('sidebar P3 residuals (2026-12-14)', () => {
  it('nav groups carry group semantics in rail order; collapsed dividers only between groups', async () => {
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})));
    const groups = Array.from(document.querySelectorAll('aside [role="group"]'));
    assert.deepEqual(groups.map((g) => g.getAttribute('aria-label')),
      ['العمل اليومي', 'الحسابات والأدوات', 'الإدارة'],
      'rail groups are labelled and ordered work -> accounts -> admin');
  });

  it('collapsed rail: one symmetric divider between groups, none before the first', async () => {
    window.localStorage.setItem('gowa-lite:nav-rail-expanded', '0');
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})));
    const nav = document.querySelector('aside nav');
    assert.ok(nav, 'rail nav renders');
    const dividers = Array.from(nav.querySelectorAll('span[aria-hidden="true"].h-px'));
    assert.equal(dividers.length, 2, 'divider between each pair of groups, none leading/trailing');
    for (const divider of dividers) {
      assert.ok(divider.className.includes('mt-2') && divider.className.includes('mb-1'),
        'divider spacing compensates the group gap so it sits centred');
      assert.ok(!divider.className.includes('my-2'), 'no asymmetric my-2');
    }
    const groups = Array.from(nav.querySelectorAll('[role="group"]'));
    assert.deepEqual(groups.map((g) => g.getAttribute('aria-label')),
      ['العمل اليومي', 'الحسابات والأدوات', 'الإدارة'],
      'collapsed rail keeps the same group order and labels for AT');
  });

  it('collapsed tooltip re-anchors on scroll/resize instead of detaching', async () => {
    window.localStorage.setItem('gowa-lite:nav-rail-expanded', '0');
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)}), '/chats'));
    const link = linkByLabel('المحادثات');
    assert.ok(link, 'chats link renders');
    let top = 100;
    link.getBoundingClientRect = () => ({
      top, bottom: top + 44, height: 44, left: 0, right: 44, width: 44, x: 0, y: top,
      toJSON: () => ({}),
    }) as DOMRect;
    await act(async () => {
      link.dispatchEvent(new window.MouseEvent('mouseover', {bubbles: true}));
    });
    const tooltip = link.querySelector('[data-testid="nav-tooltip"]') as HTMLElement;
    assert.ok(tooltip, 'tooltip renders');
    assert.equal(tooltip.style.top, '122px', 'tooltip anchored to the hovered item');
    // The nav column scrolls under the pointer: the item moves, the
    // fixed tooltip must follow it, not stay at the stale anchor.
    top = 200;
    await act(async () => {
      link.closest('nav')?.dispatchEvent(new window.Event('scroll'));
      window.dispatchEvent(new window.Event('resize'));
    });
    assert.equal(tooltip.style.top, '222px', 'tooltip re-anchors after scroll/resize');
  });

  it('drawer trap wraps both ends, recaptures escaped focus, locks body scroll', async () => {
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})));
    const menuButton = document.querySelector('button[aria-label="فتح القائمة"]') as HTMLButtonElement;
    await act(async () => { menuButton.click(); });
    const drawer = document.querySelector('#mobile-nav-drawer') as HTMLElement;
    assert.ok(drawer, 'drawer opens');
    assert.equal(document.body.style.overflow, 'hidden', 'body scroll locked while open');
    const focusable = Array.from(
      drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'),
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    await act(async () => { first.focus(); });
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown',
        {key: 'Tab', shiftKey: true, bubbles: true, cancelable: true}));
    });
    assert.equal(document.activeElement, last, 'Shift+Tab from first wraps to last');
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown',
        {key: 'Tab', bubbles: true, cancelable: true}));
    });
    assert.equal(document.activeElement, first, 'Tab from last wraps to first');
    // Focus lost to <body> (focused node unmounted by a content
    // change): the next Tab must be recaptured, not escape behind
    // the modal.
    await act(async () => { (document.activeElement as HTMLElement).blur(); });
    assert.equal(document.activeElement, document.body);
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown',
        {key: 'Tab', bubbles: true, cancelable: true}));
    });
    assert.equal(document.activeElement, first, 'Tab from body is recaptured into the drawer');
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    });
    assert.ok(!document.querySelector('#mobile-nav-drawer'), 'Escape closes');
    assert.equal(document.body.style.overflow, '', 'body scroll restored on close');
    assert.equal(document.activeElement, menuButton, 'focus returns to the menu button');
  });

  it('drawer closes when the viewport grows past md, focus lands on main', async () => {
    type Listener = (event: {matches: boolean}) => void;
    const queries = new Map<string, {matches: boolean; listeners: Set<Listener>}>();
    const original = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => {
        if (!queries.has(query)) {
          queries.set(query, {matches: query.includes('1024'), listeners: new Set()});
        }
        const entry = queries.get(query)!;
        return {
          media: query,
          get matches() { return entry.matches; },
          addEventListener: (_: string, fn: Listener) => entry.listeners.add(fn),
          removeEventListener: (_: string, fn: Listener) => entry.listeners.delete(fn),
        };
      },
    });
    try {
      await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})));
      const menuButton = document.querySelector('button[aria-label="فتح القائمة"]') as HTMLButtonElement;
      await act(async () => { menuButton.click(); });
      assert.ok(document.querySelector('#mobile-nav-drawer'), 'drawer opens below md');
      const md = queries.get('(min-width: 768px)');
      assert.ok(md, 'drawer watches the md breakpoint');
      await act(async () => {
        md.matches = true;
        for (const fn of md.listeners) fn({matches: true});
      });
      assert.ok(!document.querySelector('#mobile-nav-drawer'),
        'growing past md closes the drawer instead of leaving a hidden modal trapping Tab');
      assert.equal(document.body.style.overflow, '', 'body scroll restored');
      assert.equal(document.activeElement, document.querySelector('main'),
        'focus lands on main, not the now-hidden menu button');
    } finally {
      Object.defineProperty(window, 'matchMedia', {configurable: true, value: original});
    }
  });
});

describe('workspace tab bar wraps (Instinct #117 follow-up)', () => {
  it('tabs wrap with tab semantics and arrow-key navigation', async () => {
    const noop = () => {};
    await render(el(AccountWorkspacePanel, {
      device, onBack: noop, onLoginQr: noop, onLoginCode: noop,
      onEditAlias: noop, onDeleted: noop,
    }), '/accounts');
    const tablist = document.querySelector('[role="tablist"]');
    assert.ok(tablist, 'tablist renders');
    assert.ok(tablist.className.includes('flex-wrap'), 'tab strip wraps');
    assert.ok(!tablist.className.includes('overflow-x-auto'), 'no horizontal scroll strip');
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    assert.equal(tabs.length, 6, 'all six workspace tabs render for the admin');
    for (const tab of tabs) {
      assert.ok(tab.className.includes('flex-[1_1_auto]'), 'tab grows to fill its row');
      assert.ok(!tab.className.includes('shrink-0'), 'tab is not a fixed-width strip item');
      assert.ok(tab.className.includes('focus-visible:'), 'tab focus is visible');
    }
    const panel = document.querySelector('[role="tabpanel"]');
    assert.ok(panel, 'active panel is a tabpanel');
    for (const tab of tabs) {
      assert.ok(tab.id, 'every tab has an id');
      assert.equal(tab.getAttribute('aria-controls'), panel.id,
        'every tab controls the rendered panel (no dangling reference)');
    }
    const active = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
    assert.equal(panel.getAttribute('aria-labelledby'), active?.id,
      'panel is labelled by the selected tab');
    assert.ok(active, 'one tab is selected');
    assert.equal(active.tabIndex, 0, 'selected tab is in the tab order');
    assert.ok(tabs.filter((tab) => tab !== active).every((tab) => tab.tabIndex === -1),
      'roving tabindex on the rest');
    // RTL: ArrowLeft moves to the next tab and selects it.
    await act(async () => { active.focus(); });
    await act(async () => {
      active.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true}));
    });
    const nextActive = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
    assert.ok(nextActive && nextActive !== active, 'arrow key selects the adjacent tab');
    assert.equal(document.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby'),
      nextActive.id, 'panel label follows the selected tab');
    // Back to the connection tab so the profile panel (and its
    // privacy query) unmounts before the test ends.
    await act(async () => { tabs[0].click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  });
});
