import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  filterExistingDeviceIds,
  findAccountByDeviceKey,
} from '../src/lib/active-device.ts';

/**
 * Task 2.2 (U3) — a saved chat filter is pruned on reload because the
 * saved ids are scoped `connection::device` keys while the "known"
 * devices were compared as bare ids. The prune must compare pairs:
 * a scoped key survives only when its exact pair still exists, and a
 * legacy bare id survives only when it names exactly one available
 * device (an ambiguous bare id is dropped — the operator must pick a
 * connection, the same rule as everywhere else).
 *
 * The split-pane label has the same mismatch: it looked the pane's
 * scoped key up by bare id and fell back to showing the raw key.
 * Written RED before the fix.
 */
describe('saved-chat-filter (U3)', () => {
  it('keeps a scoped saved id when its exact pair is available', () => {
    assert.deepEqual(filterExistingDeviceIds(['connB::d1'], ['connA::d1', 'connB::d1']), [
      'connB::d1',
    ]);
  });

  it('drops a scoped saved id when only the other connection has the device', () => {
    assert.deepEqual(filterExistingDeviceIds(['connB::d1'], ['connA::d1']), []);
  });

  it('keeps both scoped ids when both pairs are available', () => {
    assert.deepEqual(
      filterExistingDeviceIds(['connA::d1', 'connB::d1', 'gone'], ['connA::d1', 'connB::d1']),
      ['connA::d1', 'connB::d1'],
    );
  });

  it('drops a legacy bare id when it names two available devices', () => {
    assert.deepEqual(filterExistingDeviceIds(['d1'], ['connA::d1', 'connB::d1']), []);
  });

  it('keeps a legacy bare id when it names exactly one available device', () => {
    assert.deepEqual(filterExistingDeviceIds(['d1'], ['connA::d1']), ['d1']);
  });

  it('resolves a split-pane scoped key to the account on that connection', () => {
    const accounts = [
      {id: 'd1', display_name: 'Line A', connection_id: 'connA', connection_name: 'Gateway A'},
      {id: 'd1', display_name: 'Line B', connection_id: 'connB', connection_name: 'Gateway B'},
    ];
    assert.deepEqual(findAccountByDeviceKey(accounts, 'connB::d1'), accounts[1]);
    assert.deepEqual(findAccountByDeviceKey(accounts, 'connA::d1'), accounts[0]);
    assert.equal(findAccountByDeviceKey(accounts, 'connC::d1'), undefined);
  });
});
