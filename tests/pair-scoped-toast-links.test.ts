// Review re-check 2 (U12) — toast «عرض» links and the account switch
// must carry the connection, or the chats page opens the FIRST matching
// gateway when the same device id exists on two gateways.
//
// The deep-link builders already accept an optional connectionId
// (pair-scoped-read-presence-links.test.ts covers the builders only);
// these tests prove the call sites that build the links and switch the
// account actually pass it.
import './dialog-focus-dom.ts';

import assert from 'node:assert/strict';
import type {AxiosResponse, InternalAxiosRequestConfig} from 'axios';
import {readFileSync} from 'node:fs';
import {act, createElement as h, useEffect, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter, useLocation} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Toaster} from 'sonner';
import {afterEach, beforeEach, it} from 'node:test';

import type {AccountSummary} from '../src/api/contracts/accounts.ts';
import type {UnifiedChat} from '../src/api/contracts/chats.ts';
import {useInboxController} from '../src/features/chat/use-inbox-controller.ts';
import {MessageViewHeader} from '../src/features/chat/message-view-header.tsx';
import {NewChatDialog} from '../src/features/chat/new-chat-dialog.tsx';
import {useChatRowActions} from '../src/features/chat/use-chat-row-actions.ts';
import {http} from '../src/lib/http.ts';
import {useAuthStore} from '../src/stores/auth.ts';

const deviceId = 'd1';
const chatJid = '201000000001@s.whatsapp.net';
const connA = 'conn-a';
const connB = 'conn-b';

const chatB = {
  jid: chatJid,
  name: 'عميل ب',
  device_id: deviceId,
  device_display_name: 'الخط ب',
  device_state: 'logged_in',
  connection_id: connB,
  connection_name: 'بوابة ب',
  is_pinned: false,
  unread_count: 0,
} as UnifiedChat;

const chatA = {...chatB, connection_id: connA, connection_name: 'بوابة أ'} as UnifiedChat;

const accountA: AccountSummary = {
  id: deviceId,
  display_name: 'الخط أ',
  phone_number: '966500000001',
  state: 'logged_in',
  connection_id: connA,
  connection_name: 'بوابة أ',
};
const accountB: AccountSummary = {
  ...accountA,
  display_name: 'الخط ب',
  phone_number: '966500000002',
  connection_id: connB,
  connection_name: 'بوابة ب',
};

const originalAdapter = http.defaults.adapter;
const originalCreateObjectURL = URL.createObjectURL;

function stubAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  const url = config.url ?? '';
  // The inbox controller's chats query expects the paginated shape.
  const results = url.includes('/unified/chats')
    ? {data: [], accounts: [accountA, accountB], pagination: {total: 0}}
    : {};
  return Promise.resolve({
    data: {code: 'SUCCESS', message: 'ok', results},
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  });
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let locations: string[] = [];
// Every QueryClient created by a test: cleared in afterEach. ContactAvatar
// sets gcTime: 60min on its own query, overriding the client default —
// without clear() that GC timer keeps the node:test process alive for an
// hour after the file's tests finish (phase3-notes-accounts.test.ts).
const clients: QueryClient[] = [];

function LocationProbe() {
  const location = useLocation();
  useEffect(() => {
    locations.push(location.pathname + location.search);
  }, [location]);
  return null;
}

function renderUi(ui: ReactElement, initialEntries: string[] = ['/chats']) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: {queries: {retry: false, gcTime: 0}},
  });
  clients.push(client);
  act(() => {
    root!.render(
      h(
        QueryClientProvider,
        {client},
        h(
          MemoryRouter,
          {initialEntries},
          h(LocationProbe),
          h(Toaster),
          ui,
        ),
      ),
    );
  });
  return client;
}

async function flushTimers(ms = 100) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function setInputValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    input instanceof window.HTMLSelectElement
      ? window.HTMLSelectElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  assert.ok(setter, 'native value setter exists');
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', {bubbles: true}));
    input.dispatchEvent(new window.Event('change', {bubbles: true}));
  });
}

beforeEach(() => {
  locations = [];
  useAuthStore.setState({language: 'ar', user: null, status: 'unauthenticated'});
  http.defaults.adapter = stubAdapter;
  // ContactAvatar calls URL.createObjectURL on the fetched blob; jsdom
  // has no Blob-backed implementation and the stubbed adapter returns a
  // plain object, so stub it the way inbox-5fixes.test.ts does.
  URL.createObjectURL = () => 'blob:test-avatar';
});

afterEach(async () => {
  await flushTimers(0);
  if (root) act(() => root!.unmount());
  root = null;
  if (container) container.remove();
  container = null;
  document.body.innerHTML = '';
  for (const client of clients) client.clear();
  clients.length = 0;
  http.defaults.adapter = originalAdapter;
  URL.createObjectURL = originalCreateObjectURL;
});

it('toast view link for a chat on B carries connection=conn-b', async () => {
  let actions: ReturnType<typeof useChatRowActions> | null = null;
  function Probe() {
    const api = useChatRowActions({chats: [chatB]});
    useEffect(() => {
      actions = api;
    }, [api]);
    return null;
  }
  renderUi(h(Probe));
  assert.ok(actions, 'probe captured the row actions');
  await act(async () => {
    await actions!.handleMenuAction(chatB, {type: 'pin', pinned: true});
  });
  await flushTimers();
  const viewButton = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'عرض',
  );
  assert.ok(viewButton, 'the toast shows a view button');
  act(() => {
    viewButton.click();
  });
  await flushTimers();
  const target = locations[locations.length - 1];
  assert.ok(target, 'navigation happened');
  assert.ok(target.includes('connection=conn-b'), `toast link carries conn-b, got ${target}`);
  assert.ok(!target.includes('connection=conn-a'), `toast link must not fall back to conn-a, got ${target}`);
});

it('switching accounts passes the B connection id to the switch callback', async () => {
  const calls: Array<[string, string, string | undefined]> = [];
  renderUi(
    h(MessageViewHeader, {
      chat: chatA,
      displayName: 'عميل',
      total: 1,
      isDeviceReady: true,
      alwaysShowBack: false,
      otherAccounts: [
        {device_id: deviceId, device_display_name: 'الخط ب', connection_id: connB},
      ],
      onSwitchAccount: (targetDeviceId, jid, connectionId) => {
        calls.push([targetDeviceId, jid, connectionId]);
      },
      searchOpen: false,
      search: '',
      onSearchChange: () => {},
      onToggleSearch: () => {},
      onCloseSearch: () => {},
      mediaOnly: false,
      onToggleMediaOnly: () => {},
      selectMode: false,
      selectedMediaCount: 0,
      onToggleSelectMode: () => {},
      drawerTab: null,
      notesCount: 0,
      activeScheduledCount: 0,
      onToggleDrawerTab: () => {},
      isHistoryPending: false,
      onFetchHistory: () => {},
    }),
  );
  await flushTimers();
  const switchButton = Array.from(document.querySelectorAll('button')).find(
    (button) => button.title.includes('الخط ب'),
  );
  assert.ok(switchButton, 'the other-account switch button renders');
  act(() => {
    switchButton.click();
  });
  assert.deepEqual(calls, [[deviceId, chatJid, connB]]);
});

it('new-chat picker starts the chat on the chosen B pair', async () => {
  const calls: Array<[string, string, string | undefined]> = [];
  renderUi(
    h(NewChatDialog, {
      open: true,
      onOpenChange: () => {},
      accounts: [accountA, accountB],
      onStartChat: (targetDeviceId, jid, connectionId) => {
        calls.push([targetDeviceId, jid, connectionId]);
      },
    }),
  );
  await flushTimers();
  const select = document.querySelector('#new-chat-account') as HTMLSelectElement | null;
  assert.ok(select, 'the account picker renders');
  setInputValue(select, `${connB}::${deviceId}`);
  const recipient = document.querySelector('#new-chat-recipient') as HTMLInputElement | null;
  assert.ok(recipient, 'the recipient input renders');
  setInputValue(recipient, '966511111111');
  await flushTimers();
  // The submit button must be looked up inside the dialog form: sonner
  // re-renders a previous test's toast in this test's Toaster, and its
  // action button has the implicit type "submit".
  const form = document.querySelector('form');
  assert.ok(form, 'the new-chat form renders');
  const submit = form.querySelector('button[type="submit"]') as HTMLButtonElement | null;
  assert.ok(submit, 'the submit button renders');
  act(() => {
    submit.click();
  });
  await flushTimers();
  assert.deepEqual(calls, [[deviceId, '966511111111@s.whatsapp.net', connB]]);
});

it('openChat resolves the B pair, not the first match', async () => {
  const captured: {current: ReturnType<typeof useInboxController> | null} = {current: null};
  function Probe() {
    const api = useInboxController([], true);
    useEffect(() => {
      captured.current = api;
    }, [api]);
    return null;
  }
  renderUi(h(Probe));
  await flushTimers();
  assert.ok(captured.current, 'probe captured the inbox controller');
  let opened = false;
  act(() => {
    opened = captured.current!.openChat(deviceId, chatJid, connB);
  });
  await flushTimers();
  // Re-read the controller AFTER the action: useInboxController returns
  // a fresh object per render, so the pre-action reference is stale and
  // its selectedChat is still null.
  const ctl = captured.current;
  assert.ok(ctl, 'probe captured the inbox controller after openChat');
  assert.equal(opened, true);
  assert.equal(ctl.selectedChat?.device_id, deviceId);
  assert.equal(ctl.selectedChat?.connection_id, connB);
  assert.equal(ctl.selectedChat?.jid, chatJid);
});

it('chats page forwards the switch connection id to openChat', () => {
  const source = readFileSync(new URL('../src/pages/chats.tsx', import.meta.url), 'utf8');
  assert.ok(
    source.includes('onSwitchAccount={(targetDeviceId, jid, connectionId) =>'),
    'chats.tsx receives the switch connection id',
  );
  assert.ok(
    source.includes('openChat(targetDeviceId, jid, connectionId)'),
    'chats.tsx forwards the switch connection id to openChat',
  );
});
