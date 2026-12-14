import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {planLimitsValid} from '../src/lib/plan-limits.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';

// F-8: plan limits are soft/advisory and 0 = unlimited, but an empty
// field silently becoming 0 granted unlimited by accident.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('plan limits (F-8)', () => {
  it('explicit zero (unlimited) and positive limits pass', () => {
    assert.equal(planLimitsValid(['0', '5', '1073741824', '0']), true);
    assert.equal(planLimitsValid([' 3 ']), true);
  });

  it('empty, blank, signed, or decimal fields are rejected', () => {
    for (const bad of ['', ' ', '-1', '1.5', 'abc', '1e3']) {
      assert.equal(planLimitsValid(['5', bad]), false, JSON.stringify(bad));
    }
  });

  it('plan and trial submits guard with the helper and a localized error', async () => {
    const page = read('src/pages/platform-admin.tsx');
    assert.match(page, /planLimitsValid\(\[/);
    assert.equal(page.match(/limitRequired/g)?.length, 2);
    const en = await loadEnglishTranslations();
    assert.ok(arabicTranslations.platformAdmin.limitRequired);
    assert.ok(en.platformAdmin.limitRequired);
  });
});
