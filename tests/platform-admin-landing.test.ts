import './misc-unavailable-dom.ts';
import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {Toaster} from 'sonner';
import LoginPage from '../src/pages/login.tsx';
import PlatformAdminPage from '../src/pages/platform-admin.tsx';
import SetupPage from '../src/pages/setup.tsx';
import type {User} from '../src/api/types.ts';
import {arabicTranslations} from '../src/lib/i18n.ts';
import {
  firstAllowedRoute,
  hasUserAnyPermission,
  hasUserPermission,
  isPlatformAdmin,
  landingRoute,
  useAuthStore,
} from '../src/stores/auth.ts';

/**
 * PR24 (gowa-unified spec D23, R-L1–R-L6) — super-admin first-run
 * landing. The platform super-admin (tenant_id: null in the
 * setup/login/status user) must land in the platform admin area
 * (tenants/plans, /admin), never on tenant screens whose gated
 * endpoints 403 by R20 design. Tenant users keep landing on /chats.
 * R-L6: after Setup success the success toast and a tenant
 * dashboard-numbers load error must never appear together — the
 * admin landing fires no analytics request at all.
 *
 * Rendered with React 19 + jsdom; API calls hit a tiny local server
 * that records method+path+body (same pattern as
 * misc-unavailable.test.ts). The /api/admin shapes below are the raw
 * (non-enveloped) gowa-unified responses, verified live.
 */

const platformAdmin: User = {
  id: 1,
  tenant_id: null,
  username: 'platform',
  display_name: 'Platform Admin',
  role: 'admin',
  role_id: 1,
  role_slug: 'super_admin',
  role_name: 'مسؤول المنصة',
  // The real super-admin session carries every tenant key; R20 still
  // denies it at the tenant gates, so the UI must not offer them.
  permissions: ['analytics:read', 'chats:read', 'settings:read', 'users:read'],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'dark',
  language: 'ar',
};

const tenantAdmin: User = {
  ...platformAdmin,
  id: 2,
  tenant_id: 'tnt_fake',
  username: 'shop-admin',
  display_name: 'Shop Admin',
  role_slug: 'admin',
  role_name: 'مسؤول النظام',
};

const standaloneAdmin: User = {...tenantAdmin, tenant_id: undefined};

let root: Root | null = null;
let queryClient: QueryClient | null = null;
let container: HTMLDivElement | null = null;

function flushTimers() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function waitFor(fn: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await flushTimers();
    if (fn()) return;
  }
  assert.ok(fn(), `timed out waiting for: ${label}`);
}

function pageText(): string {
  return document.body.textContent ?? '';
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', {bubbles: true}));
  });
}

function submitForm() {
  const form = document.querySelector('form');
  assert.ok(form, 'form renders');
  act(() => {
    form!.dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
  });
}

describe('PR24 platform-admin scope helpers (D23)', () => {
  it('tenant_id null is the platform scope signal; a tenant id or a missing field is not', () => {
    assert.equal(isPlatformAdmin(platformAdmin), true);
    assert.equal(isPlatformAdmin(tenantAdmin), false);
    // Standalone Lite users carry no tenant_id at all — they are not
    // platform admins and must keep the tenant UI.
    assert.equal(isPlatformAdmin(standaloneAdmin), false);
    assert.equal(isPlatformAdmin(null), false);
    assert.equal(isPlatformAdmin(undefined), false);
  });

  it('setup/login landing: platform admin to /admin, tenant user to /chats', () => {
    assert.equal(landingRoute(platformAdmin), '/admin');
    assert.equal(landingRoute(tenantAdmin), '/chats');
    assert.equal(landingRoute(standaloneAdmin), '/chats');
  });

  it('refresh / direct link / root: platform admin defaults to /admin, tenant admin to their dashboard', () => {
    assert.equal(firstAllowedRoute(platformAdmin), '/admin');
    assert.equal(firstAllowedRoute(tenantAdmin), '/dashboard');
  });

  it('platform admin is offered no tenant permission (nav + shell queries stay off)', () => {
    for (const key of ['analytics:read', 'chats:read', 'groups:read', 'settings:read', 'users:read']) {
      assert.equal(hasUserPermission(platformAdmin, key), false, key);
    }
    assert.equal(hasUserAnyPermission(platformAdmin, ['chats:read', 'groups:read']), false);
    assert.equal(hasUserPermission(tenantAdmin, 'analytics:read'), true);
    assert.equal(hasUserPermission(standaloneAdmin, 'analytics:read'), true);
  });

  it('labels distinguish مسؤول المنصة from مسؤول العميل', () => {
    assert.equal(arabicTranslations.nav.platformAdminRole, 'مسؤول المنصة');
    assert.equal(arabicTranslations.nav.tenantAdminRole, 'مسؤول العميل');
    assert.equal(arabicTranslations.nav.platformAdmin, 'إدارة المنصة');
  });
});

describe('PR24 platform-admin landing flows (D23 R-L6)', () => {
  let httpServer: Server;
  let httpMod: typeof import('../src/lib/http.ts');
  let originalBaseURL: string | undefined;
  let requests: Array<{method: string; path: string; body: Record<string, unknown> | null}>;
  let loginUser: User;

  const plan = {
    id: 'plan_fake',
    name: 'Starter',
    max_devices: 2,
    max_users: 5,
    storage_quota_bytes: 1073741824,
    disk_quota_bytes: 536870912,
    duration_days: 30,
    created_at: '',
    updated_at: '',
  };
  const tenant = {
    id: 'tnt_fake',
    name: 'Fake Shop Co',
    plan_id: 'plan_fake',
    expires_at: null,
    created_at: '',
    updated_at: '',
  };

  before(async () => {
    httpMod = await import('../src/lib/http.ts');
    originalBaseURL = httpMod.http.defaults.baseURL;
    httpServer = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        let body: Record<string, unknown> | null = null;
        const raw = Buffer.concat(chunks).toString();
        if (raw) {
          try { body = JSON.parse(raw); } catch { body = null; }
        }
        requests.push({method: req.method || '', path: url.pathname, body});
        const send = (status: number, payload: unknown) => {
          res.writeHead(status, {'Content-Type': 'application/json'});
          res.end(JSON.stringify(payload));
        };
        if (url.pathname === '/api/auth/setup') {
          send(201, {code: 'SUCCESS', message: 'super-admin created', results: {token: 'tok', user: platformAdmin}});
          return;
        }
        if (url.pathname === '/api/auth/login') {
          send(200, {code: 'SUCCESS', message: 'logged in', results: {token: 'tok', user: loginUser}});
          return;
        }
        if (url.pathname === '/api/auth/status') {
          send(200, {code: 'SUCCESS', message: 'ok', results: {gowaConfigured: true}});
          return;
        }
        // Raw, non-enveloped /api/admin shapes (gowa-unified PR2).
        if (url.pathname === '/api/admin/plans' && req.method === 'GET') {
          send(200, {plans: [plan]});
          return;
        }
        if (url.pathname === '/api/admin/tenants' && req.method === 'GET') {
          send(200, {tenants: [tenant]});
          return;
        }
        if (url.pathname === `/api/admin/plans/${plan.id}` && req.method === 'PUT') {
          send(200, {...plan, ...body});
          return;
        }
        if (url.pathname.startsWith('/api/analytics/')) {
          // R20: the real server 403s the super-admin here.
          send(403, {code: 'FORBIDDEN', message: 'you do not have permission to perform this action'});
          return;
        }
        send(404, {code: 'NOT_FOUND', message: 'no mock route'});
      });
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const port = (httpServer.address() as AddressInfo).port;
        httpMod.http.defaults.baseURL = `http://127.0.0.1:${port}/api`;
        resolve();
      });
    });
  });

  after(async () => {
    httpMod.http.defaults.baseURL = originalBaseURL;
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  });

  beforeEach(() => {
    requests = [];
    loginUser = platformAdmin;
    useAuthStore.setState({status: 'unauthenticated', token: null, user: null, language: 'ar'});
  });

  afterEach(async () => {
    queryClient?.clear();
    queryClient = null;
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    useAuthStore.setState({status: 'booting', token: null, user: null});
  });

  async function renderRoutes(initialPath: string) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    await act(async () => {
      root!.render(
        el(
          QueryClientProvider,
          {client: queryClient!},
          el(
            MemoryRouter,
            {initialEntries: [initialPath]},
            el(Toaster, null),
            el(
              Routes,
              null,
              el(Route, {path: '/setup', element: el(SetupPage, null)}),
              el(Route, {path: '/login', element: el(LoginPage, null)}),
              el(Route, {path: '/admin', element: el(PlatformAdminPage, null)}),
              el(Route, {path: '/chats', element: el('div', null, 'CHATS-MARKER')}),
              el(Route, {path: '/dashboard', element: el('div', null, 'DASHBOARD-MARKER')}),
            ),
          ),
        ),
      );
    });
    await flushTimers();
  }

  it('R-L6: Setup success lands in the admin area, success shown with NO dashboard error/request', async () => {
    await renderRoutes('/setup');
    setInputValue(document.querySelector<HTMLInputElement>('#setup-display-name')!, 'Platform Admin');
    setInputValue(document.querySelector<HTMLInputElement>('#setup-username')!, 'platform');
    setInputValue(document.querySelector<HTMLInputElement>('#setup-password')!, 'password123');
    setInputValue(document.querySelector<HTMLInputElement>('#setup-confirm')!, 'password123');
    submitForm();
    await waitFor(() => pageText().includes('إدارة المنصة'), 'admin area renders after setup');
    await flushTimers();
    await flushTimers();
    assert.ok(
      pageText().includes(arabicTranslations.setup.successToast),
      'setup success message is shown',
    );
    assert.ok(!pageText().includes('تعذّر تحميل أرقام اللوحة'), 'no dashboard-numbers load error beside it');
    assert.ok(!pageText().includes('CHATS-MARKER'), 'not sent to tenant chats');
    assert.ok(
      !requests.some((r) => r.path.startsWith('/api/analytics/')),
      `no tenant analytics request fired: ${JSON.stringify(requests)}`,
    );
    assert.ok(
      requests.some((r) => r.path === '/api/admin/tenants') &&
        requests.some((r) => r.path === '/api/admin/plans'),
      'admin area loads tenants + plans from /api/admin',
    );
  });

  it('login: platform admin to /admin, tenant admin to /chats', async () => {
    await renderRoutes('/login');
    setInputValue(document.querySelector<HTMLInputElement>('#login-username')!, 'platform');
    setInputValue(document.querySelector<HTMLInputElement>('#login-password')!, 'password123');
    submitForm();
    await waitFor(() => pageText().includes('إدارة المنصة'), 'platform admin lands in admin area');
    assert.ok(!requests.some((r) => r.path.startsWith('/api/analytics/')), 'no analytics request');
  });

  it('login: tenant admin still lands on /chats', async () => {
    loginUser = tenantAdmin;
    await renderRoutes('/login');
    setInputValue(document.querySelector<HTMLInputElement>('#login-username')!, 'shop-admin');
    setInputValue(document.querySelector<HTMLInputElement>('#login-password')!, 'password123');
    submitForm();
    await waitFor(() => pageText().includes('CHATS-MARKER'), 'tenant admin lands on chats');
    assert.ok(!requests.some((r) => r.path.startsWith('/api/admin/')), 'no platform request');
  });

  it('admin area lists tenants and plans; editing a plan sends disk_quota_bytes back unchanged', async () => {
    useAuthStore.setState({status: 'authenticated', token: 'tok', user: platformAdmin, language: 'ar'});
    await renderRoutes('/admin');
    await waitFor(() => pageText().includes('Fake Shop Co'), 'tenant listed');
    assert.ok(pageText().includes('Starter'), 'plan listed');
    assert.ok(pageText().includes('مسؤول المنصة'), 'platform-admin label shown');

    const editBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      (b.getAttribute('aria-label') ?? '').includes('Starter'),
    );
    assert.ok(editBtn, 'plan edit button renders');
    act(() => editBtn!.click());
    await flushTimers();
    const nameInput = document.querySelector<HTMLInputElement>('#plan-name');
    assert.ok(nameInput, 'plan form opens');
    setInputValue(nameInput!, 'Starter Plus');
    submitForm();
    await waitFor(
      () => requests.some((r) => r.method === 'PUT' && r.path === `/api/admin/plans/${plan.id}`),
      'plan update sent',
    );
    const put = requests.find((r) => r.method === 'PUT' && r.path === `/api/admin/plans/${plan.id}`)!;
    // Plan update is full-replace server-side: omitting
    // disk_quota_bytes would reset it to unlimited (0).
    assert.equal(put.body?.disk_quota_bytes, plan.disk_quota_bytes);
    assert.equal(put.body?.storage_quota_bytes, plan.storage_quota_bytes);
    assert.equal(put.body?.name, 'Starter Plus');
  });
});
