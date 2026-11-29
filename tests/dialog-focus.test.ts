import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import UserDialogs from '../src/features/users/user-dialogs.tsx';
import type {RoleRecord} from '../src/api/types.ts';

/**
 * Regression test for the create-user dialog focus bug: typing in the name,
 * username, or password field used to yank focus out of the field after every
 * keystroke, because the shared Dialog re-ran its focus-management effect
 * whenever its inline `onOpenChange` prop changed identity.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and React-rendered
 * nodes carry __reactFiber$ trees whose inspection never finishes (the test
 * file hangs and can OOM). Compare with assert.ok(a === b) instead.
 */

const agentRole: RoleRecord = {
  id: 1,
  name: 'Agent',
  slug: 'agent',
  description: '',
  is_system: true,
  is_default: true,
  permissions: ['chats:read'],
  user_count: 0,
  created_at: '',
  updated_at: '',
};

interface HarnessProps {
  queryClient: QueryClient;
  onCloseVersion: {current: number};
  onClosed: () => void;
}

function Harness({queryClient, onCloseVersion, onClosed}: HarnessProps) {
  const [showDialog, setShowDialog] = useState(false);
  const [handlerVersion, setHandlerVersion] = useState(1);
  // CreateUserDialog calls useNavigate(); MemoryRouter provides the router context.
  return el(
    MemoryRouter,
    {},
    el(
      QueryClientProvider,
      {client: queryClient},
    el(
      'button',
      {id: 'open-trigger', type: 'button', onClick: () => setShowDialog(true)},
      'Open',
    ),
    el(
      'button',
      {id: 'swap-handler', type: 'button', onClick: () => setHandlerVersion(2)},
      'Swap',
    ),
    showDialog
      ? el(UserDialogs, {
          dialog: {kind: 'create'},
          defaultRoleId: 1,
          roles: [agentRole],
          canAssignDevices: false,
          canAssignRole: () => true,
          formatRoleLabel: (_slug: string, name: string) => name,
          formatAccountsFullTooltip: () => '',
          accountNameMap: new Map<string, string>(),
          accounts: [],
          gowaReachable: false,
          onRetryAccounts: () => {},
          isRetrying: false,
          onClose: () => {
            onCloseVersion.current = handlerVersion;
            onClosed();
            setShowDialog(false);
          },
        })
      : null,
    ),
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function flushTimers() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function typeInto(input: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  assert.ok(setter, 'native input value setter exists');
  act(() => {
    setter.call(input, nextValue);
    input.dispatchEvent(new window.Event('input', {bubbles: true}));
  });
}

async function openDialog(
  queryClient: QueryClient,
  onCloseVersion: {current: number},
  onClosed: () => void,
) {
  const host = container;
  assert.ok(host, 'test container exists');
  root = createRoot(host);
  await act(async () => {
    root!.render(el(Harness, {queryClient, onCloseVersion, onClosed}));
  });
  const trigger = document.getElementById('open-trigger');
  assert.ok(trigger, 'open trigger renders');
  trigger.focus();
  assert.ok(document.activeElement === trigger, 'trigger has focus before opening');
  act(() => {
    trigger.click();
  });
  await flushTimers();
  assert.ok(document.querySelector('[role="dialog"]'), 'dialog opens');
  return trigger;
}

beforeEach(() => {
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

describe('CreateUserDialog focus', () => {
  it('keeps focus in the field while typing two characters', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {queries: {retry: false}},
    });
    const onCloseVersion = {current: 0};
    let closed = false;
    await openDialog(queryClient, onCloseVersion, () => {
      closed = true;
    });

    const nameInput = document.getElementById('new-user-name');
    assert.ok(nameInput instanceof HTMLInputElement, 'name input renders');
    nameInput.focus();
    assert.ok(document.activeElement === nameInput, 'name input takes focus');

    typeInto(nameInput, 'a');
    await flushTimers();
    assert.ok(
      document.activeElement === nameInput,
      'focus stays in the name field after the first keystroke',
    );

    typeInto(nameInput, 'ab');
    await flushTimers();
    assert.ok(
      document.activeElement === nameInput,
      'focus stays in the name field after the second keystroke',
    );
    assert.equal(nameInput.value, 'ab');

    const usernameInput = document.getElementById('new-user-username');
    assert.ok(usernameInput instanceof HTMLInputElement, 'username input renders');
    usernameInput.focus();
    typeInto(usernameInput, 's');
    await flushTimers();
    assert.ok(
      document.activeElement === usernameInput,
      'focus stays in the username field while typing',
    );

    const passwordInput = document.getElementById('new-user-password');
    assert.ok(passwordInput instanceof HTMLInputElement, 'password input renders');
    passwordInput.focus();
    typeInto(passwordInput, 'x');
    await flushTimers();
    assert.ok(
      document.activeElement === passwordInput,
      'focus stays in the password field while typing',
    );
    assert.equal(closed, false, 'dialog stays open while typing');
  });

  it('returns focus to the trigger on Escape, invoking the latest onClose', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {queries: {retry: false}},
    });
    const onCloseVersion = {current: 0};
    let closed = false;
    const trigger = await openDialog(queryClient, onCloseVersion, () => {
      closed = true;
    });

    // Swap the parent's onClose handler while the dialog is open (simulates
    // the parent re-rendering with a new callback), then close with Escape.
    const swap = document.getElementById('swap-handler');
    assert.ok(swap, 'swap handler button renders');
    act(() => {
      swap.click();
    });
    await flushTimers();

    act(() => {
      window.dispatchEvent(
        new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
      );
    });
    await flushTimers();

    assert.ok(document.querySelector('[role="dialog"]') === null, 'dialog is closed');
    assert.equal(closed, true, 'onClose was invoked');
    assert.equal(
      onCloseVersion.current,
      2,
      'Escape invokes the latest onClose handler, not a stale one',
    );
    assert.ok(document.activeElement === trigger, 'focus returns to the trigger');
  });
});
