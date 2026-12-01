import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  flattenAllowedConnectionDevices,
  type ConnectionDevicesResult,
} from '../server/services/connection-device-list.ts';

// المرحلة 5، مهمة 5.10 (A11) — توصيف توحيد تشكيل قائمة الأجهزة
// لكل اتصال.
// قبل التوحيد كان الموقعان في `server/services/device-accounts-handlers.ts`
// (`listUnifiedAccounts` و`listDevices`) يعيدان صياغة الهيكل نفسه:
// `perConnection.flatMap(entry => filterAllowedDevices(user,
// entry.devices).map(...))` مع اختلاف تعيين كل جهاز فقط. المساعد
// المشترك يستخرج الهيكل؛ التعيين يبقى lambda في كل موقع.
// نفس المدخلات → نفس المخرجات، بما فيها ترتيب الاتصالات والأجهزة
// ووسم كل جهاز باتصاله.

const summaryShape = (
  device: {id: string; connection_id: string},
  entry: ConnectionDevicesResult,
) => ({
  id: device.id,
  connection_id: entry.connectionId,
  connection_name: entry.connectionName,
  source: entry.source,
  connection_status: entry.connection_status,
});

function entry(
  connectionId: string,
  devices: Array<{id: string; state?: 'connected' | 'disconnected'}>,
  extra: Partial<ConnectionDevicesResult> = {},
): ConnectionDevicesResult {
  return {
    connectionId,
    connectionName: `conn-${connectionId}`,
    devices: devices.map((d) => ({
      id: d.id,
      state: d.state ?? 'connected',
      created_at: '',
      connection_id: connectionId,
    })),
    source: 'live',
    connection_status: 'connected',
    ...extra,
  };
}

describe('per-connection helpers (phase 5, task 5.10 / A11)', () => {
  it('flattens every connection in order, tagging each device with its connection', () => {
    const perConnection = [
      entry('connA', [{id: 'd1'}, {id: 'd2'}]),
      entry('connB', [{id: 'd1'}], {source: 'cached', connection_status: 'unreachable'}),
    ];
    const out = flattenAllowedConnectionDevices(
      {allowed_device_ids: [], allowed_device_pairs: []},
      perConnection,
      summaryShape,
    );
    assert.deepEqual(out, [
      {id: 'd1', connection_id: 'connA', connection_name: 'conn-connA', source: 'live', connection_status: 'connected'},
      {id: 'd2', connection_id: 'connA', connection_name: 'conn-connA', source: 'live', connection_status: 'connected'},
      {id: 'd1', connection_id: 'connB', connection_name: 'conn-connB', source: 'cached', connection_status: 'unreachable'},
    ]);
  });

  it('the same bare device id on two connections stays two entries', () => {
    const perConnection = [entry('connA', [{id: 'd1'}]), entry('connB', [{id: 'd1'}])];
    const out = flattenAllowedConnectionDevices(
      {allowed_device_ids: [], allowed_device_pairs: []},
      perConnection,
      (device, e) => `${e.connectionId}::${device.id}`,
    );
    assert.deepEqual(out, ['connA::d1', 'connB::d1']);
  });

  it('a pair-restricted user sees only the exact (connection, device) pair', () => {
    const perConnection = [
      entry('connA', [{id: 'd1'}, {id: 'd2'}]),
      entry('connB', [{id: 'd1'}]),
    ];
    const out = flattenAllowedConnectionDevices(
      {allowed_device_ids: [], allowed_device_pairs: ['connA::d1']},
      perConnection,
      (device, e) => `${e.connectionId}::${device.id}`,
    );
    assert.deepEqual(out, ['connA::d1']);
  });

  it('a bare-id legacy user sees nothing from tagged per-connection entries', () => {
    const perConnection = [entry('connA', [{id: 'd1'}])];
    const out = flattenAllowedConnectionDevices(
      {allowed_device_ids: ['d1']},
      perConnection,
      (device, e) => `${e.connectionId}::${device.id}`,
    );
    assert.deepEqual(out, []);
  });

  it('empty per-connection input yields an empty list', () => {
    assert.deepEqual(
      flattenAllowedConnectionDevices({allowed_device_ids: [], allowed_device_pairs: []}, [], summaryShape),
      [],
    );
  });

  it('the mapping lambda receives the device and its entry', () => {
    const perConnection = [
      entry('connA', [{id: 'd1', state: 'disconnected'}], {
        source: 'cached',
        connection_status: 'disabled',
      }),
    ];
    const out = flattenAllowedConnectionDevices(
      {allowed_device_ids: [], allowed_device_pairs: []},
      perConnection,
      (device, e) => ({
        ...device,
        alias: `alias-${device.id}`,
        connection_id: e.connectionId,
        connection_name: e.connectionName,
        source: e.source,
        connection_status: e.connection_status,
      }),
    );
    assert.deepEqual(out, [
      {
        id: 'd1',
        state: 'disconnected',
        created_at: '',
        connection_id: 'connA',
        alias: 'alias-d1',
        connection_name: 'conn-connA',
        source: 'cached',
        connection_status: 'disabled',
      },
    ]);
  });
});
