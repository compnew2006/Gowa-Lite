import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {arabicTranslations} from '../src/lib/i18n.ts';
import en from '../src/lib/i18n-en.ts';
import {
  DEFAULT_UNIFIED_CHATS_QUERY_KEY,
  isDefaultUnifiedChatsQuery,
  unifiedChatsQueryKey,
} from '../src/features/chat/inbox-query-keys.ts';
import {createUnifiedChatsQueryOptions} from '../src/features/chat/inbox-queries.ts';

// Chats-list audit P1-6 (2026-12-13): the showing X of Y counter was
// raw (1077 vs the tabs' 1,077), and the unread/favourites chips
// filtered only the loaded pages while the tabs were server-side.
// The chips are server filters now (unread_only/favourites_only);
// these pins keep the counter grouped in both languages and keep a
// chip query from ever colliding with the default (nav-badge) query.
describe('chat list honest filters/search/numbers (audit P1-6)', () => {
  it('groups the showing-progress counter in Arabic and English', () => {
    assert.equal(arabicTranslations.chats.showingChatsProgress(100, 1077), 'عرض 100 من 1,077');
    assert.equal(en.chats.showingChatsProgress(100, 1077), 'Showing 100 of 1,077');
    assert.equal(arabicTranslations.chats.showingChatsProgress(1077, 1077), 'عرض 1,077 من 1,077');
  });

  it('a chip-only query is not the default query and keys apart', () => {
    const base = {
      deviceIds: [],
      search: '',
      hasMedia: false,
      unreadOnly: false,
      favouritesOnly: false,
      tab: 'all',
      assignedTo: '',
    };
    assert.equal(isDefaultUnifiedChatsQuery(base), true);
    assert.equal(isDefaultUnifiedChatsQuery({...base, unreadOnly: true}), false);
    assert.equal(isDefaultUnifiedChatsQuery({...base, favouritesOnly: true}), false);
    assert.notDeepEqual(
      unifiedChatsQueryKey({...base, unreadOnly: true}),
      DEFAULT_UNIFIED_CHATS_QUERY_KEY,
    );
    assert.notDeepEqual(
      unifiedChatsQueryKey({...base, unreadOnly: true}),
      unifiedChatsQueryKey({...base, favouritesOnly: true}),
    );
    const chipOptions = createUnifiedChatsQueryOptions({filters: {unreadOnly: true}});
    assert.notDeepEqual(chipOptions.queryKey, DEFAULT_UNIFIED_CHATS_QUERY_KEY);
  });

  it('the client filter hook no longer re-filters unread/favourites/search', () => {
    const hook = fs.readFileSync(
      path.join(process.cwd(), 'src/features/chat/use-chat-list-filter.ts'),
      'utf8',
    );
    assert.ok(!hook.includes('unread_count'), 'unread filtering is server-side');
    assert.ok(!hook.includes('is_favourite'), 'favourites filtering is server-side');
    assert.ok(!hook.includes('matchesNormalizedQuery'), 'search matching is server-side');
    const api = fs.readFileSync(
      path.join(process.cwd(), 'src/api/requests/chats.ts'),
      'utf8',
    );
    assert.ok(api.includes("unread_only: params.unread_only ? 'true' : undefined"));
    assert.ok(api.includes("favourites_only: params.favourites_only ? 'true' : undefined"));
  });
});
