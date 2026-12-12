import './phase3-notes-accounts-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import RolesPage from '../src/pages/roles.tsx';
import UsersPage from '../src/pages/users.tsx';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * PR27 (D28, UI item 6): users table + roles screen.
 * - User actions are named visible buttons («تعديل المستخدم»,
 *   «حسابات واتساب المسموحة», «حذف المستخدم»), not icon-only.
 * - Delete confirmation names the user AND the username.
 * - System roles are labelled «دور نظامي • للقراءة فقط» with
 *   «نسخ لدور مخصص» as the clear action; the editor stays read-only.
 * - Leaving the role editor (in-app link) with unsaved changes warns.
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
    'users:read', 'users:write', 'users:delete',
    'roles:read', 'roles:write', 'roles:delete',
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
    role: 'agent', role_id: 3, role_slug: 'agent', role_name: 'Agent',
  },
];

const roles = [
  {
    id: 1, slug: 'admin', name: 'Admin', description: 'full', is_system: true,
    is_default: false, permissions: ['chats:read', 'users:write'], user_count: 1,
    created_at: '', updated_at: '',
  },
  {
    id: 2, slug: 'support-lead', name: 'مشرف دعم', description: '', is_system: false,
    is_default: false, permissions: ['chats:read'], user_count: 0,
    created_at: '', updated_at: '',
  },
];

const permissionGroups = [
  {
    resource: 'chats',
    permissions: [{key: 'chats:read'}, {key: 'chats:write'}],
  },
  {
    resource: 'users',
    permissions: [{key: 'users:write'}],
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
  client.setQueryData(['roles'], roles);
  client.setQueryData(['permissions-catalog'], permissionGroups);
  client.setQueryData(['unified-accounts-assign'], {accounts: [], gowa_reachable: true});
  clients.push(client);
  return client;
}

async function render(element: React.ReactElement, initialPath = '/settings/users') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el(MemoryRouter, {initialEntries: [initialPath]},
      el(QueryClientProvider, {client: makeClient()}, element)));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

async function click(target: Element) {
  await act(async () => {
    target.dispatchEvent(new window.MouseEvent('click', {bubbles: true, cancelable: true}));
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

describe('PR27 D28: named user actions', () => {
  it('actions are visible named buttons, not icon-only', async () => {
    await render(el(UsersPage));
    const buttons = Array.from(document.querySelectorAll('button'));
    for (const label of ['تعديل المستخدم', 'حسابات واتساب المسموحة', 'حذف المستخدم']) {
      const btn = buttons.find((b) => (b.textContent ?? '').includes(label));
      assert.ok(btn, `a button with visible «${label}» text exists`);
    }
  });

  it('delete confirmation includes the username', async () => {
    await render(el(UsersPage));
    const del = Array.from(document.querySelectorAll('button'))
      .find((b) => (b.getAttribute('aria-label') ?? '').startsWith('حذف المستخدم')
        && (b.getAttribute('aria-label') ?? '').includes('سارة أحمد'));
    assert.ok(del, 'named delete action for سارة أحمد exists');
    await click(del);
    const text = document.body.textContent ?? '';
    assert.ok(text.includes('سارة أحمد'), 'confirmation shows the display name');
    assert.ok(text.includes('sara.ahmed'), 'confirmation shows the username');
  });
});

describe('PR27 D28: system roles read-only + copy', () => {
  it('system role is labelled read-only with a copy-to-custom action, editor disabled', async () => {
    await render(el(RolesPage), '/settings/roles');
    const text = document.body.textContent ?? '';
    assert.ok(text.includes('دور نظامي • للقراءة فقط'), 'system role label is explicit');
    const copy = Array.from(document.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('نسخ لدور مخصص'));
    assert.ok(copy, '«نسخ لدور مخصص» action exists');
    const nameInput = document.querySelector<HTMLInputElement>('#role-editor-name');
    assert.ok(nameInput?.disabled, 'system role name input is disabled');
    // Arabic permission description is prominent, key is secondary.
    assert.ok(text.includes('عرض المحادثات والرسائل'), 'Arabic permission description shown');
    assert.ok(text.includes('chats:read'), 'permission key still shown as secondary detail');
  });

  it('leaving via an in-app link with unsaved changes warns first', async () => {
    await render(el(RolesPage), '/settings/roles');
    // Select the custom role, then dirty it.
    const custom = Array.from(document.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('مشرف دعم'));
    assert.ok(custom, 'custom role listed');
    await click(custom);
    const nameInput = document.querySelector<HTMLInputElement>('#role-editor-name');
    assert.ok(nameInput && !nameInput.disabled, 'custom role is editable');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(nameInput, 'مشرف دعم محدث');
      nameInput.dispatchEvent(new window.Event('input', {bubbles: true}));
    });
    assert.ok((document.body.textContent ?? '').includes('تغييرات غير محفوظة'),
      'unsaved state is visible');
    const teamLink = Array.from(document.querySelectorAll('a'))
      .find((a) => (a.getAttribute('href') ?? '').includes('/settings/users'));
    assert.ok(teamLink, 'settings tab link to users exists');
    await click(teamLink);
    const text = document.body.textContent ?? '';
    assert.ok(text.includes('تجاهل التعديلات'),
      'leaving with unsaved changes opens the discard warning');
  });
});
