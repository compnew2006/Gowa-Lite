import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import type {RegistryDevice} from '../src/api/types.ts';
import {
  AccountListSelect,
  filterAccountListDevices,
} from '../src/features/accounts/account-list-select.tsx';

/**
 * Misc accounts must render as a LIST of standard account rows (see
 * AccountRowButton / AccountsPage), not as a dropdown widget.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and React-rendered
 * nodes carry __reactFiber$ trees whose inspection never finishes (the test
 * file hangs and can OOM). Compare with assert.ok(a === b) instead.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function makeDevice(overrides: Partial<RegistryDevice> & {id: string}): RegistryDevice {
  return {
    phone_number: '966500000001',
    display_name: undefined,
    alias: undefined,
    resolved_name: undefined,
    state: 'logged_in',
    jid: '966500000001@s.whatsapp.net',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const devices: RegistryDevice[] = [
  makeDevice({
    id: 'sales-1',
    resolved_name: 'مبيعات 1',
    phone_number: '966554840026',
    jid: '966554840026@s.whatsapp.net',
    state: 'logged_in',
  }),
  makeDevice({
    id: 'support-2',
    resolved_name: 'دعم 2',
    phone_number: '966500000002',
    jid: '966500000002@s.whatsapp.net',
    state: 'disconnected',
  }),
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

async function renderList(
  selectedDeviceId: string,
  onSelectDevice: (id: string) => void,
  listDevices: RegistryDevice[] = devices,
) {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    queryClient?.clear();
    container?.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
  });
  const tree = el(
    QueryClientProvider,
    {client: queryClient},
    el(AccountListSelect, {devices: listDevices, selectedDeviceId, onSelectDevice}),
  );
  await act(async () => {
    root!.render(tree);
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  root = null;
  container = null;
  queryClient = null;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  queryClient?.clear();
  container?.remove();
  root = null;
  container = null;
  queryClient = null;
});

function hasClass(el: Element, cls: string): boolean {
  return el.className.split(/\s+/).includes(cls);
}

function rowButtons(): HTMLButtonElement[] {
  return Array.from(container!.querySelectorAll('ul li button'));
}

function typeSearch(value: string) {
  const input = container!.querySelector('input[type="search"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', {bubbles: true}));
}

describe('misc accounts render as a list, not a widget (MISC-ACCOUNTS-LIST)', () => {
  it('renders one standard row per account and no dropdown widget', async () => {
    await renderList('sales-1', () => {});

    // No <select> widget anywhere in the account picker.
    assert.ok(container!.querySelector('select') === null);
    const rows = rowButtons();
    assert.equal(rows.length, 2);

    // Standard row content: name, mono device id, phone, coloured state label.
    const text = container!.textContent ?? '';
    assert.ok(text.includes('مبيعات 1'));
    assert.ok(text.includes('دعم 2'));
    assert.ok(text.includes('sales-1'));
    assert.ok(text.includes('support-2'));
    assert.ok(text.includes('966554840026'));
    assert.ok(text.includes('966500000002'));
    assert.ok(text.includes('متصل ومسجل'));
    assert.ok(text.includes('غير متصل'));
    // Standard avatar size and selected-row highlight (accounts.tsx).
    assert.ok(container!.querySelector('.size-11') !== null);
    assert.ok(hasClass(rows[0], 'bg-secondary'));
    assert.ok(!hasClass(rows[1], 'bg-secondary'));
    assert.ok(hasClass(rows[1], 'hover:bg-secondary/60'));
    // Section header shows the account count, like the accounts page.
    assert.ok(text.includes('2'));
  });

  it('clicking a row selects that device', async () => {
    const selected: string[] = [];
    await renderList('sales-1', (id) => {
      selected.push(id);
    });

    const rows = rowButtons();
    await act(async () => {
      rows[1].click();
    });
    assert.equal(selected.length, 1);
    // Stage 6 (multi-gateway): rows emit the scoped `connection::device`
    // key — the fixture devices carry no connection, so the key is
    // '::support-2'. Callers (misc.tsx) parse it back via
    // setSelectedDeviceId.
    assert.equal(selected[0], '::support-2');
  });

  it('search narrows the list and shows the no-matches state', async () => {
    await renderList('sales-1', () => {});

    await act(async () => {
      typeSearch('دعم');
    });
    assert.equal(rowButtons().length, 1);
    assert.ok((container!.textContent ?? '').includes('دعم 2'));

    await act(async () => {
      typeSearch('zzz-no-such-account');
    });
    assert.equal(rowButtons().length, 0);
    assert.ok((container!.textContent ?? '').includes('لا توجد حسابات مطابقة'));
  });

  it('shows the offline notice when the active account is disconnected', async () => {
    await renderList('support-2', () => {});

    assert.ok((container!.textContent ?? '').includes('غير متصل حاليًا'));
  });

  it('filterAccountListDevices matches name/alias/id/phone/JID, never leaks', () => {
    assert.equal(filterAccountListDevices(devices, '').length, 2);
    assert.equal(filterAccountListDevices(devices, 'مبيعات').length, 1);
    assert.equal(filterAccountListDevices(devices, 'support-2').length, 1);
    assert.equal(filterAccountListDevices(devices, '966500000002').length, 1);
    assert.equal(
      filterAccountListDevices(devices, '966554840026@s.whatsapp.net').length,
      1,
    );
    assert.equal(filterAccountListDevices(devices, 'zzz').length, 0);
    const aliased = [makeDevice({id: 'x-1', alias: 'المكتبة', state: 'logged_in'})];
    assert.equal(filterAccountListDevices(aliased, 'المكتبة').length, 1);
  });

  it('misc uses the shared row component and no dropdown for accounts', () => {
    const misc = readSource('src/pages/misc.tsx');
    const list = readSource('src/features/accounts/account-list-select.tsx');
    const row = readSource('src/features/accounts/account-row.tsx');
    const accounts = readSource('src/pages/accounts.tsx');

    assert.ok(misc.includes('<AccountListSelect'));
    assert.ok(!misc.includes('SidebarAccountSelect'));
    // The only <select> left in misc is the discover directory-view filter,
    // not an account switcher.
    assert.equal(misc.split('<select').length - 1, 1);
    assert.ok(misc.includes('directoryViewLabel'));
    // One row implementation shared by both screens (no second copy).
    assert.ok(list.includes('AccountRowButton'));
    assert.ok(accounts.includes('<AccountRowButton'));
    assert.ok(row.includes('size-11'));
    assert.ok(row.includes('text-[14.5px] font-medium'));
    assert.ok(row.includes('accountStateToneClass'));
    assert.ok(row.includes('accountDotTone'));
    assert.ok(row.includes("font-mono text-[11px]"));
    // The old dropdown widget stays only on the account page (out of scope).
    assert.ok(readSource('src/pages/account.tsx').includes('SidebarAccountSelect'));
    // Switching accounts still resets the status selection and the status
    // list still follows the active device only.
    assert.ok(misc.includes('setSelectedStatusGroupKey(null)'));
    // Task 2.7 (U13): the statuses key is tagged with the scoped pair,
    // not the bare device id — the same device id on two gateways must
    // not share one cached list.
    assert.ok(misc.includes("queryKey: ['misc-statuses', statusesKey]"));
    assert.ok(misc.includes('const statusesKey = scopedDeviceKey(connectionId, deviceId)'));
  });
});
