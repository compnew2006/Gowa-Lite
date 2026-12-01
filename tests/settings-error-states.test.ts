import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {GowaConnectionsManager} from '../src/features/settings/gowa-connections-manager.tsx';
import {CannedResponsesForm} from '../src/features/settings/canned-responses-form.tsx';
import {InboxPolicyForm} from '../src/features/settings/inbox-policy-form.tsx';
import {CreateDeviceDialog} from '../src/features/accounts/create-device-dialog.tsx';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Task 2.8 (U9) — settings forms hide load failures as "empty": the
 * gateways manager never reads `isError` (a failed list looks like "no
 * connections yet"), the canned-responses list renders its empty state
 * on error, the inbox-policy save stays enabled while the real policy
 * never loaded (saving then overwrites it with defaults), and the
 * create-device dialog reports a failed connections fetch as "no
 * enabled connection". Each surface must show an explicit error state
 * (+ retry where it refetches) and, for the policy, keep save disabled
 * until the real policy loads.
 *
 * The failing queries are written into the QueryClient cache in their
 * error state SYNCHRONOUSLY (build + setState, no fetch).
 *
 * Review fix (2.8 race) — the flakiness has TWO causes, both verified
 * against the installed @tanstack/query-core, and `gcTime` was only the
 * rarer one:
 *
 * 1. Mount refetch (the common one): a seeded error has NO data, so
 *    `isStaleByTime` returns true for ANY staleTime, and the observer
 *    refetches on mount. The 'fetch' dispatch then resets the query to
 *    `pending` with NO error (see `fetchState` in query-core: "if data
 *    is undefined, the query is also reset to 'pending' with no
 *    error"), so during the real XHR window the error banner is gone
 *    and the component shows its defaults/loading state instead. The
 *    XHR to http://localhost fails at a load-dependent moment, so the
 *    failure moved between tests run to run (gateways manager, then
 *    create-device dialog, then inbox policy — 2 failures in 10 runs
 *    after the gcTime change alone). The gate is `shouldLoadOnMount`:
 *    an errored query is skipped on mount iff `retryOnMount: false` —
 *    so the client below sets it, and the seeded error is never
 *    refetched on mount. (That is also why `staleTime: Infinity` alone
 *    could never help: the dataless check runs before staleTime is
 *    read.)
 * 2. GC timer: the old `gcTime: 0` armed a collection timer the moment
 *    the entry was built, which could fire before the React 19 commit.
 *    `gcTime: Infinity` schedules no timer at all — which also removes
 *    the old reason for `gcTime: 0` (the default 5-minute GC timer kept
 *    the file's process alive for minutes): with no timer scheduled,
 *    the process exits promptly.
 * 3. The `enabled` flip (create-device dialog ONLY — proven with a
 *    throwaway probe, then deleted): that dialog's connections query
 *    uses `enabled: open`, so opening it flips enabled false→true and
 *    `QueryObserver.updateOptions` fires a REAL fetch via
 *    `shouldFetchOptionally` (`prevOptions.enabled === false` + stale
 *    dataless query) — `retryOnMount` cannot stop it, because this is
 *    not a mount fetch. The probe showed `status: "pending",
 *    fetchStatus: "fetching"` right after the click, the banner gone
 *    while it flew, and the query settling back to `error` ~200ms
 *    later when the localhost XHR failed. That is correct production
 *    behaviour (the dialog SHOULD fetch live connections on open), so
 *    the test — not the component — is fixed: the dialog test waits
 *    for the query to SETTLE back to error (`waitForSettledError`)
 *    instead of asserting after a fixed 10ms that sometimes lands
 *    inside the in-flight window. The other three forms have no
 *    `enabled` toggle, so their seeded errors cannot refetch.
 *    Refinement (caught by run 21 of the 40-run loop): the cache
 *    settles BEFORE React re-renders the banner — polling the cache
 *    can return while the DOM still shows the loading state. So the
 *    dialog test waits for the RENDERED banner text itself
 *    (`waitForText`), not just the cache state.
 *
 * Written RED before the fix. DOM parts use React 19 + jsdom (no JSX);
 * compare strings only, never DOM nodes.
 */
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function makeFailingClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: Infinity},
    },
  });
  // The manager also reads the shared devices query — keep it quiet.
  client.setQueryData(['devices', ''], []);
  return client;
}

function seedError(client: QueryClient, queryKey: readonly unknown[]) {
  // Synchronous error-state seeding (see the header comment): the
  // entry must exist before render() mounts the component, with no
  // await in between. With gcTime: Infinity no collection timer can
  // fire in that gap, so the seeded error survives until the mount's
  // observer takes over the entry.
  const query = client.getQueryCache().build(client, {queryKey});
  query.setState({
    status: 'error',
    error: new Error('gateway boom'),
    fetchStatus: 'idle',
    errorUpdatedAt: Date.now(),
  });
}

async function render(element: React.ReactElement, client: QueryClient) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el(MemoryRouter, {}, el(QueryClientProvider, {client}, element)));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

/**
 * Wait until the query has settled back to an idle error state (see
 * header cause 3: the dialog test's click starts a real fetch that
 * must finish first — the localhost XHR always fails fast, so the
 * bound is generous). Polling for the settled state, not a fixed
 * sleep, is what makes the dialog test deterministic.
 */
async function waitForSettledError(
  client: QueryClient,
  queryKey: readonly unknown[],
  timeoutMs = 1000,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    const state = client.getQueryState(queryKey);
    if (state?.status === 'error' && state.fetchStatus === 'idle') return;
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `query ${JSON.stringify(queryKey)} did not settle to error within ${timeoutMs}ms ` +
          `(status=${state?.status}, fetchStatus=${state?.fetchStatus})`,
      );
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

/**
 * Wait until the RENDERED text appears in the DOM. The cache settles
 * before React re-renders (see header cause 3), so a cache-only wait
 * can return while the DOM still shows the loading state — the dialog
 * test must wait for the banner text itself.
 */
async function waitForText(text: string, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if ((document.body.textContent ?? '').includes(text)) return;
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `text ${JSON.stringify(text)} did not appear within ${timeoutMs}ms; ` +
          `body was: ${(document.body.textContent ?? '').slice(0, 200)}`,
      );
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

function bodyText(): string {
  return document.body.textContent ?? '';
}

describe('settings-error-states (U9)', () => {
  beforeEach(() => {
    useAuthStore.setState({language: 'ar', user: null, status: 'unauthenticated'});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    document.body.innerHTML = '';
  });

  it('gateways manager shows a load error with retry, not the empty list', async () => {
    const client = makeFailingClient();
    seedError(client, ['gowa-connections']);
    await render(el(GowaConnectionsManager, {canWrite: false}), client);
    // Settle first: if any path refetched (see header causes), the
    // assertion must run on the settled error, never mid-flight.
    await waitForSettledError(client, ['gowa-connections']);
    const text = bodyText();
    assert.ok(text.includes('تعذّر تحميل الاتصالات'), text);
    assert.ok(!text.includes('لا توجد اتصالات بعد'), text);
    assert.ok(text.includes('إعادة المحاولة'), text);
  });

  it('canned responses show a load error, not the empty state', async () => {
    const client = makeFailingClient();
    seedError(client, ['canned-responses']);
    await render(el(CannedResponsesForm, {canWrite: true}), client);
    await waitForSettledError(client, ['canned-responses']);
    const text = bodyText();
    assert.ok(text.includes('تعذّر تحميل الردود الجاهزة'), text);
    assert.ok(!document.querySelector('[data-testid="canned-responses-empty"]'), 'empty state must not render');
  });

  it('inbox policy shows a load error and keeps save disabled', async () => {
    const client = makeFailingClient();
    seedError(client, ['inbox-policy']);
    await render(el(InboxPolicyForm, {canWrite: true}), client);
    await waitForSettledError(client, ['inbox-policy']);
    const text = bodyText();
    assert.ok(text.includes('تعذّر تحميل سياسة الصندوق'), text);
    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      (button.textContent ?? '').includes('حفظ سياسة الصندوق'),
    ) as HTMLButtonElement | undefined;
    assert.ok(saveButton, 'save button renders');
    assert.equal(saveButton.disabled, true, 'save must stay disabled until the real policy loads');
  });

  it('create-device dialog distinguishes a load failure from "no enabled connection"', async () => {
    const client = makeFailingClient();
    seedError(client, ['gowa-connections']);
    await render(el(CreateDeviceDialog, {}), client);
    // Open the dialog via its trigger button (non-compact: labelled by text).
    const trigger = Array.from(document.querySelectorAll('button')).find((button) =>
      (button.textContent ?? '').includes('إضافة حساب'),
    ) as HTMLButtonElement | undefined;
    assert.ok(trigger, 'dialog trigger renders');
    await act(async () => {
      trigger.click();
    });
    // Cause 3 (see header): opening the dialog flips its query
    // `enabled` false→true and starts a real fetch; assert only once
    // it has settled back to error AND React has rendered the banner
    // — the cache settles before the DOM does.
    await waitForSettledError(client, ['gowa-connections']);
    await waitForText('تعذّر تحميل الاتصالات');
    const text = bodyText();
    assert.ok(text.includes('تعذّر تحميل الاتصالات'), text);
    assert.ok(!text.includes('لا يوجد اتصال مفعّل'), text);
  });
});
