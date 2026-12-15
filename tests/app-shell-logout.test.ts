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
 * One account entry point (owner 2026-12-15): the username/avatar row
 * opens the account menu, and theme / change-password / logout live
 * only inside it. No standalone logout button in the rail, drawer,
 * mobile header, or platform-admin page.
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

describe('unified account menu in the app shell', () => {
  it('has no standalone logout button; logout lives once in the account menu', async () => {
    await render('/dashboard');
    assert.equal(document.querySelector('[data-testid="rail-logout"]'), null);
    assert.equal(document.querySelector('[data-testid="drawer-logout"]'), null);
    const accountButtons = [...document.querySelectorAll('button[aria-label="قائمة الحساب"]')];
    assert.ok(accountButtons.length >= 1, 'username/avatar account entry renders');
    await act(async () => { (accountButtons[0] as HTMLButtonElement).click(); });
    const menus = document.querySelectorAll('[role="menu"]');
    assert.equal(menus.length, 1, 'exactly one account menu opens');
    const items = [...menus[0].querySelectorAll('[role="menuitem"]')].map((i) => i.textContent?.trim());
    assert.equal(items.filter((i) => i?.includes('تسجيل الخروج')).length, 1, 'one logout entry');
    assert.equal(items.filter((i) => i?.includes('تغيير كلمة المرور')).length, 1, 'one change-password entry');
  });

  it('mobile drawer uses the same username account menu, no duplicate buttons', async () => {
    await render('/dashboard');
    const menuButton = document.querySelector('button[aria-label="فتح القائمة"]');
    assert.ok(menuButton instanceof HTMLButtonElement);
    await act(async () => { menuButton.click(); });
    assert.equal(document.querySelector('[data-testid="drawer-logout"]'), null);
    const drawer = document.querySelector('#mobile-nav-drawer');
    assert.ok(drawer, 'drawer renders');
    const account = drawer.querySelector('button[aria-label="قائمة الحساب"]');
    assert.ok(account instanceof HTMLButtonElement, 'drawer username opens account menu');
    assert.ok((account.textContent ?? '').includes('Shop Admin'));
    const logoutButtons = [...drawer.querySelectorAll('button')].filter((b) => (b.textContent ?? '').includes('تسجيل الخروج'));
    assert.equal(logoutButtons.length, 0, 'no logout button before opening the menu');
    await act(async () => { account.click(); });
    const items = [...drawer.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent?.trim());
    assert.equal(items.filter((i) => i?.includes('تسجيل الخروج')).length, 1);
  });
});
