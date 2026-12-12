import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {loadEnglishTranslations} from '../src/lib/i18n.ts';
import type {StatusContactGroup} from '../src/features/misc/status-helpers.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function makeGroup(deviceId: string, senderName: string, content: string): StatusContactGroup {
  return {
    key: `${deviceId}::${senderName.toLowerCase()}@s.whatsapp.net`,
    device_id: deviceId,
    device_display_name: deviceId === 'sales-1' ? 'مبيعات 1' : 'دعم 2',
    device_state: 'logged_in',
    sender_jid: `${senderName.toLowerCase()}@s.whatsapp.net`,
    sender_display_name: senderName,
    latest_timestamp: '2026-11-29T10:00:00.000Z',
    items: [
      {
        id: `st-${deviceId}-${senderName}`,
        chat_jid: 'status@broadcast',
        sender_jid: `${senderName.toLowerCase()}@s.whatsapp.net`,
        sender_display_name: senderName,
        content,
        timestamp: '2026-11-29T10:00:00.000Z',
        is_from_me: false,
        media_type: 'text',
        filename: '',
        url: '',
        file_length: 0,
        device_id: deviceId,
        device_display_name: deviceId === 'sales-1' ? 'مبيعات 1' : 'دعم 2',
        device_state: 'logged_in',
      },
    ],
  };
}

describe('misc status tab: single active account (MISC-SINGLE-ACCOUNT)', () => {
  it('filterStatusGroups scopes the list to the active device only', async () => {
    const {filterStatusGroups} = await import('../src/features/misc/status-helpers.ts');
    const groups = [
      makeGroup('sales-1', 'Ahmed', 'عرض اليوم'),
      makeGroup('support-2', 'Sara', 'عرض اليوم'),
    ];

    const scoped = filterStatusGroups(groups, 'sales-1', '');
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0].device_id, 'sales-1');

    // Search narrows within the active device and never leaks the other one.
    assert.equal(filterStatusGroups(groups, 'sales-1', 'Ahmed').length, 1);
    assert.equal(filterStatusGroups(groups, 'sales-1', 'Sara').length, 0);
    assert.equal(filterStatusGroups(groups, 'sales-1', 'عرض اليوم').length, 1);
    assert.equal(filterStatusGroups(groups, 'support-2', 'عرض اليوم').length, 1);
  });

  it('misc page no longer renders the multi-account filter bar', () => {
    const misc = readSource('src/pages/misc.tsx');
    const statusWorkspace = readSource('src/features/misc/status-workspace.tsx');

    assert.ok(!misc.includes('StatusAccountFilterBar'));
    assert.ok(!misc.includes('statusAccountFilter'));
    assert.ok(!statusWorkspace.includes('StatusAccountFilterBar'));
    // The old bar styled the active pill with bg-primary and px-2.5; the
    // standard is bg-accent with px-3 (see accounts.tsx).
    assert.ok(!statusWorkspace.includes('bg-primary text-primary-foreground'));
    assert.ok(!statusWorkspace.includes('accountsOverviewConnected'));
    assert.ok(!statusWorkspace.includes('allAccounts'));
  });

  it('misc status query is keyed and scoped by the active device', () => {
    const misc = readSource('src/pages/misc.tsx');

    // Task 2.7 (U13): the key is tagged with the scoped pair, and the
    // fetch names that pair — a bare device id would fetch (and cache)
    // the wrong gateway's statuses for a duplicated device.
    assert.ok(misc.includes("queryKey: ['misc-statuses', statusesKey]"));
    assert.ok(misc.includes('listMiscStatuses(deviceId ? [statusesKey] : [])'));
    // PR21 (D33): the statuses backend is unimplemented in this
    // version, so the query must never fire (it 403s "super-admin
    // only" for the tenant admin). The key/scoping above stays for
    // the future backend PR that re-enables it.
    assert.ok(!misc.includes("enabled: canViewStatuses && mode === 'status'"));
    assert.ok(misc.includes('enabled: false,'));
    // The client-side guard passes the active device, never 'all' by default.
    assert.ok(misc.includes("filterStatusGroups(statusGroups, deviceId || 'all', statusSearch)"));
  });

  it('the account list is shown in the status tab and resets the selection', () => {
    const misc = readSource('src/pages/misc.tsx');

    // Previously the account switcher was a dropdown widget hidden with
    // `mode !== 'status'`; accounts must now render as a list of standard
    // rows for every tab, including status.
    assert.ok(!misc.includes("mode !== 'status'"));
    assert.ok(!misc.includes('SidebarAccountSelect'));
    assert.ok(misc.includes('<AccountListSelect'));
    // Switching accounts clears the selected status group from the old device.
    assert.ok(misc.includes('setSelectedStatusGroupKey(null)'));
    // Mode pills follow the standard padding (px-3, not px-2.5).
    assert.ok(misc.includes("rounded-full px-3 text-xs font-medium"));
    assert.ok(!misc.includes("rounded-full px-2.5 text-xs font-medium"));
  });

  it('the header counter is hidden on unavailable tabs (D33)', () => {
    const misc = readSource('src/pages/misc.tsx');

    // PR21 (D33): Statuses + Channels show «غير متاح في الإصدار ده»
    // with no counter; only the implemented Calls tab keeps one.
    assert.ok(misc.includes('{!isUnavailableTab && ('));
    assert.ok(!misc.includes('{statusesQuery.data?.data.length ?? 0}'));
  });

  it('misc i18n no longer has the multi-account keys (ar + en)', async () => {
    const en = await loadEnglishTranslations();
    const arSource = readSource('src/lib/i18n.ts');
    const enSource = readSource('src/lib/i18n-en.ts');

    const enMisc = en.misc as unknown as Record<string, unknown>;
    assert.equal(enMisc.allAccounts, undefined);
    assert.equal(enMisc.accountsOverviewConnected, undefined);
    assert.ok(en.misc.pageSubtitle.includes('active account'));
    assert.ok(en.misc.noStatuses.includes('active account'));
    assert.ok(en.misc.selectStatusHint.includes('active account'));
    assert.ok(en.misc.noMatchingStatuses.includes('search'));
    assert.ok(!en.misc.noMatchingStatuses.includes('filter'));

    assert.ok(!arSource.includes("allAccounts: 'كل الحسابات',"));
    assert.ok(!arSource.includes('accountsOverviewConnected:'));
    assert.ok(arSource.includes('للحساب النشط'));
    assert.ok(arSource.includes('على الحساب النشط'));
    assert.ok(!enSource.includes("allAccounts: 'All Accounts',"));
    assert.ok(!enSource.includes('accountsOverviewConnected:'));
  });
});
