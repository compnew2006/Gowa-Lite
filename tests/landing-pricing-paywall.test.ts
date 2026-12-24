import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {
  comparisonRows,
  formatPlanPriceAmount,
  landingCopy,
  landingFaqs,
  planLimitLines,
  planPriceLabel,
  planPriceParts,
  selectedPlanMessage,
} from '../src/features/landing/landing-copy.ts';
import type {PublicPlan, PublicTrial} from '../src/api/contracts/public.ts';

const plan: PublicPlan = {
  id: 'p1', name_ar: 'الأساسية', name_en: 'Basic', features_ar: 'ميزة أ', features_en: 'Feature A',
  price_amount: 149900, price_currency: 'SAR', price_period: 'month', sort_order: 1,
  max_devices: 2, max_users: 5, storage_quota_bytes: 1073741824, disk_quota_bytes: 2147483648,
  duration_days: 30,
};
const plan2: PublicPlan = {
  ...plan, id: 'p2', name_ar: 'المتقدمة', name_en: 'Advanced', price_amount: 0,
  max_devices: 0, max_users: 0, storage_quota_bytes: 0, disk_quota_bytes: 0, duration_days: 0,
};
const trial: PublicTrial = {
  enabled: true, duration_days: 14, max_devices: 1, max_users: 3,
  storage_quota_bytes: 1073741824, disk_quota_bytes: 0,
};

describe('landing pricing clarity (paywall principles)', () => {
  it('formats the amount with Intl grouping, preserving raw currency + period', () => {
    assert.equal(formatPlanPriceAmount(plan, 'en'), '1,499');
    assert.equal(formatPlanPriceAmount(plan, 'ar'), '1,499');
    assert.equal(formatPlanPriceAmount({...plan, price_amount: 9950}, 'en'), '99.50');
    assert.equal(formatPlanPriceAmount(plan2, 'en'), null);
    assert.deepEqual(planPriceParts(plan, 'en'), {amount: '1,499', currency: 'SAR', period: '/ month'});
    assert.deepEqual(planPriceParts(plan2, 'en'), {amount: null, currency: '', period: ''});
    assert.equal(planPriceLabel(plan, 'en'), '1,499 SAR / month');
    assert.equal(planPriceLabel(plan2, 'ar'), landingCopy.ar.contactUs);
    // Unset price is never called free.
    assert.ok(!/free|مجاني/.test(planPriceLabel(plan2, 'en') + planPriceLabel(plan2, 'ar')));
  });

  it('keeps plan duration out of the limits list (separate subline)', () => {
    for (const lang of ['ar', 'en'] as const) {
      const lines = planLimitLines(plan, lang);
      assert.equal(lines.length, 4);
      assert.ok(!lines.some((l) => l.includes('30')), lines.join(' | '));
    }
  });

  it('comparison rows come only from numeric plan fields', () => {
    const rows = comparisonRows([plan, plan2], 'en');
    assert.deepEqual(rows.map((r) => r.key), ['price', 'devices', 'users', 'storage', 'disk', 'duration']);
    assert.deepEqual(rows[0].values, ['1,499 SAR / month', 'Contact us']);
    assert.deepEqual(rows[1].values, ['2', 'Unlimited']);
    assert.deepEqual(rows[5].values, ['30 days', 'Not set']);
    const ar = comparisonRows([plan, plan2], 'ar');
    assert.equal(ar[0].values[1], landingCopy.ar.contactUs);
    assert.ok(ar.every((r) => r.label.length > 0 && r.values.length === 2));
    // No free-text feature matrix.
    assert.ok(!JSON.stringify(rows).includes('Feature A'));
  });

  it('selected-plan message names the plan and says signup starts the trial, not a purchase', () => {
    const en = selectedPlanMessage(plan, 'en');
    assert.match(en, /Basic/);
    assert.match(en, /1,499 SAR \/ month/);
    assert.match(en, /starts your free trial/);
    assert.match(en, /does not buy or select/);
    const ar = selectedPlanMessage(plan, 'ar');
    assert.match(ar, /الأساسية/);
    assert.match(ar, /التجربة المجانية/);
    assert.match(ar, /مش شراء|لا يشتري|مش بيختار/);
  });

  it('FAQ answers stay code-true and dynamic about the trial', () => {
    const en = landingFaqs(trial, 'en');
    assert.equal(en.length, 4);
    assert.match(en[0].a, /14/);
    assert.match(en[1].a, /does not buy or select/);
    const disabled = landingFaqs({...trial, enabled: false}, 'en');
    assert.ok(!/14-day|14 days/.test(disabled[0].a), disabled[0].a);
    const loading = landingFaqs(null, 'ar');
    assert.ok(loading[0].a.length > 0);
    for (const lang of ['ar', 'en'] as const) {
      const all = landingFaqs(trial, lang).map((f) => `${f.q} ${f.a}`).join(' ');
      assert.ok(!/refund|استرداد|SLA|ضريبة|VAT|خصم|discount/i.test(all), all);
    }
  });

  it('AR/EN parity for the new pricing copy', () => {
    for (const lang of ['ar', 'en'] as const) {
      const c = landingCopy[lang];
      assert.ok(c.featuresHeading.length > 0, lang);
      assert.ok(c.limitsHeading.length > 0, lang);
      assert.equal(c.trialTimeline.length, 4, lang);
      assert.ok(c.trialTimeline.every((s) => s.title.length > 0 && s.body.length > 0), lang);
      assert.ok(c.compareTitle.length > 0 && c.faqTitle.length > 0, lang);
      assert.ok(c.ctaDisabledReason.length > 0 && c.clearSelectedPlan.length > 0, lang);
    }
    assert.notEqual(landingCopy.ar.compareTitle, landingCopy.en.compareTitle);
    assert.notEqual(landingCopy.ar.faqTitle, landingCopy.en.faqTitle);
  });

  it('page wires trial strip, selection, comparison, FAQ, a11y and reduced motion', () => {
    const page = readFileSync(new URL('../src/pages/landing.tsx', import.meta.url), 'utf8');
    // Trial strip only when terms loaded + enabled.
    assert.match(page, /trial\?\.enabled && \(/);
    assert.match(page, /copy\.trialTimeline/);
    // Selected plan is UI state only; signup payload carries no plan id.
    assert.match(page, /selectedPlan/);
    assert.match(page, /selectedPlanMessage\(selectedPlan, lang\)/);
    assert.ok(!/plan_id/.test(page), 'no plan_id sent to signup');
    // Comparison only with 2+ plans, horizontally scrollable.
    assert.match(page, /plans\.length >= 2/);
    assert.match(page, /comparisonRows\(plans, lang\)/);
    assert.match(page, /overflow-x-auto/);
    // FAQ + section labelling + disabled reason + reduced motion.
    assert.match(page, /landingFaqs\(trial, lang\)/);
    assert.match(page, /aria-labelledby="pricing-title"/);
    assert.match(page, /aria-describedby=\{trialUnavailable \? 'trial-cta-disabled-reason' : undefined\}/);
    assert.match(page, /prefers-reduced-motion/);
    // Equal-height cards, CTA pinned to the bottom, centred small grids.
    assert.match(page, /mt-auto/);
    assert.match(page, /plans\.length === 1/);
    assert.match(page, /plans\.length === 2/);
  });
});
