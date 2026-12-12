import './phase3-notes-accounts-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import AccountsPage from '../src/pages/accounts.tsx';
import UsersPage from '../src/pages/users.tsx';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * D26 repair (Instinct PR25 evaluation, partial 4/6):
 * 1. Team table needed horizontal scrolling at 390px (356px container
 *    vs 718px AR / 777px EN) — small screens get stacked user cards,
 *    no horizontal scrolling anywhere.
 * 2. Once an account exists, add-account was an icon-only "+" with a
 *    tooltip at 390 and 1280 — it must be a clear labelled button.
 * Written RED before the fix.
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
    'accounts:read', 'accounts:write', 'accounts:assign',
    'settings:read', 'settings:write',
    'users:read', 'users:write', 'users:delete', 'roles:read', 'roles:write',
  ],
  allowed_device_ids: [],
  is_active: true,
  created_at: '2026-12-01T00:00:00Z',
  theme: 'dark',
  language: 'ar',
};

const teamUsers = [
  tenantAdmin,
  {
    ...tenantAdmin, id: 3, username: 'sara.ahmed', display_name: 'سارة أحمد',
    role: 'agent', role_id: 2, role_slug: 'agent', role_name: 'Agent',
  },
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const clients: QueryClient[] = [];
function makeClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: 0}},
  });
  client.setQueryData(['users'], teamUsers);
  client.setQueryData(['users-ratings'], []);
  client.setQueryData(['roles'], [
    {id: 1, slug: 'admin', name: 'Admin', permissions: [], is_system: true, is_default: false},
    {id: 2, slug: 'agent', name: 'Agent', permissions: [], is_system: true, is_default: true},
  ]);
  client.setQueryData(['unified-accounts-assign'], {accounts: [], gowa_reachable: true});
  client.setQueryData(['devices', ''], [{
    id: 'dev-fake-1', phone_number: '966500000001', display_name: 'Fake Shop',
    resolved_name: 'متجر وهمي', state: 'disconnected', jid: '', created_at: '',
  }]);
  clients.push(client);
  return client;
}

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el(MemoryRouter, null,
      el(QueryClientProvider, {client: makeClient()}, element)));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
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
  for (const client of clients.splice(0)) client.clear();
  window.localStorage.clear();
});

describe('D26 repair: team list without horizontal scroll', () => {
  it('small screens get stacked user cards; the wide table is hidden there', async () => {
    await render(el(UsersPage));
    const cards = Array.from(document.querySelectorAll('[data-testid="team-user-card"]'));
    assert.equal(cards.length, teamUsers.length, 'one card per team member on small screens');
    const sara = cards.find((c) => (c.textContent ?? '').includes('سارة أحمد'));
    assert.ok(sara, 'card shows the member name');
    assert.ok((sara.textContent ?? '').includes('sara.ahmed'), 'card shows the username');
    assert.ok(sara.className.includes('lg:hidden'), 'cards only below the wide breakpoint');
    const edit = sara.querySelector('button[aria-label^="تعديل"]');
    assert.ok(edit, 'card keeps the edit action');
    const table = document.querySelector('table');
    assert.ok(table, 'wide table still renders for large screens');
    const wrapper = table.parentElement;
    assert.ok(wrapper?.className.includes('hidden'), 'table wrapper hidden on small screens');
    assert.ok(wrapper?.className.includes('lg:block'), 'table wrapper shown on wide screens');
  });
});

describe('D26 repair: labelled add-account button', () => {
  it('with an existing account, add-account is a visible text button, not icon-only', async () => {
    await render(el(AccountsPage));
    const buttons = Array.from(document.querySelectorAll('button'));
    const add = buttons.find((b) => (b.textContent ?? '').includes('إضافة حساب'));
    assert.ok(add, 'a button with visible «إضافة حساب» text exists while an account exists');
    assert.ok(add.className.includes('focus-visible:'), 'labelled button has a clear focus indicator');
  });
});
