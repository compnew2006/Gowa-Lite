import './setup-passcode-dom.ts';
import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {Toaster} from 'sonner';
import SetupPage from '../src/pages/setup.tsx';
import type {User} from '../src/api/types.ts';
import {useAuthStore} from '../src/stores/auth.ts';
import {wsClient} from '../src/lib/ws.ts';

/**
 * PR19 (spec D34, R-SP1–R-SP4) — the Setup page shows a «رمز الإعداد»
 * (setup passcode) field exactly when the server requires it
 * (`passcode_required`: no active super-admin AND ADMIN_PASSCODE set),
 * sends it with the first-admin setup, and rejects a wrong passcode
 * with a clear Arabic message.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`). The
 * setup POST hits a tiny local server: the axios baseURL is pointed at
 * it (same pattern as tests/client-double-press.test.ts).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and
 * React-rendered nodes carry __reactFiber$ trees whose inspection never
 * finishes (the test file hangs and can OOM). Compare with
 * assert.ok(a === b) instead.
 */

const createdUser: User = {
  id: 1,
  username: 'root',
  display_name: 'Root Admin',
  role: 'admin',
  role_id: 1,
  role_slug: 'admin',
  role_name: 'Admin',
  permissions: [],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'dark',
  language: 'ar',
};

// The Arabic message the setup page must show for a wrong passcode
// (spec D34 R-SP3): the backend's English "invalid admin passcode"
// must never surface verbatim.
const INVALID_PASSCODE_AR = 'رمز الإعداد غير صحيح، يرجى التحقق والمحاولة مجددًا.';

let root: Root | null = null;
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

function passcodeInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('#setup-passcode');
}

function fillAdminFields() {
  setInputValue(document.querySelector<HTMLInputElement>('#setup-display-name')!, 'Root Admin');
  setInputValue(document.querySelector<HTMLInputElement>('#setup-username')!, 'root');
  setInputValue(document.querySelector<HTMLInputElement>('#setup-password')!, 'password123');
  setInputValue(document.querySelector<HTMLInputElement>('#setup-confirm')!, 'password123');
}

function submitForm() {
  click(document.querySelector<HTMLButtonElement>('button[type="submit"]')!);
}

describe('PR19 setup passcode field (D34)', () => {
  let httpServer: Server;
  let httpMod: typeof import('../src/lib/http.ts');
  let originalBaseURL: string | undefined;
  // Mock-server state, reset per test.
  let postedBodies: Array<Record<string, unknown>>;
  let setupBehaviour: 'ok' | 'invalid-passcode';

  before(async () => {
    httpMod = await import('../src/lib/http.ts');
    originalBaseURL = httpMod.http.defaults.baseURL;
    httpServer = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, {'Content-Type': 'application/json'});
        res.end(JSON.stringify(payload));
      };
      if (req.method === 'POST' && url.pathname === '/api/auth/setup') {
        let raw = '';
        req.on('data', (chunk: Buffer) => {
          raw += chunk.toString();
        });
        req.on('end', () => {
          const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
          postedBodies.push(body);
          if (setupBehaviour === 'invalid-passcode') {
            send(403, {code: 'INVALID_PASSCODE', message: 'invalid admin passcode'});
            return;
          }
          send(201, {
            code: 'SUCCESS',
            message: 'super-admin created',
            results: {token: 'tok-1', user: createdUser},
          });
        });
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
    postedBodies = [];
    setupBehaviour = 'ok';
    useAuthStore.setState({status: 'booting', token: null, user: null});
  });

  afterEach(async () => {
    wsClient.stop();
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

  function renderSetup(passcodeRequired?: boolean) {
    const props = passcodeRequired === undefined ? {} : {passcodeRequired};
    return render(
      el(
        MemoryRouter,
        null,
        el(Toaster, null),
        el(SetupPage, props),
      ),
    );
  }

  it('shows the «رمز الإعداد» password field when passcodeRequired is true', async () => {
    await renderSetup(true);
    const input = passcodeInput();
    assert.ok(input !== null, 'passcode field renders when required');
    assert.ok(input!.type === 'password', 'passcode field is a password input');
    assert.ok(input!.required, 'passcode field is required when shown');
    const label = document.querySelector('label[for="setup-passcode"]');
    assert.ok(label !== null, 'passcode field has a label');
    assert.ok((label!.textContent ?? '').includes('رمز الإعداد'), 'label reads «رمز الإعداد»');
  });

  it('hides the passcode field when passcodeRequired is false', async () => {
    await renderSetup(false);
    assert.ok(passcodeInput() === null, 'no passcode field when not required');
  });

  it('hides the passcode field when the prop is omitted', async () => {
    await renderSetup();
    assert.ok(passcodeInput() === null, 'no passcode field by default');
  });

  it('sends the passcode with the setup payload when the field is shown', async () => {
    await renderSetup(true);
    fillAdminFields();
    setInputValue(passcodeInput()!, 'correct-passcode');
    submitForm();
    await waitFor(() => postedBodies.length === 1, 'setup POST');
    assert.ok(postedBodies[0]['passcode'] === 'correct-passcode', 'payload carries the passcode');
    assert.ok(postedBodies[0]['username'] === 'root', 'payload carries the username');
    await waitFor(
      () => useAuthStore.getState().status === 'authenticated',
      'session starts after setup',
    );
  });

  it('omits passcode from the setup payload when the field is hidden', async () => {
    await renderSetup(false);
    fillAdminFields();
    submitForm();
    await waitFor(() => postedBodies.length === 1, 'setup POST');
    assert.ok(!('passcode' in postedBodies[0]), 'payload has no passcode when not required');
    await waitFor(
      () => useAuthStore.getState().status === 'authenticated',
      'session starts after setup',
    );
  });

  it('rejects a wrong passcode with a clear Arabic message and no session', async () => {
    setupBehaviour = 'invalid-passcode';
    await renderSetup(true);
    fillAdminFields();
    setInputValue(passcodeInput()!, 'wrong-passcode');
    submitForm();
    await waitFor(() => postedBodies.length === 1, 'setup POST');
    assert.ok(postedBodies[0]['passcode'] === 'wrong-passcode', 'payload carries the wrong passcode');
    await waitFor(
      () =>
        (document.querySelector('form')?.textContent ?? '').includes(INVALID_PASSCODE_AR),
      'Arabic invalid-passcode message',
    );
    assert.ok(
      !(document.querySelector('form')?.textContent ?? '').includes('invalid admin passcode'),
      'backend English message is never shown verbatim',
    );
    assert.ok(
      useAuthStore.getState().status !== 'authenticated',
      'no session starts on a wrong passcode',
    );
  });
});
