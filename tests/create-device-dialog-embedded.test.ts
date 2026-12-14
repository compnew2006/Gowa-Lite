import './create-device-dialog-embedded-dom.ts';
import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Toaster} from 'sonner';
import AccountsPage from '../src/pages/accounts.tsx';
import type {GowaConnection, RegistryDevice, User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * PR16 (owner defect D1, spec D24 R-E1/R-E5) — the embedded/local account
 * must be creatable + listed from the Accounts UI even with an EMPTY
 * connection list: the create dialog must offer the embedded server
 * ("الخادم المدمج") as a pickable connection, never strand on an empty
 * list with no action, and never choose a connection on the user's
 * behalf when more than one exists.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`). The
 * dialog's HTTP calls hit a tiny local server: the axios baseURL is
 * pointed at it (same pattern as tests/client-double-press.test.ts).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and
 * React-rendered nodes carry __reactFiber$ trees whose inspection never
 * finishes (the test file hangs and can OOM). Compare with
 * assert.ok(a === b) instead.
 */

const adminUser: User = {
  id: 1,
  username: 'admin',
  display_name: 'Admin',
  role: 'admin',
  role_id: 1,
  role_slug: 'admin',
  role_name: 'Admin',
  permissions: [
    'accounts:read',
    'accounts:write',
    'settings:read',
    'chats:read',
  ],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'light',
  language: 'ar',
};

function remoteConnection(id: string, name: string): GowaConnection {
  return {
    id,
    name,
    url: `http://127.0.0.1:9/${id}`,
    username: 'gowa',
    has_password: true,
    has_webhook_secret: false,
    enabled: true,
    status: 'connected',
    last_error: '',
    last_checked_at: 0,
    created_at: '',
    updated_at: '',
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const clients: QueryClient[] = [];

function makeQueryClient(): QueryClient {
  const client = new QueryClient({
    // gcTime: 0 — React Query schedules a 5-minute GC timer when a query
    // loses its last observer on unmount; without this the node:test
    // process stays alive for 5 minutes after every DOM test.
    defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
  });
  clients.push(client);
  return client;
}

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

function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  return act(async () => {
    root!.render(element);
  });
}

function click(element: HTMLElement) {
  act(() => {
    element.click();
  });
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

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    'value',
  )!.set!;
  act(() => {
    setter.call(select, value);
    select.dispatchEvent(new window.Event('change', {bubbles: true}));
  });
}

function connectionSelect(): HTMLSelectElement | null {
  return document.querySelector<HTMLSelectElement>(
    '[data-testid="create-device-connection"]',
  );
}

function submitButton(): HTMLButtonElement | null {
  const dialog = document.querySelector('[role="dialog"]');
  return dialog?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;
}

function listRowTexts(): string[] {
  return Array.from(document.querySelectorAll('ul li')).map((li) => li.textContent ?? '');
}

describe('PR16 create-device dialog — embedded connection (D1 / R-E5)', () => {
  let httpServer: Server;
  let baseUrl: string;
  let httpMod: typeof import('../src/lib/http.ts');
  let originalBaseURL: string | undefined;
  // Mock-server state, reset per test.
  let connections: GowaConnection[];
  let devices: RegistryDevice[];
  let postedBodies: Array<Record<string, unknown>>;
  let postError: {status: number; code: string; message: string} | null;

  before(async () => {
    httpMod = await import('../src/lib/http.ts');
    originalBaseURL = httpMod.http.defaults.baseURL;
    httpServer = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, {'Content-Type': 'application/json'});
        res.end(JSON.stringify(payload));
      };
      if (req.method === 'GET' && url.pathname === '/api/settings/gateways') {
        send(200, {code: 'SUCCESS', message: 'ok', results: connections});
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/devices') {
        send(200, {code: 'SUCCESS', message: 'ok', results: devices});
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/devices') {
        let raw = '';
        req.on('data', (chunk: Buffer) => {
          raw += chunk.toString();
        });
        req.on('end', () => {
          const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
          postedBodies.push(body);
          if (postError) {
            send(postError.status, {code: postError.code, message: postError.message});
            return;
          }
          const created: RegistryDevice = {
            id: typeof body.device_id === 'string' && body.device_id ? body.device_id : 'slot-1',
            display_name:
              typeof body.display_name === 'string' ? body.display_name : undefined,
            resolved_name:
              typeof body.display_name === 'string' && body.display_name
                ? body.display_name
                : 'slot-1',
            state: 'disconnected',
            created_at: new Date().toISOString(),
            connection_id: '',
            connection_name: 'Embedded',
            source: 'live',
            connection_status: 'connected',
          };
          devices.push(created);
          send(201, {code: 'SUCCESS', message: 'device created', results: created});
        });
        return;
      }
      send(404, {code: 'NOT_FOUND', message: 'no mock route'});
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const port = (httpServer.address() as AddressInfo).port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
    httpMod.http.defaults.baseURL = `${baseUrl}/api`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (httpMod && originalBaseURL !== undefined) {
      httpMod.http.defaults.baseURL = originalBaseURL;
    }
  });

  beforeEach(() => {
    connections = [];
    devices = [];
    postedBodies = [];
    postError = null;
    window.localStorage.clear();
    useAuthStore.setState({
      language: 'ar',
      user: adminUser,
      status: 'authenticated',
      token: 'test-token',
    });
  });

  afterEach(async () => {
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
    document.body.innerHTML = '';
    for (const client of clients.splice(0)) client.clear();
    window.localStorage.clear();
    useAuthStore.setState({user: null, status: 'unauthenticated', token: null});
  });

  async function openDialog(client: QueryClient) {
    await render(
      el(
        MemoryRouter,
        {},
        el(
          QueryClientProvider,
          {client},
          el(React.Fragment, {}, el(Toaster, {}), el(AccountsPage, {})),
        ),
      ),
    );
    await flushTimers();
    const addButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="إضافة حساب"]',
    );
    assert.ok(addButton, 'add-account button renders');
    click(addButton);
    await waitFor(() => connectionSelect() !== null, 'create dialog opens');
  }

  it('R-E5: with an EMPTY connection list the embedded server is offered and pre-selected', async () => {
    const client = makeQueryClient();
    await openDialog(client);
    await waitFor(
      () => (connectionSelect()?.options.length ?? 0) > 1,
      'connection options load (placeholder + embedded)',
    );

    const select = connectionSelect()!;
    const labels = Array.from(select.options).map((o) => o.textContent ?? '');
    assert.ok(
      labels.some((l) => l.includes('الخادم المدمج')),
      `embedded option is listed, got: ${JSON.stringify(labels)}`,
    );
    assert.equal(select.disabled, false, 'select is not disabled on an empty list');
    // Exactly one real choice (the embedded server) → it is pre-selected,
    // so the form never strands with no action.
    assert.equal(select.value, 'embedded', 'embedded is pre-selected when it is the only choice');
    // F-10: submit also waits for an English name (server requires at
    // least one of display name / device ID, English only).
    assert.equal(submitButton()?.disabled, true, 'submit waits for a name');
    setInputValue(
      document.querySelector<HTMLInputElement>('#device-display-name')!,
      'Test Slot',
    );
    assert.equal(submitButton()?.disabled, false, 'submit is enabled with a name');
  });

  it('R-E5: creating a local account with no remote connection posts no connection_id and lists the slot', async () => {
    const client = makeQueryClient();
    await openDialog(client);
    await waitFor(
      () => (connectionSelect()?.options.length ?? 0) > 1,
      'connection options load (placeholder + embedded)',
    );

    setInputValue(
      document.querySelector<HTMLInputElement>('#device-display-name')!,
      'Test Slot',
    );
    click(submitButton()!);
    await waitFor(() => postedBodies.length === 1, 'POST /api/devices is sent');
    assert.ok(
      !('connection_id' in postedBodies[0]!),
      `create posts no connection_id (embedded default), got: ${JSON.stringify(postedBodies[0])}`,
    );

    // The created slot appears in the Accounts list (the dialog
    // invalidates the devices query, which refetches from the server).
    await waitFor(
      () => listRowTexts().some((row) => row.includes('Test Slot')),
      'created slot is listed',
    );
  });

  it('with one remote connection the dialog offers embedded + remote and pre-selects neither', async () => {
    connections = [remoteConnection('conn-a', 'Gateway A')];
    const client = makeQueryClient();
    await openDialog(client);
    await waitFor(
      () => (connectionSelect()?.options.length ?? 0) > 2,
      'connection options load (placeholder + embedded + remote)',
    );

    const select = connectionSelect()!;
    const labels = Array.from(select.options).map((o) => o.textContent ?? '');
    assert.ok(labels.some((l) => l.includes('الخادم المدمج')), 'embedded option is listed');
    assert.ok(labels.some((l) => l.includes('Gateway A')), 'remote connection is listed');
    // Two real choices → no connection is chosen on the user's behalf.
    assert.equal(select.value, '', 'no connection is pre-selected when more than one exists');
    assert.equal(submitButton()?.disabled, true, 'submit waits for an explicit choice');

    setSelectValue(select, 'embedded');
    // F-10: still needs an English name before submit enables.
    assert.equal(submitButton()?.disabled, true, 'submit waits for a name');
    setInputValue(
      document.querySelector<HTMLInputElement>('#device-display-name')!,
      'Test Slot',
    );
    assert.equal(submitButton()?.disabled, false, 'submit enables once embedded + name are set');
  });

  it('with two remote connections nothing is pre-selected', async () => {
    connections = [remoteConnection('conn-a', 'Gateway A'), remoteConnection('conn-b', 'Gateway B')];
    const client = makeQueryClient();
    await openDialog(client);
    await waitFor(
      () => (connectionSelect()?.options.length ?? 0) > 3,
      'connection options load (placeholder + embedded + 2 remotes)',
    );

    const select = connectionSelect()!;
    assert.equal(select.value, '', 'no connection is pre-selected');
    assert.equal(submitButton()?.disabled, true, 'submit waits for an explicit choice');
  });

  it('at the plan limit a friendly message replaces QUOTA_EXCEEDED and the form inputs are kept', async () => {
    postError = {
      status: 409,
      code: 'QUOTA_EXCEEDED',
      message: 'lite service: devices quota exceeded: limit 1, current 1',
    };
    const client = makeQueryClient();
    await openDialog(client);
    await waitFor(
      () => (connectionSelect()?.options.length ?? 0) > 1,
      'connection options load (placeholder + embedded)',
    );

    const nameInput = document.querySelector<HTMLInputElement>('#device-display-name')!;
    setInputValue(nameInput, 'Test Slot');
    click(submitButton()!);
    await waitFor(() => postedBodies.length === 1, 'POST /api/devices is sent');

    await waitFor(
      () => (document.body.textContent ?? '').includes('وصلت إلى حد الباقة'),
      'friendly plan-limit message is shown',
    );
    assert.ok(
      !(document.body.textContent ?? '').includes('QUOTA_EXCEEDED'),
      'the raw QUOTA_EXCEEDED code is never shown',
    );
    // The dialog stays open with the inputs kept (not wiped).
    assert.ok(connectionSelect() !== null, 'dialog stays open after the quota error');
    assert.equal(
      document.querySelector<HTMLInputElement>('#device-display-name')!.value,
      'Test Slot',
      'display-name input is kept',
    );
  });
});
