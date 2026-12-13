import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {
  landingCopy,
  pickLocalized,
  planFeatureLines,
  planPriceLabel,
  signupErrorMessage,
  trialLimitLines,
} from '../src/features/landing/landing-copy.ts';
import type {PublicPlan} from '../src/api/contracts/public.ts';

const plan: PublicPlan = {
  id: 'p1', name_ar: 'الأساسية', name_en: '', features_ar: 'ميزة أ\nميزة ب', features_en: '',
  price_amount: 14900, price_currency: 'SAR', price_period: 'month', sort_order: 1,
  max_devices: 2, max_users: 0, storage_quota_bytes: 1073741824, disk_quota_bytes: 0,
  duration_days: 30,
};

describe('landing (PR4)', () => {
  it('display fields fall back to whichever language is filled', () => {
    assert.equal(pickLocalized('الأساسية', '', 'en'), 'الأساسية');
    assert.equal(pickLocalized('', 'Basic', 'ar'), 'Basic');
    assert.deepEqual(planFeatureLines(plan, 'en'), ['ميزة أ', 'ميزة ب']);
  });

  it('price renders minor units + period; unset price is contact-us', () => {
    assert.equal(planPriceLabel(plan, 'en'), '149 SAR / month');
    assert.equal(planPriceLabel({...plan, price_amount: 0}, 'ar'), landingCopy.ar.contactUs);
    assert.equal(planPriceLabel({...plan, price_amount: 9950, price_period: 'once'}, 'en'), '99.50 SAR one-time');
  });

  it('trial limits render 0 as unlimited in both languages', () => {
    const lines = trialLimitLines(
      {enabled: true, duration_days: 14, max_devices: 1, max_users: 0, storage_quota_bytes: 0, disk_quota_bytes: 0},
      'en',
    );
    assert.deepEqual(lines, ['WhatsApp numbers: 1', 'Users: Unlimited', 'Media storage: Unlimited']);
  });

  it('signup errors map AR/EN for the spec codes', () => {
    for (const code of ['TRIAL_DISABLED', 'USERNAME_TAKEN', 'RATE_LIMITED', 'VALIDATION_ERROR']) {
      assert.notEqual(signupErrorMessage(code, 'ar'), signupErrorMessage(code, 'en'));
      assert.ok(signupErrorMessage(code, 'ar').length > 0);
    }
    assert.equal(signupErrorMessage('WHATEVER', 'en'), landingCopy.en.errors.UNKNOWN);
  });

  it('landing is image-free and routed before login', () => {
    const page = readFileSync(new URL('../src/pages/landing.tsx', import.meta.url), 'utf8');
    const mockup = readFileSync(new URL('../src/features/landing/inbox-mockup.tsx', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    assert.ok(!/<img|background-image|url\(/.test(page + mockup), 'no images on the landing page');
    assert.match(app, /path="\/" element=\{<LandingPage \/>\}/);
    assert.match(app, /path="\/signup"/);
    assert.match(page, /getPublicPlans|submitSignup/);
  });

  it('product name lives in one pending-decision constant', () => {
    const ar = readFileSync(new URL('../src/lib/i18n.ts', import.meta.url), 'utf8');
    const en = readFileSync(new URL('../src/lib/i18n-en.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    assert.match(ar, /appName: PRODUCT\.nameAr/);
    assert.match(en, /appName: PRODUCT\.nameEn/);
    // Name not finalized in the static page title (owner decision pending).
    assert.ok(!/<title>[^<]*(Wasla|وصلة)/.test(html));
  });
});
