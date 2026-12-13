import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {
  estimateChatRowHeight,
  resolveArchivedListMode,
  shouldShowChatRowTimestamp,
} from '../src/features/chat/chat-ui-helpers.ts';
import {formatShortTime, parseChatTimestamp} from '../src/lib/format.ts';

// Chats-list audit P2-7 (scroll stability + row markers) plus the
// Instinct PR #101 display note: a whitespace-padded nanosecond
// last_message_time rendered no date beside the name, because
// `new Date(' 2026-…T08:00:00.000000001Z ')` is Invalid in JS.
describe('P2-7 padded/nanosecond chat timestamps', () => {
  const now = new Date(2026, 11, 13, 17, 0, 0);

  it('parses padded nanosecond timestamps (UTC and offset)', () => {
    const utc = parseChatTimestamp(' 2026-12-13T08:00:00.000000001Z ');
    assert.equal(utc?.toISOString(), '2026-12-13T08:00:00.000Z');
    const offset = parseChatTimestamp('\t2026-12-13T10:00:00.123456789+03:00\n');
    assert.equal(offset?.toISOString(), '2026-12-13T07:00:00.123Z');
    assert.equal(
      parseChatTimestamp('2026-12-13T08:00:00.999999999Z')?.toISOString(),
      '2026-12-13T08:00:00.999Z',
    );
  });

  it('still rejects empty, zero and garbage values', () => {
    assert.equal(parseChatTimestamp(''), null);
    assert.equal(parseChatTimestamp('   '), null);
    assert.equal(parseChatTimestamp(null), null);
    assert.equal(parseChatTimestamp(undefined), null);
    assert.equal(parseChatTimestamp('not-a-time'), null);
    assert.equal(parseChatTimestamp('0001-01-01T00:00:00Z'), null);
  });

  it('shows the row date label for a padded nanosecond time', () => {
    const padded = ' 2026-12-12T08:00:00.000000001Z ';
    assert.equal(shouldShowChatRowTimestamp({last_message_time: padded}), true);
    assert.equal(formatShortTime(padded, 'en', now), 'Yesterday');
    assert.equal(formatShortTime(padded, 'ar', now), 'أمس');
    assert.equal(
      shouldShowChatRowTimestamp({last_message_time: padded, has_messages: false}),
      false,
    );
  });
});

describe('P2-7 chat row height estimate', () => {
  const bare = {
    hasPreview: false,
    hasSecondaryPhone: false,
    hasMarkerLine: false,
    hasUnreadBadge: false,
    hasOtherAccountsLine: false,
  };

  it('matches the fixed line design instead of the old flat 72px', () => {
    // Avatar (44) + vertical padding (16) is the floor.
    assert.equal(estimateChatRowHeight(bare), 60);
    // The common row: name + preview + lifecycle/marker line.
    assert.equal(
      estimateChatRowHeight({...bare, hasPreview: true, hasMarkerLine: true}),
      80,
    );
    // An unread badge (h-5) makes the marker line taller.
    assert.equal(
      estimateChatRowHeight({
        ...bare,
        hasPreview: true,
        hasMarkerLine: true,
        hasUnreadBadge: true,
      }),
      83,
    );
    // Optional lines add their own fixed height, never a re-measure jump.
    assert.equal(
      estimateChatRowHeight({
        ...bare,
        hasPreview: true,
        hasMarkerLine: true,
        hasSecondaryPhone: true,
      }),
      98,
    );
    assert.equal(
      estimateChatRowHeight({
        ...bare,
        hasPreview: true,
        hasMarkerLine: true,
        hasSecondaryPhone: true,
        hasOtherAccountsLine: true,
      }),
      117,
    );
  });

  it('is wired into the virtualizer per row, not as a flat estimate', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/chat/chat-list.tsx'),
      'utf8',
    );
    assert.match(src, /estimateSize: \(index\) =>/);
    assert.match(src, /estimateChatRowHeight\(/);
    assert.doesNotMatch(src, /estimateSize: \(\) => 72/);
  });
});

describe('P2-7 archived list mode (server-side exclusion)', () => {
  const base = {
    archivedOnly: false,
    search: '',
    favouritesOnly: false,
    unreadOnly: false,
    selectedListId: null,
  };

  it('excludes archived from the plain inbox so total matches visible', () => {
    assert.equal(resolveArchivedListMode(base), 'exclude');
    // hasMedia alone never surfaced archived rows client-side either.
    assert.equal(resolveArchivedListMode(base), 'exclude');
  });

  it('folder view asks for archived only', () => {
    assert.equal(resolveArchivedListMode({...base, archivedOnly: true}), 'only');
    assert.equal(
      resolveArchivedListMode({...base, archivedOnly: true, search: 'x'}),
      'only',
    );
  });

  it('search/chips/list keep surfacing archived (with the row marker)', () => {
    assert.equal(resolveArchivedListMode({...base, search: ' ahmed '}), 'include');
    assert.equal(resolveArchivedListMode({...base, favouritesOnly: true}), 'include');
    assert.equal(resolveArchivedListMode({...base, unreadOnly: true}), 'include');
    assert.equal(resolveArchivedListMode({...base, selectedListId: 3}), 'include');
  });

  it('row renders favourite heart and archived markers', () => {
    const row = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/chat/chat-list-row.tsx'),
      'utf8',
    );
    assert.match(row, /isFavourite/);
    assert.match(row, /<Heart[^>]*fill-current/);
    assert.match(row, /isArchived/);
    assert.match(row, /<Archive/);
    assert.match(row, /t\.chats\.favouriteBadge/);
    assert.match(row, /t\.chats\.archivedBadge/);
  });
});
