import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {
  acceptPreviewResponse,
  attemptFor,
  blastEnabledForSave,
  blastLastPageOffset,
  blastPageInfo,
  blastPageSlice,
  blastPlanCapsValid,
  campaignActions,
  defaultIntervalSeconds,
  estimatedDurationSeconds,
  exclusionSummary,
  isBlastGateLocked,
  isCampaignActive,
  isIntervalValid,
  isPreviewCurrent,
  launchFingerprint,
  missingCsvColumns,
  previewAfterDraftEdit,
  previewDraftHash,
  previewFingerprint,
  templateVariables,
} from '../src/features/blast/blast-utils.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';
import {unwrapApiResults} from '../src/lib/http.ts';
import type {BlastCampaign, BlastPage, BlastStatus} from '../src/api/contracts/blast.ts';

// Restricted Blast UI (owner decision 2026-12-19, Instinct round
// 2): system-admin only — no tenant page/route/nav/permissions;
// the super-admin manages one explicitly selected tenant via
// /api/admin/blast/*?tenant_id=…. Plus the pure rules that keep a
// launch honest — preview binding, one idempotency key per
// attempt, interval bounds, lifecycle actions, plan caps where
// zero means blocked, never unlimited, and full exclusion paging.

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

describe('blast system-admin-only wiring', () => {
  it('has no tenant route, nav item, landing branch, or tenant permissions', () => {
    const app = read('src/App.tsx');
    assert.doesNotMatch(app, /path="\/blast"/);
    assert.doesNotMatch(app, /pages\/blast/);
    assert.doesNotMatch(app, /blast:read/);
    const shell = read('src/components/layout/app-shell.tsx');
    assert.doesNotMatch(shell, /to: '\/blast'/);
    assert.doesNotMatch(shell, /blast:read/);
    const auth = read('src/stores/auth.ts');
    assert.doesNotMatch(auth, /blast/);
    const authContract = read('src/api/contracts/auth.ts');
    assert.doesNotMatch(authContract, /'blast'/);
  });

  it('lives in platform-admin behind an explicit tenant selection', () => {
    const page = read('src/pages/platform-admin.tsx');
    assert.match(page, /<PlatformBlastSection tenants=\{tenants\} \/>/);
    const section = read('src/features/blast/platform-blast-section.tsx');
    // No default tenant: selection starts empty and nothing loads
    // until the super-admin picks one.
    assert.match(section, /useState\(''\)/);
    assert.match(section, /tenantId === ''/);
    assert.match(section, /t\.blast\.selectTenantFirst/);
    // Remount per tenant so draft/preview/ack never cross tenants.
    assert.match(section, /<TenantBlastPanel key=\{tenantId\} tenantId=\{tenantId\} \/>/);
    // Fail-closed gate + disabled plan are honest locked states,
    // no create form rendered in either.
    assert.match(section, /isBlastGateLocked\(status\.gate_locked\)/);
    assert.match(section, /!status\.enabled/);
    assert.match(section, /t\.blast\.gateLockedTitle/);
    assert.match(section, /t\.blast\.disabledTitle/);
  });

  it('sends every call to /api/admin/blast/* with tenant_id, never a tenant endpoint', () => {
    const requests = read('src/api/requests/blast.ts');
    for (const path of [
      '/admin/blast/status',
      '/admin/blast/devices',
      '/admin/blast/preview',
      '/admin/blast/campaigns',
      '/admin/blast/opt-outs',
    ]) {
      assert.ok(requests.includes(`'${path}'`) || requests.includes(`\`${path}/`), path);
    }
    // No bare tenant blast path anywhere in the requests module.
    assert.doesNotMatch(requests, /['`]\/blast\//);
    // tenant_id rides on every call (status/preview/campaigns/
    // opt-outs/devices, reads and writes alike).
    const tenantParams = requests.match(/tenant_id: tenantId/g) ?? [];
    assert.ok(tenantParams.length >= 9, `tenant_id params: ${tenantParams.length}`);
    for (const panel of [
      'src/features/blast/blast-campaigns-panel.tsx',
      'src/features/blast/blast-create-form.tsx',
      'src/features/blast/blast-opt-outs-panel.tsx',
      'src/features/blast/platform-blast-section.tsx',
    ]) {
      const source = read(panel);
      assert.match(source, /tenantId/, panel);
      assert.doesNotMatch(source, /blast:(read|write|manage)/, panel);
      assert.doesNotMatch(source, /canManage|canWrite/, panel);
    }
  });

  it('drops the blast labels from the tenant role matrix in both languages', async () => {
    const en = await loadEnglishTranslations();
    for (const catalogue of [arabicTranslations, en]) {
      const rbac = catalogue.rbac as unknown as {
        resources: Record<string, string | undefined>;
        actions: Record<string, string | undefined>;
      };
      assert.equal(rbac.resources.blast, undefined);
      assert.equal(rbac.actions['blast:read'], undefined);
      assert.equal(rbac.actions['blast:write'], undefined);
      assert.equal(rbac.actions['blast:manage'], undefined);
      assert.equal(
        (catalogue.nav as unknown as Record<string, string | undefined>).blast,
        undefined,
      );
      // Tenant selection strings exist for the admin section.
      assert.ok(catalogue.blast.selectTenant);
      assert.ok(catalogue.blast.selectTenantPlaceholder);
      assert.ok(catalogue.blast.selectTenantFirst);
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

describe('blast preview draft hash binding', () => {
  const draft = {
    deviceId: 'dev-1',
    messageTemplate: 'Hi {{name}}',
    csvText: 'phone,opt_in_source,opt_in_at\n2010,form,2026-12-01',
  };

  it('is stable for the same draft and changes with any hashed field', () => {
    const hash = previewDraftHash(draft);
    assert.equal(previewDraftHash({...draft}), hash);
    assert.notEqual(previewDraftHash({...draft, deviceId: 'dev-2'}), hash);
    assert.notEqual(previewDraftHash({...draft, messageTemplate: 'Hello'}), hash);
    assert.notEqual(previewDraftHash({...draft, csvText: `${draft.csvText}\n2011,form,2026-12-01`}), hash);
  });

  it('does not collide across field boundaries', () => {
    const a = previewDraftHash({deviceId: 'ab', messageTemplate: 'c', csvText: ''});
    const b = previewDraftHash({deviceId: 'a', messageTemplate: 'bc', csvText: ''});
    assert.notEqual(a, b);
  });

  it('ignores a late preview response for an edited draft', () => {
    const requestHash = previewDraftHash(draft);
    const editedHash = previewDraftHash({...draft, csvText: 'phone\n2011'});
    // Response arrives after the edit: dropped, never relabelled.
    assert.equal(acceptPreviewResponse(editedHash, requestHash, {valid_count: 1}), null);
    // Response for the still-current draft is accepted with its hash.
    const accepted = acceptPreviewResponse(requestHash, requestHash, {valid_count: 1});
    assert.deepEqual(accepted, {hash: requestHash, data: {valid_count: 1}});
  });

  it('invalidates the stored preview on any hashed edit', () => {
    const hash = previewDraftHash(draft);
    const preview = {hash, data: {valid_count: 2}};
    assert.equal(isPreviewCurrent(preview, hash), true);
    for (const edited of [
      {...draft, deviceId: 'dev-2'},
      {...draft, messageTemplate: 'Other'},
      {...draft, csvText: 'x'},
    ]) {
      const nextHash = previewDraftHash(edited);
      assert.equal(isPreviewCurrent(preview, nextHash), false);
      assert.equal(previewAfterDraftEdit(preview, nextHash), null);
    }
    // A no-op edit (same hash) keeps the preview.
    assert.equal(previewAfterDraftEdit(preview, hash), preview);
    assert.equal(previewAfterDraftEdit(null, hash), null);
  });

  it('wires the form to snapshot + hash-check, not a render closure', () => {
    const form = read('src/features/blast/blast-create-form.tsx');
    assert.match(form, /acceptPreviewResponse\(currentHashRef\.current, request\.hash, data\)/);
    assert.match(form, /applyDraftEdit/);
    // Launch stays gated on a hash-current preview + acknowledgement.
    assert.match(form, /previewFresh &&/);
    assert.match(form, /disabled=\{!previewFresh\}/);
  });
});

describe('blast list pagination ({data,total,limit,offset})', () => {
  it('derives hasNext from the server total, past any page cap', () => {
    assert.deepEqual(blastPageInfo(250, 50, 0, 50), {
      from: 1, to: 50, total: 250, hasPrev: false, hasNext: true,
    });
    assert.deepEqual(blastPageInfo(250, 50, 200, 50), {
      from: 201, to: 250, total: 250, hasPrev: true, hasNext: false,
    });
    // Short last page still reports the true total.
    assert.deepEqual(blastPageInfo(123, 50, 100, 23), {
      from: 101, to: 123, total: 123, hasPrev: true, hasNext: false,
    });
    assert.deepEqual(blastPageInfo(0, 50, 0, 0), {
      from: 0, to: 0, total: 0, hasPrev: false, hasNext: false,
    });
  });

  it('steps back to the last page with rows when the total shrinks', () => {
    assert.equal(blastLastPageOffset(250, 50), 200);
    assert.equal(blastLastPageOffset(251, 50), 250);
    assert.equal(blastLastPageOffset(50, 50), 0);
    assert.equal(blastLastPageOffset(0, 50), 0);
  });

  it('sends tenant_id + limit/offset for campaigns and opt-outs', () => {
    const requests = read('src/api/requests/blast.ts');
    assert.match(requests, /listBlastCampaigns\(\s*tenantId: string,\s*limit: number,\s*offset: number,?\s*\): Promise<BlastPage<BlastCampaign>>/);
    assert.match(requests, /listBlastOptOuts\(\s*tenantId: string,\s*limit: number,\s*offset: number,?\s*\): Promise<BlastPage<BlastOptOut>>/);
    assert.match(requests, /http\.get\('\/admin\/blast\/campaigns', \{params: \{tenant_id: tenantId, limit, offset\}\}\)/);
    assert.match(requests, /http\.get\('\/admin\/blast\/opt-outs', \{params: \{tenant_id: tenantId, limit, offset\}\}\)/);
    // Envelope unwrapping on every call: the server answers
    // {code, results: {...}} (#260), never a bare array/object.
    assert.match(requests, /import \{http, results\} from '@\/lib\/http'/);
    assert.ok((requests.match(/return results\(/g) ?? []).length >= 8);
    for (const panel of [
      'src/features/blast/blast-campaigns-panel.tsx',
      'src/features/blast/blast-opt-outs-panel.tsx',
    ]) {
      const source = read(panel);
      assert.match(source, /blastPageInfo/);
      assert.match(source, /pageRangeOf/);
    }
  });
});

describe('blast review gate (fail-closed)', () => {
  it('locks unless gate_locked is explicitly false', () => {
    assert.equal(isBlastGateLocked(true), true);
    assert.equal(isBlastGateLocked(undefined), true);
    assert.equal(isBlastGateLocked(null), true);
    assert.equal(isBlastGateLocked(false), false);
  });

  it('never saves an enable while the gate is locked', () => {
    assert.equal(blastEnabledForSave(true, true), false);
    assert.equal(blastEnabledForSave(undefined, true), false);
    assert.equal(blastEnabledForSave(false, true), true);
    assert.equal(blastEnabledForSave(false, false), false);
  });

  it('disables the platform-admin switch and explains the lock in both languages', async () => {
    const page = read('src/pages/platform-admin.tsx');
    assert.match(page, /disabled=\{planForm\.blastGateLocked\}/);
    assert.match(page, /blast_enabled: blastEnabledForSave\(form\.blastGateLocked, form\.blastEnabled\)/);
    const en = await loadEnglishTranslations();
    assert.match(arabicTranslations.platformAdmin.blastGateLocked, /مقفل لحد قبول المراجعة/);
    assert.match(en.platformAdmin.blastGateLocked, /Locked until the review is accepted/);
    assert.match(arabicTranslations.blast.gateLockedTitle, /مقفل لحد قبول المراجعة/);
    assert.match(en.blast.gateLockedTitle, /locked until the review is accepted/);
  });

  it('keeps the approved contract field names', () => {
    const contract = read('src/api/contracts/blast.ts');
    for (const field of [
      'daily_per_device',
      'daily_tenant',
      'max_recipients_per_campaign',
      'used: number',
      'total: number',
      'pending: number',
      'sent: number',
      'failed: number',
      'skipped: number',
      'gate_locked',
    ]) {
      assert.ok(contract.includes(field), field);
    }
  });
});

describe('blast preview exclusion details (all rows, paged)', () => {
  const excluded = Array.from({length: 237}, (_, i) => ({
    row: i + 2,
    phone: `20100000${String(i).padStart(4, '0')}`,
    reason: 'missing_opt_in',
  }));

  it('pages through every excluded row, not just the first hundred', () => {
    const seen: number[] = [];
    for (let offset = 0; offset < excluded.length; offset += 50) {
      const page = blastPageSlice(excluded, 50, offset);
      seen.push(...page.rows.map((row) => row.row));
      assert.equal(page.info.total, 237);
    }
    assert.deepEqual(seen, excluded.map((row) => row.row));
    const last = blastPageSlice(excluded, 50, 200);
    assert.deepEqual(
      {from: last.info.from, to: last.info.to, hasNext: last.info.hasNext, hasPrev: last.info.hasPrev},
      {from: 201, to: 237, hasNext: false, hasPrev: true},
    );
    assert.equal(last.rows.length, 37);
  });

  it('clamps a stale offset back to the last page with rows', () => {
    // A shorter new preview under an old page offset: rows stay
    // reachable instead of an empty page hiding the exclusions.
    const page = blastPageSlice(excluded.slice(0, 30), 50, 200);
    assert.equal(page.offset, 0);
    assert.equal(page.rows.length, 30);
    assert.deepEqual(blastPageSlice([], 50, 100), {
      rows: [],
      offset: 0,
      info: {from: 0, to: 0, total: 0, hasPrev: false, hasNext: false},
    });
  });

  it('wires the create form to paged exclusions with no render cap', () => {
    const form = read('src/features/blast/blast-create-form.tsx');
    assert.match(form, /blastPageSlice\(/);
    assert.match(form, /excludedPage\.rows\.map/);
    assert.match(form, /pageRangeOf\(\s*excludedPage\.info\.from/);
    assert.doesNotMatch(form, /EXCLUDED_RENDER_LIMIT/);
    assert.doesNotMatch(form, /excluded\.slice\(0,/);
    assert.doesNotMatch(form, /excludedMore/);
    // A fresh preview restarts exclusion paging at the first page.
    assert.match(form, /setExcludedOffset\(0\)/);
  });
});

describe('blast admin envelope contract ({results:{data,total,limit,offset}})', () => {
  const campaign = (id: string) => ({
    id,
    name: `Campaign ${id}`,
    device_id: 'dev-1',
    status: 'completed',
    interval_seconds: 60,
    scheduled_at: null,
    counts: {total: 3, pending: 0, sent: 2, failed: 1, skipped: 0},
    created_at: '2026-12-19T05:00:00Z',
  });

  it('reads results.data/total/limit/offset, not results as an array', () => {
    // Server #260 shape: results is the page object. The pinned
    // pre-#54 UI treated results as the array itself and broke.
    const page = unwrapApiResults<BlastPage<BlastCampaign>>({
      code: 'SUCCESS',
      results: {data: [campaign('1'), campaign('2')], total: 2, limit: 50, offset: 0},
    });
    assert.equal(Array.isArray(page), false);
    assert.deepEqual(page.data.map((row) => row.id), ['1', '2']);
    assert.equal(page.total, 2);
    assert.equal(page.limit, 50);
    assert.equal(page.offset, 0);
    assert.deepEqual(page.data[0].counts, {
      total: 3, pending: 0, sent: 2, failed: 1, skipped: 0,
    });
  });

  it('reads an empty page as empty, with its total', () => {
    const page = unwrapApiResults<BlastPage<BlastCampaign>>({
      code: 'SUCCESS',
      results: {data: [], total: 0, limit: 50, offset: 0},
    });
    assert.deepEqual(page, {data: [], total: 0, limit: 50, offset: 0});
    assert.deepEqual(blastPageInfo(page.total, page.limit, page.offset, page.data.length), {
      from: 0, to: 0, total: 0, hasPrev: false, hasNext: false,
    });
  });

  it('pages past 100 rows using the envelope total', () => {
    const first = unwrapApiResults<BlastPage<BlastCampaign>>({
      code: 'SUCCESS',
      results: {
        data: Array.from({length: 50}, (_, i) => campaign(String(i + 1))),
        total: 237,
        limit: 50,
        offset: 0,
      },
    });
    assert.equal(first.data.length, 50);
    assert.equal(
      blastPageInfo(first.total, first.limit, first.offset, first.data.length).hasNext,
      true,
    );
    const past100 = unwrapApiResults<BlastPage<BlastCampaign>>({
      code: 'SUCCESS',
      results: {
        data: Array.from({length: 37}, (_, i) => campaign(String(i + 201))),
        total: 237,
        limit: 50,
        offset: 200,
      },
    });
    const info = blastPageInfo(past100.total, past100.limit, past100.offset, past100.data.length);
    assert.deepEqual(
      {from: info.from, to: info.to, total: info.total, hasNext: info.hasNext},
      {from: 201, to: 237, total: 237, hasNext: false},
    );
    assert.equal(past100.data[0].id, '201');
  });

  it('reads gate_locked and caps from inside results on status', () => {
    const locked = unwrapApiResults<BlastStatus>({
      code: 'SUCCESS',
      results: {
        enabled: true,
        gate_locked: true,
        caps: {daily_per_device: 50, daily_tenant: 200, max_recipients_per_campaign: 100},
        usage_today: {tenant: 37, per_device: [{device_id: 'dev-1', used: 37}]},
        min_interval_seconds: 30,
        max_interval_seconds: 3600,
      },
    });
    assert.equal(locked.gate_locked, true);
    assert.equal(isBlastGateLocked(locked.gate_locked), true);
    assert.equal(locked.caps.daily_per_device, 50);
    assert.equal(locked.caps.daily_tenant, 200);
    assert.equal(locked.caps.max_recipients_per_campaign, 100);
    assert.equal(locked.usage_today.per_device[0].used, 37);

    const unlocked = unwrapApiResults<BlastStatus>({
      code: 'SUCCESS',
      results: {...locked, gate_locked: false},
    });
    assert.equal(isBlastGateLocked(unlocked.gate_locked), false);

    // Absent gate_locked stays locked (fail-closed).
    const {gate_locked: _omitted, ...withoutGate} = locked;
    const absent = unwrapApiResults<BlastStatus>({code: 'SUCCESS', results: withoutGate});
    assert.equal(absent.gate_locked, undefined);
    assert.equal(isBlastGateLocked(absent.gate_locked), true);
  });
});
