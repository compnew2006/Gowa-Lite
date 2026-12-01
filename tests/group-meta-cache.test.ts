import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 4.8 (R10) — groupMetaCache must be bounded: an entry cap that
 * evicts the oldest entries, plus periodic purge of expired entries.
 * The cache is process-global and unbounded today (server/services/
 * group-directory.ts) — a long-lived server accumulates one entry per
 * enriched group forever, and expired entries are never removed.
 */
process.env.GOWA_LITE_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-group-meta-')),
  'test.db',
);

let groupDirectory: typeof import('../server/services/group-directory.ts');
let scopedChatKey: typeof import('../shared/gateway-identity.ts').scopedChatKey;

before(async () => {
  groupDirectory = await import('../server/services/group-directory.ts');
  ({scopedChatKey} = await import('../shared/gateway-identity.ts'));
});

after(() => {
  fs.rmSync(path.dirname(process.env.GOWA_LITE_DB_PATH as string), {recursive: true, force: true});
});

function groupJid(i: number): string {
  return `group${i}@g.us`;
}

describe('Task 4.8 (R10) — groupMetaCache cap + expiry purge', () => {
  it('inserting past the cap evicts the oldest entries', () => {
    const max = groupDirectory.GROUP_META_MAX_ENTRIES;
    assert.ok(max > 0, 'the cap must be a positive number');
    const now = Date.now();
    for (let i = 0; i < max + 50; i++) {
      groupDirectory.writeGroupMetaCache(
        scopedChatKey('', 'd1', groupJid(i)),
        {count: i + 1, expiresAt: now + 60_000},
      );
    }
    assert.equal(groupDirectory.getGroupMetaCacheSize(), max);
    // The oldest 50 are gone: the first group is missing again, while
    // a recent one still hydrates from the cache.
    const {groups, missing} = groupDirectory.hydrateGroupsFromCache('d1', [
      {JID: groupJid(0)},
      {JID: groupJid(max + 49)},
    ]);
    assert.deepEqual(missing.map((g) => g.JID), [groupJid(0)]);
    assert.equal(groups[1]?.ParticipantCount, max + 50);
  });

  it('expired entries are purged and never hydrate', () => {
    const now = Date.now();
    // Opportunistic purge on write: the stale entry is already gone
    // after the next write — it must never hydrate.
    groupDirectory.writeGroupMetaCache(scopedChatKey('', 'd1', 'stale@g.us'), {
      count: 42,
      expiresAt: now - 1_000,
    });
    groupDirectory.writeGroupMetaCache(scopedChatKey('', 'd1', 'fresh@g.us'), {
      count: 7,
      expiresAt: now + 60_000,
    });
    const {groups, missing} = groupDirectory.hydrateGroupsFromCache('d1', [
      {JID: 'stale@g.us'},
      {JID: 'fresh@g.us'},
    ]);
    assert.deepEqual(missing.map((g) => g.JID), ['stale@g.us']);
    assert.equal(groups[1]?.ParticipantCount, 7);

    // Direct purge (the 6 h maintenance tick calls this): entries whose
    // TTL passed relative to the given clock are removed from the map.
    const beforePurge = groupDirectory.getGroupMetaCacheSize();
    const purged = groupDirectory.purgeExpiredGroupMeta(now + 120_000);
    assert.ok(purged >= 1, 'the purge must remove expired entries');
    assert.equal(groupDirectory.getGroupMetaCacheSize(), beforePurge - purged);
    const after = groupDirectory.hydrateGroupsFromCache('d1', [{JID: 'fresh@g.us'}]);
    assert.deepEqual(after.missing.map((g) => g.JID), ['fresh@g.us']);
  });
});
