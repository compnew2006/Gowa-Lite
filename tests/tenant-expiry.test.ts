import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  daysUntilExpiry,
  isTenantExpiredError,
  isWithinExpiryWarning,
} from '../src/lib/tenant-expiry.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';

// F-9: 7-day countdown window + translated expiry screen keys in
// both catalogues (never the raw server message / tenant UUID).
describe('tenant expiry helpers (F-9)', () => {
  const now = new Date('2026-12-14T12:00:00Z');

  it('counts whole days rounded up', () => {
    assert.equal(daysUntilExpiry('2026-12-15T12:00:00Z', now), 1);
    assert.equal(daysUntilExpiry('2026-12-21T12:00:00Z', now), 7);
    assert.equal(daysUntilExpiry('2026-12-14T13:00:00Z', now), 1);
    assert.equal(daysUntilExpiry('2026-12-13T12:00:00Z', now), -1);
    assert.equal(daysUntilExpiry(null, now), null);
    assert.equal(daysUntilExpiry(undefined, now), null);
    assert.equal(daysUntilExpiry('not-a-date', now), null);
  });

  it('warns only inside the last 7 live days', () => {
    assert.equal(isWithinExpiryWarning('2026-12-15T12:00:00Z', now), true);
    assert.equal(isWithinExpiryWarning('2026-12-21T12:00:00Z', now), true);
    assert.equal(isWithinExpiryWarning('2026-12-22T12:00:00Z', now), false);
    assert.equal(isWithinExpiryWarning('2026-12-13T12:00:00Z', now), false);
    assert.equal(isWithinExpiryWarning(null, now), false);
  });

  it('detects the TENANT_EXPIRED code', () => {
    assert.equal(isTenantExpiredError({code: 'TENANT_EXPIRED'}), true);
    assert.equal(isTenantExpiredError({code: 'FORBIDDEN'}), false);
    assert.equal(isTenantExpiredError(null), false);
  });

  it('expiry screen + countdown keys exist in AR and EN', async () => {
    const en = await loadEnglishTranslations();
    for (const key of [
      'title',
      'body',
      'expiredOn',
      'renew',
      'logout',
      'backToLogin',
      'countdownOne',
      'countdownTwo',
      'countdownFew',
      'countdownMany',
    ] as const) {
      assert.ok(arabicTranslations.expiry[key], `ar expiry.${key}`);
      assert.ok(en.expiry[key], `en expiry.${key}`);
    }
    assert.match(arabicTranslations.expiry.expiredOn, /\{date\}/);
    assert.match(en.expiry.countdownFew, /\{days\}/);
  });
});
