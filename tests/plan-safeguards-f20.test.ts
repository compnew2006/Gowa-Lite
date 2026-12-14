import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {
  GB_BYTES,
  bytesToGbInput,
  expiryEndOfDayIso,
  gbInputToBytes,
  isLimitLowered,
  loweredLimitLabels,
} from '../src/lib/plan-limits.ts';

describe('F-20 plan-edit safeguards', () => {
  it('quotas edit in GB and round-trip; empty/invalid rejected, 0 = unlimited', () => {
    assert.equal(bytesToGbInput(0), '0');
    assert.equal(bytesToGbInput(GB_BYTES), '1');
    assert.equal(bytesToGbInput(GB_BYTES / 2), '0.5');
    assert.equal(gbInputToBytes('1'), GB_BYTES);
    assert.equal(gbInputToBytes('0.5'), GB_BYTES / 2);
    assert.equal(gbInputToBytes('0'), 0);
    for (const bad of ['', ' ', '-1', 'abc', '1e3']) assert.equal(gbInputToBytes(bad), null, bad);
    assert.equal(gbInputToBytes(bytesToGbInput(3 * GB_BYTES)), 3 * GB_BYTES);
  });

  it('lowering detection: unlimited->number and number->smaller; raises pass', () => {
    assert.equal(isLimitLowered(0, 5), true);
    assert.equal(isLimitLowered(10, 5), true);
    assert.equal(isLimitLowered(5, 0), false);
    assert.equal(isLimitLowered(5, 10), false);
    assert.equal(isLimitLowered(5, 5), false);
    const labels = {maxDevices: 'devices', maxUsers: 'users', storageQuotaBytes: 'storage', diskQuotaBytes: 'disk'};
    assert.deepEqual(
      loweredLimitLabels(
        {maxDevices: 0, maxUsers: 10, storageQuotaBytes: GB_BYTES, diskQuotaBytes: 0},
        {maxDevices: 3, maxUsers: 10, storageQuotaBytes: GB_BYTES / 2, diskQuotaBytes: 0},
        labels,
      ),
      ['devices', 'storage'],
    );
  });

  it('expiry date is end of that local day, not midnight UTC', () => {
    const iso = expiryEndOfDayIso('2026-12-31');
    const d = new Date(iso);
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 11);
    assert.equal(d.getDate(), 31);
    assert.equal(d.getHours(), 23);
    assert.equal(d.getMinutes(), 59);
  });

  it('page wires GB fields, lowering confirm, assign confirm, end-of-day', () => {
    const page = readFileSync('src/pages/platform-admin.tsx', 'utf8');
    assert.doesNotMatch(page, /T00:00:00Z/);
    assert.match(page, /expiryEndOfDayIso\(tenantExpiry\)/);
    assert.match(page, /assignPlanConfirm/);
    assert.match(page, /lowerLimitsConfirm/);
    assert.match(page, /storageQuotaGb/);
  });
});
