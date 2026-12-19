import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {
  attemptFor,
  blastPlanCapsValid,
  campaignActions,
  defaultIntervalSeconds,
  estimatedDurationSeconds,
  exclusionSummary,
  isCampaignActive,
  isIntervalValid,
  launchFingerprint,
  missingCsvColumns,
  previewFingerprint,
  templateVariables,
} from '../src/features/blast/blast-utils.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';

// Restricted Blast UI (owner decision 2026-12-19): the pure rules
// that keep a launch honest — preview binding, one idempotency key
// per attempt, interval bounds, lifecycle actions, and plan caps
// where zero means blocked, never unlimited.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('blast CSV header check', () => {
  it('accepts the required columns in any order, with optional extras', () => {
    assert.deepEqual(
      missingCsvColumns('name,opt_in_at,phone,opt_in_source\nAhmed,2026-12-01,2010,form'),
      [],
    );
    assert.deepEqual(missingCsvColumns('﻿phone,opt_in_source,opt_in_at'), []);
  });

  it('reports each missing required column', () => {
    assert.deepEqual(missingCsvColumns('phone,name\n2010,Ahmed'), [
      'opt_in_source',
      'opt_in_at',
    ]);
    assert.deepEqual(missingCsvColumns(''), []);
  });
});

describe('blast template variables', () => {
  it('extracts de-duplicated {{variables}} in order', () => {
    assert.deepEqual(templateVariables('Hi {{name}}, order {{ order_id }} for {{name}}'), [
      'name',
      'order_id',
    ]);
    assert.deepEqual(templateVariables('plain text {name}'), []);
  });
});

describe('blast interval bounds', () => {
  it('enforces the plan min/max as whole seconds', () => {
    assert.equal(isIntervalValid(29, 30, 3600), false);
    assert.equal(isIntervalValid(30, 30, 3600), true);
    assert.equal(isIntervalValid(3600, 30, 3600), true);
    assert.equal(isIntervalValid(3601, 30, 3600), false);
    assert.equal(isIntervalValid(30.5, 30, 3600), false);
    assert.equal(isIntervalValid(Number.NaN, 30, 3600), false);
  });

  it('defaults to 60s clamped into the plan bounds', () => {
    assert.equal(defaultIntervalSeconds(30, 3600), 60);
    assert.equal(defaultIntervalSeconds(120, 3600), 120);
    assert.equal(defaultIntervalSeconds(30, 45), 45);
  });

  it('estimates the sending span from the valid count', () => {
    assert.equal(estimatedDurationSeconds(0, 60), 0);
    assert.equal(estimatedDurationSeconds(1, 60), 0);
    assert.equal(estimatedDurationSeconds(11, 60), 600);
  });
});

describe('blast launch attempt idempotency', () => {
  const draft = {
    name: 'Weekend',
    deviceId: 'dev-1',
    messageTemplate: 'Hi {{name}}',
    csvText: 'phone,opt_in_source,opt_in_at\n2010,form,2026-12-01',
    intervalSeconds: 60,
    scheduledAt: '',
  };

  it('reuses the key when the same attempt is retried', () => {
    let created = 0;
    const createKey = () => `key-${++created}`;
    const first = attemptFor(null, launchFingerprint(draft), createKey);
    const retry = attemptFor(first, launchFingerprint({...draft}), createKey);
    assert.equal(retry.idempotencyKey, first.idempotencyKey);
    assert.equal(created, 1);
  });

  it('mints a fresh key when anything in the attempt changes', () => {
    let created = 0;
    const createKey = () => `key-${++created}`;
    const first = attemptFor(null, launchFingerprint(draft), createKey);
    for (const changed of [
      {...draft, name: 'Other'},
      {...draft, deviceId: 'dev-2'},
      {...draft, messageTemplate: 'Hello'},
      {...draft, csvText: `${draft.csvText}\n2011,form,2026-12-01`},
      {...draft, intervalSeconds: 90},
      {...draft, scheduledAt: '2026-12-20T10:00'},
    ]) {
      const next = attemptFor(first, launchFingerprint(changed), createKey);
      assert.notEqual(next.idempotencyKey, first.idempotencyKey);
    }
  });

  it('binds the preview to device/template/CSV only', () => {
    const base = previewFingerprint(draft);
    const renamed = {...draft, name: 'Renamed'};
    assert.equal(previewFingerprint(renamed), base);
    assert.notEqual(previewFingerprint({...draft, csvText: 'x'}), base);
    assert.notEqual(previewFingerprint({...draft, deviceId: 'dev-2'}), base);
    assert.notEqual(previewFingerprint({...draft, messageTemplate: 'x'}), base);
  });
});

describe('blast campaign lifecycle actions', () => {
  it('offers only the actions the status allows', () => {
    assert.deepEqual(campaignActions('running'), ['pause', 'cancel']);
    assert.deepEqual(campaignActions('scheduled'), ['pause', 'cancel']);
    assert.deepEqual(campaignActions('paused'), ['resume', 'cancel']);
    assert.deepEqual(campaignActions('completed'), []);
    assert.deepEqual(campaignActions('cancelled'), []);
    assert.deepEqual(campaignActions('failed'), []);
    assert.deepEqual(campaignActions('something-new'), []);
  });

  it('polls only while running', () => {
    assert.equal(isCampaignActive('running'), true);
    assert.equal(isCampaignActive('paused'), false);
    assert.equal(isCampaignActive('scheduled'), false);
  });

  it('summarizes exclusions by reason, biggest first', () => {
    assert.deepEqual(
      exclusionSummary([
        {row: 2, phone: '1', reason: 'missing_opt_in'},
        {row: 3, phone: '2', reason: 'invalid_phone'},
        {row: 4, phone: '3', reason: 'missing_opt_in'},
      ]),
      [
        {reason: 'missing_opt_in', count: 2},
        {reason: 'invalid_phone', count: 1},
      ],
    );
  });
});

describe('blast plan caps (zero = blocked, never unlimited)', () => {
  it('requires positive caps in all three fields when enabled', () => {
    const caps = {dailyPerDevice: '50', dailyTenant: '200', maxRecipientsPerCampaign: '100'};
    assert.equal(blastPlanCapsValid(true, caps), true);
    assert.equal(blastPlanCapsValid(true, {...caps, dailyPerDevice: '0'}), false);
    assert.equal(blastPlanCapsValid(true, {...caps, dailyTenant: '0'}), false);
    assert.equal(blastPlanCapsValid(true, {...caps, maxRecipientsPerCampaign: '0'}), false);
  });

  it('allows zeros while disabled, rejects blanks and non-digits always', () => {
    const zeros = {dailyPerDevice: '0', dailyTenant: '0', maxRecipientsPerCampaign: '0'};
    assert.equal(blastPlanCapsValid(false, zeros), true);
    assert.equal(blastPlanCapsValid(false, {...zeros, dailyTenant: ''}), false);
    assert.equal(blastPlanCapsValid(true, {...zeros, dailyTenant: '-5'}), false);
    assert.equal(blastPlanCapsValid(true, {...zeros, dailyTenant: '1.5'}), false);
  });
});

describe('blast page wiring', () => {
  it('gates the route and nav on blast:read only', () => {
    const app = read('src/App.tsx');
    assert.match(app, /path="\/blast"[\s\S]{0,200}perms=\{\['blast:read'\]\}/);
    const shell = read('src/components/layout/app-shell.tsx');
    assert.match(shell, /to: '\/blast'[\s\S]{0,300}perms: \['blast:read'\]/);
  });

  it('keeps write/manage inside the page, not on the gate', () => {
    const page = read('src/pages/blast.tsx');
    assert.match(page, /hasUserPermission\(user, 'blast:write'\)/);
    assert.match(page, /hasUserPermission\(user, 'blast:manage'\)/);
    // Disabled plan = honest locked state, no create form rendered.
    assert.match(page, /!status\.enabled/);
    assert.match(page, /t\.blast\.disabledTitle/);
  });

  it('labels the blast permissions for the role matrix', async () => {
    const en = await loadEnglishTranslations();
    for (const catalogue of [arabicTranslations, en]) {
      assert.ok(catalogue.rbac.resources.blast);
      assert.ok(catalogue.rbac.actions['blast:read']);
      assert.ok(catalogue.rbac.actions['blast:write']);
      assert.ok(catalogue.rbac.actions['blast:manage']);
    }
  });

  it('warns about the ban risk in both languages without claiming compliance', async () => {
    const en = await loadEnglishTranslations();
    // Arabic UI shows the Arabic warning plus the English text, and
    // vice versa — the operator reads it either way.
    assert.match(arabicTranslations.blast.riskBody, /يحظر الرقم/);
    assert.match(arabicTranslations.blast.riskBodyOther, /permanently banned/);
    assert.match(en.blast.riskBody, /permanently banned/);
    assert.match(en.blast.riskBodyOther, /يحظر الرقم/);
    assert.match(arabicTranslations.blast.riskBody, /مش متوافقة مع سياسة واتساب/);
    assert.match(en.blast.riskBody, /not WhatsApp-policy compliant/);
  });

  it('says sent is not delivered or read, in both languages', async () => {
    const en = await loadEnglishTranslations();
    assert.match(arabicTranslations.blast.sentMeaning, /مش معناها إنها وصلت/);
    assert.match(en.blast.sentMeaning, /does not mean it reached/);
  });

  it('translates every exclusion reason in both languages', async () => {
    const en = await loadEnglishTranslations();
    for (const reason of [
      'invalid_phone',
      'duplicate',
      'missing_opt_in',
      'opted_out',
      'blocked',
      'missing_variable',
      'over_campaign_cap',
    ]) {
      assert.ok(arabicTranslations.blast.reasons[reason], `ar ${reason}`);
      assert.ok(en.blast.reasons[reason], `en ${reason}`);
    }
  });
});
