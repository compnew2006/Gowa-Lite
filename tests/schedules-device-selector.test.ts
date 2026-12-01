import './schedule-account-line-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {DeviceSelectorBar, useActiveDevice} from '../src/components/device-selector-bar.tsx';
import type {RegistryDevice} from '../src/api/types.ts';
import {saveActiveDevicePair} from '../src/lib/active-device.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Task 2.3 (U4) — the schedules page's device selector still uses bare
 * ids: two connections sharing one device id collapse into one option
 * (duplicate React keys), the label names no connection, and the
 * selected-device fallback picks the first match. Mirror
 * SidebarAccountSelect: scoped `connection::device` option values +
 * connection name in the label, and a pair-aware selectedDevice.
 *
 * Rendered with React 19 + jsdom (no JSX). Never compare DOM nodes with
 * assert.equal/deepEqual — compare strings/booleans only.
 * Written RED before the fix.
 */
const deviceA: RegistryDevice = {
  id: 'd1',
  phone_number: '966500000001',
  display_name: 'Line A',
  alias: '',
  resolved_name: 'Line A',
  state: 'logged_in',
  created_at: '',
  connection_id: 'connA',
  connection_name: 'Gateway A',
};

const deviceB: RegistryDevice = {
  id: 'd1',
  phone_number: '966500000002',
  display_name: 'Line B',
  alias: '',
  resolved_name: 'Line B',
  state: 'logged_in',
  created_at: '',
  connection_id: 'connB',
  connection_name: 'Gateway B',
};

const devices = [deviceA, deviceB];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let probeSelected: RegistryDevice | null | undefined;

function Probe() {
  const deviceState = useActiveDevice();
  probeSelected = deviceState.selectedDevice;
  return el(DeviceSelectorBar, {
    devices: deviceState.devices,
    selectedDevice: deviceState.selectedDevice,
    selectedDeviceId: deviceState.selectedDeviceId,
    onSelectDevice: deviceState.setSelectedDeviceId,
    isLoading: deviceState.isLoading,
    isFetching: deviceState.isFetching,
    error: deviceState.error,
    onRefresh: () => {},
  });
}

function makeQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {queries: {staleTime: Infinity, retry: false, gcTime: 0}},
  });
  client.setQueryData(['devices', ''], devices);
  return client;
}

async function flushTimers() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function renderProbe() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = makeQueryClient();
  await act(async () => {
    root!.render(
      el(MemoryRouter, {}, el(QueryClientProvider, {client}, el(Probe, {}))),
    );
  });
  await flushTimers();
}

function deviceSelect(): HTMLSelectElement {
  const select = document.querySelector('#active-device-select') as HTMLSelectElement | null;
  assert.ok(select, 'active device select renders');
  return select;
}

describe('schedules-device-selector (U4)', () => {
  beforeEach(() => {
    useAuthStore.setState({language: 'ar', user: null, status: 'unauthenticated'});
    window.localStorage.clear();
    probeSelected = undefined;
    // The operator saved the B pair last time.
    saveActiveDevicePair('connB', 'd1');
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

  it('shows one option per connection, with the connection name in the label', async () => {
    await renderProbe();
    const select = deviceSelect();
    const options = Array.from(select.options);
    assert.equal(options.length, 2, 'the shared id must not collapse into one option');
    assert.deepEqual(
      options.map((o) => o.value).sort(),
      ['connA::d1', 'connB::d1'],
    );
    assert.ok(options[0]?.textContent?.includes('Gateway A'), options[0]?.textContent ?? '');
    assert.ok(options[1]?.textContent?.includes('Gateway B'), options[1]?.textContent ?? '');
  });

  it('selects the saved pair and resolves selectedDevice to that connection', async () => {
    await renderProbe();
    assert.equal(deviceSelect().value, 'connB::d1');
    assert.ok(probeSelected, 'selectedDevice resolves');
    assert.equal(probeSelected?.connection_id, 'connB');
    assert.equal(probeSelected?.connection_name, 'Gateway B');
  });
});
