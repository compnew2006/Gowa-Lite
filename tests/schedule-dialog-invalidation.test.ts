// Review re-check 3 — ScheduleMessageDialog must invalidate the
// /scheduled page's tagged read key after a successful create.
//
// The dialog invalidated ['schedules', chat.device_id], but the page
// reads ['schedules', scopedDeviceKey(connectionId, deviceId), ...], so
// the bare prefix matched no stored key and /scheduled never refreshed
// after creating a schedule from the drawer. The fix invalidates the
// ['schedules'] root (as use-chat-schedule-actions.ts does).
import './schedule-account-line-dom.ts';

import assert from 'node:assert/strict';
import type {AxiosResponse, InternalAxiosRequestConfig} from 'axios';
import {act, createElement as el, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Toaster} from 'sonner';
import {afterEach, beforeEach, it} from 'node:test';

import type {RegistryDevice, UnifiedChat, User} from '../src/api/types.ts';
import {ScheduleMessageDialog} from '../src/features/chat/schedule-dialog.tsx';
import {toLocalDateTimeInput} from '../src/features/schedules/schedule-utils.ts';
import {http} from '../src/lib/http.ts';
import {useAuthStore} from '../src/stores/auth.ts';

const deviceTayba: RegistryDevice = {
  id: 'dev-tayba',
  phone_number: '966500000002',
  display_name: 'Tayba Account',
  resolved_name: 'خدمات طيبة',
  state: 'logged_in',
  created_at: '',
};

const writerUser: User = {
  id: 1,
  username: 'writer',
  display_name: 'Writer',
  role: 'admin',
  role_id: 1,
  role_slug: 'admin',
  role_name: 'Admin',
  permissions: ['schedules:write', 'schedules:manage', 'schedules:read'],
  allowed_device_ids: [],
  is_active: true,
  created_at: '',
  theme: 'light',
  language: 'ar',
};

// The /scheduled page's read key for this chat (src/pages/scheduled.tsx):
// ['schedules', scopedDeviceKey(connectionId, deviceId), status, type,
// search, offset] with the page's defaults.
const taggedKey = ['schedules', 'conn-b::dev-tayba', 'all', 'all', '', 0];

const originalAdapter = http.defaults.adapter;
const clients: QueryClient[] = [];

function stubAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  return Promise.resolve({
    data: {code: 'SUCCESS', message: 'ok', results: {id: 'sched-1'}},
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  });
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function flushTimers(ms = 10) {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  assert.ok(setter, 'native value setter exists');
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', {bubbles: true}));
    input.dispatchEvent(new window.Event('change', {bubbles: true}));
  });
}

function render(element: ReactElement, client: QueryClient) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  return act(async () => {
    root!.render(
      el(
        MemoryRouter,
        {},
        el(QueryClientProvider, {client}, el(Toaster, null), element),
      ),
    );
  });
}

beforeEach(() => {
  useAuthStore.setState({language: 'ar', user: writerUser, status: 'authenticated'});
  http.defaults.adapter = stubAdapter;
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
  for (const client of clients) client.clear();
  clients.length = 0;
  http.defaults.adapter = originalAdapter;
  useAuthStore.setState({user: null, status: 'unauthenticated'});
});

it('invalidates the tagged /scheduled read key after a successful create', async () => {
  const client = new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
  });
  clients.push(client);
  client.setQueryData(['devices', ''], [deviceTayba]);
  // The client default gcTime is 0, which would garbage-collect this
  // unobserved query before the mutation's onSuccess runs; the real app
  // keeps it (default 5 minutes), so pin it here.
  client.setQueryDefaults(taggedKey, {gcTime: 60_000});
  client.setQueryData(taggedKey, []);
  assert.equal(client.getQueryState(taggedKey)?.isInvalidated, false);

  const chat = {
    device_id: 'dev-tayba',
    jid: '966511111111@s.whatsapp.net',
    name: 'Test Chat',
    device_display_name: 'خدمات طيبة',
    device_state: 'logged_in',
    connection_id: 'conn-b',
  } as unknown as UnifiedChat;

  await render(
    el(ScheduleMessageDialog, {
      open: true,
      onOpenChange: () => {},
      chat,
      initialMessage: 'hello scheduled',
    }),
    client,
  );
  await flushTimers();
  const at = document.querySelector('#chat-sched-at') as HTMLInputElement | null;
  assert.ok(at, 'send-time input renders');
  setInputValue(at, toLocalDateTimeInput(new Date(Date.now() + 60 * 60_000)));
  await flushTimers();
  const submit = document.querySelector('form button[type="submit"]') as HTMLButtonElement | null;
  assert.ok(submit, 'submit button renders');
  assert.ok(!submit.disabled, 'submit enabled with a future time');
  act(() => {
    submit.click();
  });
  await flushTimers(100);
  assert.equal(
    client.getQueryState(taggedKey)?.isInvalidated,
    true,
    'the tagged /scheduled key is invalidated after create',
  );
});
