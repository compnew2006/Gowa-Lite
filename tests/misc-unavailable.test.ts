import './misc-unavailable-dom.ts';
import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {Toaster} from 'sonner';
import MiscPage from '../src/pages/misc.tsx';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * PR21 (spec D33, R-M1–R-M5) — Statuses & Channels have no backend in
 * this version (`GET /api/misc/statuses` and
 * `GET /api/devices/:id/newsletters*` are unimplemented and fall
 * through to the super-admin gate: tenant admin → 403 "super-admin
 * only"). The tenant admin HAS misc:status.read /
 * misc:channels.manage, so the tabs show — they must render
 * «غير متاح في الإصدار ده» and fire NO request to the unimplemented
 * routes. The Calls tab (call auto-reject, implemented) still loads.
 *
 * Rendered with React 19 + jsdom; API calls hit a tiny local server
 * that records every path (same pattern as setup-passcode.test.ts).
 * Never compare DOM nodes with assert.equal/deepEqual here (fiber
 * inspection hangs); use assert.ok.
 */

const tenantAdmin: User = {
  id: 2,
  username: 'tenant-admin',
  display_name: 'Tenant Admin',
  role: 'admin',
  role_id: 2,
  role_slug: 'tenant_admin',
  role_name: 'Tenant Admin',
  permissions: ['misc:status.read', 'misc:channels.manage', 'misc:calls.reject'],
  allowed_device_ids: ['dev1'],
  is_active: true,
  created_at: '',
  theme: 'dark',
  language: 'ar',
};

const UNAVAILABLE_AR = 'غير متاح في الإصدار ده';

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

function tabButton(label: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    (b.textContent ?? '').includes(label),
  );
  assert.ok(btn !== undefined, `tab button «${label}» renders`);
  return btn!;
}

function click(element: HTMLElement) {
  act(() => {
    element.click();
  });
}

describe('PR21 misc Statuses & Channels unavailable (D33)', () => {
  let httpServer: Server;
  let httpMod: typeof import('../src/lib/http.ts');
  let originalBaseURL: string | undefined;
  let requestedPaths: string[];

  const unimplemented = () =>
    requestedPaths.filter(
      (p) => p.startsWith('/api/misc/statuses') || p.includes('/newsletters'),
    );

  before(async () => {
    httpMod = await import('../src/lib/http.ts');
    originalBaseURL = httpMod.http.defaults.baseURL;
    httpServer = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      requestedPaths.push(url.pathname);
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, {'Content-Type': 'application/json'});
        res.end(JSON.stringify(payload));
      };
      if (url.pathname === '/api/devices') {
        send(200, {
          code: 'SUCCESS',
          message: 'ok',
          results: [
            {id: 'dev1', display_name: 'Fake Device', state: 'logged_in', created_at: ''},
          ],
        });
        return;
      }
      if (url.pathname === '/api/devices/dev1/call/auto-reject') {
        send(200, {
          code: 'SUCCESS',
          message: 'ok',
          results: {
            device_id: 'dev1',
            enabled: false,
            webhook_configured: false,
            reply_message: '',
            default_message: '',
            is_custom_message: false,
            recent: [],
          },
        });
        return;
      }
      // The real server's fall-through for unimplemented routes.
      if (url.pathname.startsWith('/api/misc/') || url.pathname.includes('/newsletters')) {
        send(403, {code: 'FORBIDDEN', message: 'super-admin only'});
        return;
      }
      send(404, {code: 'NOT_FOUND', message: 'no mock route'});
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
    requestedPaths = [];
    useAuthStore.setState({
      status: 'authenticated',
      token: 'tok-1',
      user: tenantAdmin,
      language: 'ar',
    });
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

  async function renderMisc() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: {queries: {retry: false}},
    });
    await act(async () => {
      root!.render(
        el(
          QueryClientProvider,
          {client: queryClient!},
          el(MemoryRouter, null, el(Toaster, null), el(MiscPage, null)),
        ),
      );
    });
    // Device list loaded → the active device is selected, so any
    // device-scoped query that is going to fire has fired.
    await waitFor(
      () => requestedPaths.includes('/api/devices') && pageText().includes('Fake Device'),
      'device list loads',
    );
    await flushTimers();
    await flushTimers();
  }

  it('Statuses tab renders unavailable and fires no statuses request', async () => {
    await renderMisc();
    assert.ok(pageText().includes(UNAVAILABLE_AR), 'statuses tab shows «غير متاح في الإصدار ده»');
    assert.ok(!pageText().includes('super-admin only'), 'no backend English permission message');
    assert.ok(unimplemented().length === 0, `no unimplemented request fired: ${unimplemented()}`);
    // Refresh must not fire it either.
    click(document.querySelector<HTMLButtonElement>('button[aria-label="تحديث"]')!);
    await flushTimers();
    await flushTimers();
    assert.ok(unimplemented().length === 0, `refresh fired no unimplemented request: ${unimplemented()}`);
  });

  it('Channels tabs render unavailable and fire no newsletters request', async () => {
    await renderMisc();
    for (const label of ['القنوات المتابَعة', 'استكشاف الدليل', 'فحص قناة']) {
      click(tabButton(label));
      await flushTimers();
      assert.ok(pageText().includes(UNAVAILABLE_AR), `«${label}» shows unavailable state`);
      assert.ok(!pageText().includes('super-admin only'), `«${label}» shows no English 403`);
    }
    await flushTimers();
    await flushTimers();
    assert.ok(unimplemented().length === 0, `no unimplemented request fired: ${unimplemented()}`);
  });

  it('Calls tab still loads call auto-reject settings', async () => {
    await renderMisc();
    click(tabButton('المكالمات'));
    await waitFor(
      () => requestedPaths.includes('/api/devices/dev1/call/auto-reject'),
      'call auto-reject settings request',
    );
    await waitFor(
      () => pageText().includes('الرفض التلقائي للمكالمات'),
      'call auto-reject panel renders',
    );
    assert.ok(unimplemented().length === 0, `no unimplemented request fired: ${unimplemented()}`);
    // Refresh on Calls must not fire them either: manual refetch()
    // bypasses enabled:false, so the handler must not refetch the
    // newsletters/statuses queries on any tab (review round 1).
    click(document.querySelector<HTMLButtonElement>('button[aria-label="تحديث"]')!);
    await flushTimers();
    await flushTimers();
    assert.ok(
      unimplemented().length === 0,
      `refresh on Calls fired no unimplemented request: ${unimplemented()}`,
    );
  });
});
