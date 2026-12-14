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
    const active = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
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
    // Back to the connection tab so the profile panel (and its
    // privacy query) unmounts before the test ends.
    await act(async () => { tabs[0].click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  });
});
