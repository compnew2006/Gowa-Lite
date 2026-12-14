import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {isValidDeviceName} from '../src/lib/device-name.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';

// F-10 first-run traps:
// 1. The setup page offered a dead "gowa server" section: the unified
//    server ignores gowa_* on POST /auth/setup and the connection test
//    needs an authenticated settings:write session (401 pre-setup).
// 2. The account-name examples were Arabic while the server only
//    accepts English device names (^[A-Za-z][A-Za-z0-9 _-]*$).
// 3. Platform admin showed "add tenant" before any plan existed, but
//    tenant creation requires a plan.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('first-run (F-10)', () => {
  it('device-name rule mirrors the server regex', () => {
    assert.equal(isValidDeviceName('Riyadh Sales'), true);
    assert.equal(isValidDeviceName('sales-1'), true);
    assert.equal(isValidDeviceName('Customer Support - Main'), true);
    assert.equal(isValidDeviceName('مبيعات الرياض'), false);
    assert.equal(isValidDeviceName('1sales'), false);
    assert.equal(isValidDeviceName(''), false);
    assert.equal(isValidDeviceName(' sales'), false);
  });

  it('setup page has no dead gowa section and sends no gowa_* fields', () => {
    const setup = read('src/pages/setup.tsx');
    assert.doesNotMatch(setup, /gowa_url|gowa_name|gowa_username|gowa_password/);
    assert.doesNotMatch(setup, /testGowaSettings/);
    const auth = read('src/api/requests/auth.ts');
    assert.doesNotMatch(auth, /gowa_url|gowa_name|gowa_username|gowa_password/);
  });

  it('account-name examples are English in both catalogues', async () => {
    const en = await loadEnglishTranslations();
    for (const t of [arabicTranslations, en]) {
      // The example name after the "e.g.:" prefix must itself pass
      // the server rule — an Arabic example was the trap.
      for (const placeholder of [
        t.accounts.displayNamePlaceholder,
        t.accounts.aliasPlaceholder,
      ]) {
        const example = placeholder.replace(/^[^:]*:\s*/, '').replace(/^e\.g\.\s*/, '').trim();
        assert.equal(isValidDeviceName(example), true, placeholder);
      }
      assert.ok(t.accounts.nameEnglishHint);
      assert.ok(t.accounts.nameInvalid);
    }
  });

  it('first-run step keys exist in AR and EN', async () => {
    const en = await loadEnglishTranslations();
    for (const t of [arabicTranslations, en]) {
      assert.ok(t.setup.stepsTitle);
      assert.ok(t.setup.stepAdmin);
      assert.ok(t.setup.stepPlan);
      assert.ok(t.setup.stepTenant);
      assert.ok(t.setup.stepAccount);
      assert.ok(t.platformAdmin.firstRunTitle);
      assert.ok(t.platformAdmin.firstRunPlanFirst);
      assert.ok(t.platformAdmin.needPlanFirst);
    }
  });

  it('platform admin gates tenant creation on an existing plan', () => {
    const page = read('src/pages/platform-admin.tsx');
    assert.match(page, /sellablePlans\.length === 0/);
    assert.match(page, /firstRunTitle/);
  });
});
