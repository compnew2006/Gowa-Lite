import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {UnifiedChat} from '../src/api/types.ts';
import {mergePaginatedChats} from '../src/features/chat/use-paginated-chats.ts';

// Instinct PR #97 evaluation (2026-12-13): the backend ListChats order
// (pinned first, then parsed last-message instant) is the single
// source of truth, but the UI re-sorted after «load more» with
// `new Date(...)` — a naive "2026-12-12 09:30:00" read as local time
// and a whitespace-padded nanosecond value was unparseable, so the
// merged UI order diverged from the API order; pinned chats also only
// rose above unpinned ones once a second page loaded, never on a
// single page. The merge must preserve backend order exactly: pages
// concatenated, duplicates dropped once, no client-side re-sort.
function mkChat(jid: string, time: string, extra: Partial<UnifiedChat> = {}): UnifiedChat {
  return {
    device_id: 'dev-1',
    device_display_name: 'Line 1',
    device_state: 'logged_in',
    jid,
    name: jid,
    last_message_time: time,
    ephemeral_expiration: 0,
    created_at: '2026-12-12T00:00:00Z',
    updated_at: '2026-12-12T00:00:00Z',
    archived: false,
    ...extra,
  } as UnifiedChat;
}

describe('chat list order (backend order preserved)', () => {
  it('single page is returned exactly as the backend ordered it', () => {
    const page = [
      mkChat('111@s.whatsapp.net', '2026-12-12T08:00:00Z'),
      mkChat('222@s.whatsapp.net', '2026-12-12T07:00:00Z', {is_pinned: true, pinned_at_ms: 5}),
    ];
    assert.deepEqual(mergePaginatedChats(page, []).map((c) => c.jid), [
      '111@s.whatsapp.net',
      '222@s.whatsapp.net',
    ]);
  });

  it('load-more concatenates pages without re-sorting by client-parsed time or pin', () => {
    // Backend order across two pages: pinned first (backend), then
    // parsed instants — including the naive and whitespace-padded
    // nanosecond values the old UI sort misread.
    const pageZero = [
      mkChat('pinned@s.whatsapp.net', '2026-12-10T08:00:00Z', {is_pinned: true, pinned_at_ms: 9}),
      mkChat('embedded@s.whatsapp.net', '2026-12-12T08:00:00Z'),
    ];
    const pageOne = [
      mkChat('naive@s.whatsapp.net', '2026-12-12 09:30:00'),
      mkChat('padded@s.whatsapp.net', ' 2026-12-12T07:00:00.123456789Z '),
      mkChat('garbage@s.whatsapp.net', 'not-a-time'),
    ];
    assert.deepEqual(
      mergePaginatedChats(pageZero, pageOne).map((c) => c.jid),
      [
        'pinned@s.whatsapp.net',
        'embedded@s.whatsapp.net',
        'naive@s.whatsapp.net',
        'padded@s.whatsapp.net',
        'garbage@s.whatsapp.net',
      ],
    );
  });

  it('pagination walk equals the full backend order exactly once (no duplicates, no loss)', () => {
    const full = Array.from({length: 25}, (_, i) =>
      mkChat(`${1000 + i}@s.whatsapp.net`, `2026-12-12T00:00:${String(59 - i).padStart(2, '0')}Z`),
    );
    let merged: UnifiedChat[] = [];
    for (let offset = 0; offset < full.length; offset += 10) {
      merged = mergePaginatedChats(merged, full.slice(offset, offset + 10), true);
    }
    assert.deepEqual(merged.map((c) => c.jid), full.map((c) => c.jid));
  });

  it('duplicate across pages keeps first position; page-0 data wins by default', () => {
    const pageZero = [
      mkChat('111@s.whatsapp.net', '2026-12-12T12:00:00Z', {name: 'Fresh', unread_count: 0}),
      mkChat('222@s.whatsapp.net', '2026-12-12T11:00:00Z'),
    ];
    const extra = [
      mkChat('111@s.whatsapp.net', '2026-12-12T09:00:00Z', {name: 'Stale', unread_count: 5}),
      mkChat('333@s.whatsapp.net', '2026-12-12T10:00:00Z'),
    ];
    const merged = mergePaginatedChats(pageZero, extra);
    assert.deepEqual(
      merged.map((c) => `${c.jid}:${c.name}:${c.unread_count ?? 0}`),
      ['111@s.whatsapp.net:Fresh:0', '222@s.whatsapp.net:222@s.whatsapp.net:0', '333@s.whatsapp.net:333@s.whatsapp.net:0'],
    );
  });

  it('load-more duplicate keeps earlier position but takes the fresher fetched data', () => {
    const earlierPages = [
      mkChat('111@s.whatsapp.net', '2026-12-12T12:00:00Z', {name: 'Old copy', unread_count: 1}),
      mkChat('222@s.whatsapp.net', '2026-12-12T11:00:00Z'),
    ];
    const fetched = [
      mkChat('111@s.whatsapp.net', '2026-12-12T12:30:00Z', {name: 'New copy', unread_count: 3}),
      mkChat('333@s.whatsapp.net', '2026-12-12T10:00:00Z'),
    ];
    const merged = mergePaginatedChats(earlierPages, fetched, true);
    assert.deepEqual(
      merged.map((c) => `${c.jid}:${c.name}:${c.unread_count ?? 0}`),
      ['111@s.whatsapp.net:New copy:3', '222@s.whatsapp.net:222@s.whatsapp.net:0', '333@s.whatsapp.net:333@s.whatsapp.net:0'],
    );
  });
});
