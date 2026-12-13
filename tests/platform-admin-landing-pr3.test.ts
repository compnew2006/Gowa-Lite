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
import PlatformAdminPage from '../src/pages/platform-admin.tsx';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Landing PR3 (spec D-L3/D-L4) — super-admin plan display fields +
 * trial settings. Pins: trial snapshot rows hidden from the plan
 * list by default (toggle reveals), plan edit sends display fields
 * explicitly (price in minor units) and never is_trial, trial
 * settings save sends every field, enabled trial with 0 duration
 * cannot save. Mock shapes are the raw /api/admin responses.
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
  permissions: [],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'dark',
  language: 'ar',
};

const plan = {
  id: 'plan_fake',
  name: 'Starter',
  max_devices: 2,
  max_users: 5,
  storage_quota_bytes: 1073741824,
  disk_quota_bytes: 536870912,
  duration_days: 30,
  name_ar: 'الأساسية',
  name_en: 'Starter EN',
  features_ar: 'حسابين واتساب',
  features_en: '2 WhatsApp accounts',
  price_amount: 14900,
  price_currency: 'SAR',
  price_period: 'month',
  visible_on_landing: true,
  sort_order: 1,
  is_trial: false,
  created_at: '',
  updated_at: '',
};

const snapshot = {
  ...plan,
  id: 'plan_trial_fake',
  name: 'Trial plan_trial_fake',
  name_ar: '',
  name_en: '',
  features_ar: '',
  features_en: '',
  price_amount: 0,
  price_currency: '',
  price_period: '',
  visible_on_landing: false,
  sort_order: 0,
  is_trial: true,
};

const trialSettings = {
  enabled: true,
  duration_days: 14,
  max_devices: 1,
  max_users: 3,
  storage_quota_bytes: 1073741824,
  disk_quota_bytes: 536870912,
  updated_at: '',
};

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
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', {bubbles: true}));
  });
}

describe('landing PR3 platform-admin display fields + trial settings', () => {
  let httpServer: Server;
  let httpMod: typeof import('../src/lib/http.ts');
  let originalBaseURL: string | undefined;
  let requests: Array<{method: string; path: string; body: Record<string, unknown> | null}>;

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
        if (url.pathname === '/api/admin/plans' && req.method === 'GET') {
          send(200, {plans: [plan, snapshot]});
          return;
        }
        if (url.pathname === '/api/admin/tenants' && req.method === 'GET') {
          send(200, {tenants: []});
          return;
        }
        if (url.pathname === `/api/admin/plans/${plan.id}` && req.method === 'PUT') {
          send(200, {...plan, ...body});
          return;
        }
        if (url.pathname === '/api/admin/trial-settings' && req.method === 'GET') {
          send(200, trialSettings);
          return;
        }
        if (url.pathname === '/api/admin/trial-settings' && req.method === 'PUT') {
          send(200, {...trialSettings, ...body});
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
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  beforeEach(() => {
    requests = [];
    useAuthStore.setState({
      status: 'authenticated',
      token: 'tok',
      user: platformAdmin,
      language: 'ar',
    });
  });

  afterEach(async () => {
    queryClient?.clear();
    queryClient = null;
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    useAuthStore.setState({status: 'booting', token: null, user: null});
  });

  async function renderAdmin() {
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
            {initialEntries: ['/admin']},
            el(Toaster, null),
            el(Routes, null, el(Route, {path: '/admin', element: el(PlatformAdminPage, null)})),
          ),
        ),
      );
    });
    await waitFor(() => pageText().includes('Starter'), 'plan listed');
    await waitFor(
      () => document.querySelector('#trial-duration-days') !== null,
      'trial settings form renders',
    );
  }

  it('hides trial snapshot rows by default; toggle reveals with badge', async () => {
    await renderAdmin();
    assert.ok(!pageText().includes('Trial plan_trial_fake'), 'snapshot hidden by default');
    assert.ok(pageText().includes('في صفحة الهبوط'), 'visible-on-landing badge shown');
    assert.ok(pageText().includes('149'), 'price shown in major units');

    const toggle = document.querySelector<HTMLButtonElement>('#show-trial-snapshots');
    assert.ok(toggle, 'show-snapshots toggle renders');
    act(() => toggle!.click());
    await flushTimers();
    assert.ok(pageText().includes('Trial plan_trial_fake'), 'snapshot shown after toggle');
    assert.ok(pageText().includes('نسخة تجريبية'), 'trial snapshot badge shown');
  });

  it('plan edit sends display fields (price minor units) and never is_trial', async () => {
    await renderAdmin();
    const editBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      (b.getAttribute('aria-label') ?? '').includes('Starter'),
    );
    assert.ok(editBtn, 'plan edit button renders');
    act(() => editBtn!.click());
    await flushTimers();

    const price = document.querySelector<HTMLInputElement>('#plan-price');
    assert.ok(price, 'price field renders');
    assert.equal(price!.value, '149', 'price seeded in major units');
    setInputValue(price!, '199.50');
    setInputValue(document.querySelector<HTMLInputElement>('#plan-name-ar')!, 'المتقدمة');

    const form = price!.closest('form');
    assert.ok(form, 'plan form renders');
    act(() => {
      form!.dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
    });
    await waitFor(
      () => requests.some((r) => r.method === 'PUT' && r.path === `/api/admin/plans/${plan.id}`),
      'plan update sent',
    );
    const put = requests.find((r) => r.method === 'PUT' && r.path === `/api/admin/plans/${plan.id}`)!;
    assert.equal(put.body?.price_amount, 19950);
    assert.equal(put.body?.name_ar, 'المتقدمة');
    assert.equal(put.body?.name_en, 'Starter EN');
    assert.equal(put.body?.visible_on_landing, true);
    assert.equal(put.body?.sort_order, 1);
    assert.equal(put.body?.disk_quota_bytes, plan.disk_quota_bytes);
    assert.ok(!('is_trial' in (put.body ?? {})), 'is_trial never sent');
  });

  it('trial settings save sends every field; enabled + 0 days cannot save', async () => {
    await renderAdmin();
    const duration = document.querySelector<HTMLInputElement>('#trial-duration-days')!;
    assert.equal(duration.value, '14', 'duration seeded from server');
    setInputValue(duration, '21');
    const form = duration.closest('form')!;
    act(() => {
      form.dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
    });
    await waitFor(
      () => requests.some((r) => r.method === 'PUT' && r.path === '/api/admin/trial-settings'),
      'trial settings update sent',
    );
    const put = requests.find((r) => r.method === 'PUT' && r.path === '/api/admin/trial-settings')!;
    assert.deepEqual(put.body, {
      enabled: true,
      duration_days: 21,
      max_devices: 1,
      max_users: 3,
      storage_quota_bytes: 1073741824,
      disk_quota_bytes: 536870912,
    });

    setInputValue(duration, '0');
    await flushTimers();
    const saveBtn = [...form.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.type === 'submit',
    );
    assert.ok(saveBtn?.disabled, 'save disabled while enabled trial has 0 duration');
    assert.ok(pageText().includes('يوم على الأقل'), 'invalid-duration hint shown');
  });
});
