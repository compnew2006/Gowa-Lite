import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';
import React, {act, createElement as el, Suspense} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {AccountProfilePanel} from '../src/features/accounts/account-profile-panel.tsx';
import {useAccountLookup, type AccountLookup} from '../src/features/accounts/use-account-lookup.ts';
import {AccountLookupDetail} from '../src/features/accounts/account-lookup-detail.tsx';
import {http} from '../src/lib/http.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';
import {useAuthStore} from '../src/stores/auth.ts';
import type {RegistryDevice, User} from '../src/api/types.ts';

/**
 * Instinct PR #129 criterion 5: an empty/whitespace push name silently
 * disabled the save button and an empty lookup target silently did
 * nothing — no message in either language. Both now show a localized
 * required message, and API calls carry Accept-Language matching the
 * UI language so server validation messages localize too.
 */
// The profile panel's privacy query must not reach the network in tests.
http.defaults.adapter = async (config) => ({
  data: {code: 'SUCCESS', message: 'ok', results: {}},
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: {queries: {retry: false, gcTime: 0}, mutations: {retry: false, gcTime: 0}},
  });
  await act(async () => {
    root!.render(
      el(MemoryRouter, {}, el(QueryClientProvider, {client}, el(Suspense, {fallback: null}, element))),
    );
  });
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useAuthStore.setState({user: null, language: 'ar'});
});

const device = {
  id: 'synthetic-device',
  state: 'disconnected',
  created_at: '2026-01-01T00:00:00Z',
} as unknown as RegistryDevice;

function signIn(language: 'ar' | 'en') {
  useAuthStore.setState({
    language,
    user: {permissions: ['accounts:write']} as unknown as User,
  });
}

describe('account validation messages', () => {
  it('empty/whitespace push name shows the Arabic message, button stays enabled', async () => {
    signIn('ar');
    const dom = await render(el(AccountProfilePanel, {device, onDeviceUpdated: () => {}}));
    const input = dom.querySelector<HTMLInputElement>('#workspace-push-name-input');
    const button = dom.querySelector<HTMLButtonElement>('button[type="submit"]');
    assert.ok(input && button);
    assert.equal(button.disabled, false);
    act(() => button.click());
    const alert = dom.querySelector('[role="alert"]');
    assert.equal(alert?.textContent, arabicTranslations.account.pushNameRequired);
  });

  it('empty push name shows the English message in the English UI', async () => {
    const en = await loadEnglishTranslations();
    signIn('en');
    const dom = await render(el(AccountProfilePanel, {device, onDeviceUpdated: () => {}}));
    const button = dom.querySelector<HTMLButtonElement>('button[type="submit"]');
    assert.ok(button);
    act(() => button.click());
    assert.equal(dom.querySelector('[role="alert"]')?.textContent, en.account.pushNameRequired);
  });

  it('empty lookup target sets the localized required message instead of silence', async () => {
    const en = await loadEnglishTranslations();
    for (const [language, expected] of [
      ['ar', arabicTranslations.account.lookupTargetRequired],
      ['en', en.account.lookupTargetRequired],
    ] as const) {
      signIn(language);
      let lookup: AccountLookup | null = null;
      function Probe() {
        lookup = useAccountLookup('synthetic-device');
        return null;
      }
      await render(el(Probe));
      act(() => lookup!.runLookup('   '));
      assert.equal(lookup!.lookupError, expected);
      act(() => root?.unmount());
      container?.remove();
      root = null;
      container = null;
    }
  });

  it('clearing the lookup target asks for the required message, submit stays enabled', async () => {
    signIn('ar');
    const calls: string[] = [];
    const lookup = {
      lookupMode: 'info',
      isPreviewAvatar: false,
      isCommunityAvatar: false,
      lookupError: null,
      businessNotFound: false,
      userInfoResult: null,
      checkResult: null,
      avatarResult: null,
      businessResult: null,
      lookupMutation: {isPending: false},
      runLookup: (target: string) => calls.push(target),
      clearLookupError: () => {},
      setLookupMode: () => {},
      setIsPreviewAvatar: () => {},
      setIsCommunityAvatar: () => {},
    } as unknown as AccountLookup;
    let target = '966500000001';
    const dom = await render(
      el(AccountLookupDetail, {
        deviceId: 'synthetic-device',
        lookupTarget: target,
        selectedContactName: '',
        onLookupTargetChange: (v: string) => { target = v; },
        onClearSelectedContactName: () => {},
        onBack: () => {},
        canReadChats: false,
        lookup,
      }),
    );
    const input = dom.querySelector<HTMLInputElement>('form input[dir="ltr"]');
    const button = dom.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(input && button);
    assert.equal(button.disabled, false);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, '');
      input.dispatchEvent(new window.Event('input', {bubbles: true}));
    });
    assert.equal(target, '');
    assert.deepEqual(calls, ['']);
  });

  it('API calls carry Accept-Language matching the UI language', async () => {
    for (const language of ['ar', 'en'] as const) {
      signIn(language);
      let seen: unknown;
      await http.get('/synthetic', {
        adapter: async (config) => {
          seen = config.headers['Accept-Language'];
          return {data: {}, status: 200, statusText: 'OK', headers: {}, config};
        },
      });
      assert.equal(seen, language);
    }
  });
});
