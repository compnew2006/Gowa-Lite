import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  MIXED_CONNECTION_FILTER_VALUE,
  connectionFilterValue,
} from '../src/lib/connection-filter.ts';

/**
 * Task 2.11 (U15, first half only) — the chat-list connection filter
 * must say what it is showing: when the device selection spans two
 * gateways, the dropdown used to fall back to '' and display
 * "All connections" while the list was actually filtered. The helper
 * returns a `__mixed__` sentinel for that case so the toolbar can show
 * a "Multiple connections" option instead.
 *
 * Written RED before the fix.
 */
describe('connection filter value (U15)', () => {
  it('empty selection is the "all" value', () => {
    assert.equal(connectionFilterValue([]), '');
  });

  it('one connection, one or more devices, returns that connection', () => {
    assert.equal(connectionFilterValue(['connA::d1']), 'connA');
    assert.equal(connectionFilterValue(['connA::d1', 'connA::d2']), 'connA');
  });

  it('devices on two connections return the mixed sentinel', () => {
    assert.equal(
      connectionFilterValue(['connA::d1', 'connB::d1']),
      MIXED_CONNECTION_FILTER_VALUE,
    );
    assert.equal(MIXED_CONNECTION_FILTER_VALUE, '__mixed__');
  });

  it('an unparseable (legacy bare) id falls back to "all"', () => {
    assert.equal(connectionFilterValue(['d1']), '');
  });
});
