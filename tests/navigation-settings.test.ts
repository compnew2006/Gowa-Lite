import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {AppShell} from '../src/components/layout/app-shell.tsx';
import SettingsPage from '../src/pages/settings.tsx';
import {readNavRailExpanded} from '../src/lib/nav-rail.ts';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * PR25 (D26, UI item 4): navigation labels + settings by task.
 * Tenant admin finds add-account / add-canned-reply from clear labelled
 * paths; the open settings section lives in the URL (back/refresh keep
 * it); nav is usable by touch + keyboard with a clear focus indicator.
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
  client.setQueryData(['devices', ''], [{
    id: 'dev-fake-1', phone_number: '966500000001', display_name: 'Fake Shop',
    resolved_name: 'متجر وهمي', state: 'disconnected', jid: '', created_at: '',
  }]);
  client.setQueryData(['canned-responses'], []);
  client.setQueryData(['inbox-policy'], {unassigned_reply_policy: 'auto_claim', closed_reply_policy: 'block'});
  client.setQueryData(['account-business-hours', '', 'dev-fake-1'], {
    enabled: false, utc_offset_min: 180, windows: [], away_messages: [''],
    min_delay_min: 2, max_delay_min: 5,
  });
  return client;
}

async function render(element: React.ReactElement, initialPath = '/settings') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el(MemoryRouter, {initialEntries: [initialPath]},
      el(QueryClientProvider, {client: makeClient()}, element)));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

function bodyText(): string { return document.body.textContent ?? ''; }
function links(): HTMLAnchorElement[] { return Array.from(document.querySelectorAll('a')); }
function linkByText(text: string): HTMLAnchorElement | undefined {
  return links().find((a) => (a.textContent ?? '').trim() === text);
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

describe('PR25 navigation labels (D26)', () => {
  it('rail defaults to expanded with Arabic page names on wide screens', async () => {
    assert.equal(readNavRailExpanded({getItem: () => null, setItem: () => {}, removeItem: () => {}}), true,
      'no stored choice -> expanded (labels visible, no icon guessing)');
    assert.equal(readNavRailExpanded({getItem: () => '0', setItem: () => {}, removeItem: () => {}}), false,
      'stored collapsed choice is respected');
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})), '/dashboard');
    const aside = document.querySelector('aside[aria-label="التنقل الرئيسي"]');
    assert.ok(aside, 'desktop rail renders');
    assert.ok(aside.className.includes('w-60'), `rail starts expanded, got: ${aside.className}`);
    const accounts = linkByText('الحسابات');
    assert.ok(accounts, 'add-account path is a labelled nav item');
    assert.equal(accounts.getAttribute('href'), '/accounts');
    const current = document.querySelector('aside a[aria-current="page"]');
    assert.ok(current, 'current item is marked');
    assert.equal((current.textContent ?? '').trim(), 'لوحة التحكم', 'current item name is visible');
    assert.ok(current.className.includes('font-semibold'), 'current item is visually clear');
    assert.ok(accounts.className.includes('focus-visible:'), 'nav link has a clear focus indicator');
  });

  it('collapsed rail shows the name on hover and on keyboard focus', async () => {
    window.localStorage.setItem('gowa-lite:nav-rail-expanded', '0');
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})), '/dashboard');
    const accounts = links().find((a) => a.getAttribute('aria-label') === 'الحسابات');
    assert.ok(accounts, 'collapsed accounts link renders');
    const tooltip = accounts.querySelector('[data-testid="nav-tooltip"]');
    assert.ok(tooltip, 'collapsed link carries a name tooltip');
    assert.equal((tooltip.textContent ?? '').trim(), 'الحسابات');
    assert.ok(tooltip.className.includes('group-hover:'), 'tooltip shows on hover');
    assert.ok(tooltip.className.includes('group-focus-visible:'), 'tooltip shows on focus');
  });

  it('mobile menu is openable, labelled, and closes with Escape', async () => {
    await render(el(Routes, null, el(Route, {path: '*', element: el(AppShell)})), '/dashboard');
    const menuButton = document.querySelector('button[aria-label="فتح القائمة"]') as HTMLButtonElement | null;
    assert.ok(menuButton, 'mobile menu button renders');
    assert.equal(menuButton.getAttribute('aria-expanded'), 'false');
    await act(async () => { menuButton.click(); });
    assert.equal(menuButton.getAttribute('aria-expanded'), 'true');
    assert.ok(linkByText('الحسابات'), 'drawer lists labelled pages');
    assert.ok(linkByText('الإعدادات'), 'drawer lists settings');
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    });
    assert.equal(menuButton.getAttribute('aria-expanded'), 'false', 'Escape closes the drawer');
  });
});

describe('PR25 settings by task (D26)', () => {
  it('servers section: task tabs in order, no canned/policy inside', async () => {
    await render(el(SettingsPage, {section: 'servers'}), '/settings');
    const tabs = links().filter((a) => (a.getAttribute('href') ?? '').startsWith('/settings'));
    assert.deepEqual(
      tabs.map((a) => [(a.textContent ?? '').trim(), a.getAttribute('href')]),
      [
        ['اتصالات الخوادم', '/settings'],
        ['الردود الجاهزة', '/settings/canned'],
        ['ساعات العمل والرد التلقائي', '/settings/business-hours'],
        ['الصندوق', '/settings/inbox'],
        ['الفريق والصلاحيات', '/settings/users'],
        ['الأدوار والصلاحيات', '/settings/roles'],
      ],
      'sections are arranged by task, canned + inbox out of the connection tab',
    );
    assert.equal(document.querySelector('h1')?.textContent?.trim(), 'اتصالات الخوادم');
    assert.ok(!bodyText().includes('إضافة رد جاهز'), 'canned form is not inside servers');
    assert.ok(!bodyText().includes('سياسة الصندوق ودورة حياة المحادثات'), 'inbox policy is not inside servers');
    const wrap = document.querySelector('[data-testid="settings-section"]');
    assert.ok(wrap, 'settings section wrapper renders');
    assert.ok(wrap.className.includes('mx-auto') && wrap.className.includes('max-w-3xl'),
      'settings area is centred on desktop, one column on mobile');
  });

  it('canned section is its own screen with a clear add path', async () => {
    await render(el(SettingsPage, {section: 'canned'}), '/settings/canned');
    assert.equal(document.querySelector('h1')?.textContent?.trim(), 'الردود الجاهزة');
    const add = Array.from(document.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('إضافة رد جاهز'));
    assert.ok(add, 'add-canned-reply button is clearly named');
    assert.ok(!bodyText().includes('اتصالات خادم gowa'), 'connections form is not on the canned screen');
    const tab = linkByText('الردود الجاهزة');
    assert.equal(tab?.getAttribute('aria-current'), 'page', 'open section is marked (URL keeps it on back/refresh)');
  });

  it('inbox section holds the inbox policy only', async () => {
    await render(el(SettingsPage, {section: 'inbox'}), '/settings/inbox');
    assert.equal(document.querySelector('h1')?.textContent?.trim(), 'الصندوق');
    assert.ok(bodyText().includes('سياسة الصندوق ودورة حياة المحادثات'), 'policy form renders');
    assert.ok(!bodyText().includes('إضافة رد جاهز'), 'canned form is not on the inbox screen');
  });

  it('business-hours section picks an account and shows its panel', async () => {
    await render(el(SettingsPage, {section: 'business-hours'}), '/settings/business-hours');
    assert.equal(document.querySelector('h1')?.textContent?.trim(), 'ساعات العمل والرد التلقائي');
    const select = document.querySelector('select[data-testid="business-hours-account"]') as HTMLSelectElement | null;
    assert.ok(select, 'account picker renders (hours are per account)');
    assert.ok((select.textContent ?? '').includes('متجر وهمي'), 'fake account is offered');
    assert.ok(bodyText().includes('تفعيل الرد التلقائي خارج مواعيد العمل'), 'hours panel renders for the account');
  });

  it('sections stay gated by existing permissions (no widening)', async () => {
    useAuthStore.setState({
      user: {...tenantAdmin, role: 'agent', role_slug: 'agent', permissions: ['settings:read']},
    });
    await render(el(SettingsPage, {section: 'servers'}), '/settings');
    const labels = links().map((a) => (a.textContent ?? '').trim());
    assert.ok(labels.includes('اتصالات الخوادم'));
    assert.ok(!labels.includes('ساعات العمل والرد التلقائي'), 'hours tab needs accounts:write');
    assert.ok(!labels.includes('الفريق والصلاحيات'), 'team tab needs users permission');
    assert.ok(!labels.includes('الأدوار والصلاحيات'), 'roles tab needs roles permission');
  });
});
