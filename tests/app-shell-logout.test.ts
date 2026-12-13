import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {AppShell} from '../src/components/layout/app-shell.tsx';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * A visible sign-out control on every shell screen.
 *
 * The logout used to live only inside the avatar dropdown, so on desktop
 * (dashboard, chats, groups, accounts, users, roles, settings, …) there was
 * no logout button to press — the platform-admin page already got its own
 * one for the same reason (the avatar menu is easy to miss).
 *
 * No JSX here: tsx does not parse JSX in .ts test files, and the `npm
 * test` glob only matches `*.test.ts`.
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
    'settings:read', 'settings:write',
    'users:read', 'users:write', 'roles:read', 'roles:write',
  ],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'dark',
  language: 'ar',
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function makeClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: Infinity}},
  });
  client.setQueryData(['gowa-connections'], []);
  client.setQueryData(['devices', ''], []);
  client.setQueryData(['canned-responses'], []);
  return client;
}

async function render(initialPath = '/dashboard') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      el(
        MemoryRouter,
        {initialEntries: [initialPath]},
        el(
          QueryClientProvider,
          {client: makeClient()},
          el(Routes, null, el(Route, {path: '*', element: el(AppShell)})),
        ),
      ),
    );
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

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
  window.localStorage.clear();
});

describe('visible sign-out control in the app shell', () => {
  it('shows a logout button on the desktop rail without opening any menu', async () => {
    await render('/dashboard');
    const railLogout = document.querySelector('[data-testid="rail-logout"]');
    assert.ok(railLogout instanceof HTMLButtonElement, 'the rail carries a logout button');
    assert.equal(railLogout.getAttribute('aria-label'), 'تسجيل الخروج');
    assert.ok(
      (railLogout.textContent ?? '').includes('تسجيل الخروج'),
      'the expanded rail shows the logout label',
    );
    // The avatar dropdown keeps its own entry, but the button must exist
    // before any menu is opened — that is the whole point of the fix.
    assert.equal(document.querySelectorAll('[role="menu"]').length, 0, 'no menu is open');
    assert.ok(
      railLogout.closest('[role="menu"]') === null,
      'the logout button is not buried in the avatar menu',
    );
  });

  it('keeps the logout control reachable in the collapsed rail', async () => {
    window.localStorage.setItem('gowa-lite:nav-rail-expanded', '0');
    await render('/dashboard');
    const railLogout = document.querySelector('[data-testid="rail-logout"]');
    assert.ok(railLogout instanceof HTMLButtonElement, 'the collapsed rail keeps the logout button');
    assert.equal(railLogout.getAttribute('aria-label'), 'تسجيل الخروج');
    assert.equal(railLogout.getAttribute('title'), 'تسجيل الخروج');
  });

  it('shows a logout button inside the mobile drawer', async () => {
    await render('/dashboard');
    const menuButton = document.querySelector('button[aria-label="فتح القائمة"]');
    assert.ok(menuButton instanceof HTMLButtonElement, 'mobile menu button renders');
    await act(async () => { menuButton.click(); });
    const drawerLogout = document.querySelector('[data-testid="drawer-logout"]');
    assert.ok(drawerLogout instanceof HTMLButtonElement, 'the drawer carries a logout button');
    assert.ok(
      (drawerLogout.textContent ?? '').includes('تسجيل الخروج'),
      'the drawer logout shows its label',
    );
  });

  it('keeps the sign-out control on screen in a short window', async () => {
    await render('/dashboard');
    const railLogout = document.querySelector('[data-testid="rail-logout"]');
    assert.ok(railLogout instanceof HTMLButtonElement, 'the rail carries a logout button');
    // The rail is a flex column: the page list scrolls, the utility group
    // (with the sign-out button) stays pinned at the bottom — otherwise the
    // button is pushed below the fold on a short window.
    const bottomGroup = railLogout.parentElement;
    assert.ok(bottomGroup?.className.includes('shrink-0'), 'the utility group does not shrink');
    const topGroup = bottomGroup?.previousElementSibling;
    assert.ok(
      topGroup?.className.includes('overflow-y-auto'),
      'the page list scrolls instead of pushing the utility group out',
    );
  });
});
