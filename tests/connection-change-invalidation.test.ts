import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {QueryClient} from '@tanstack/react-query';
import {invalidateConnectionScopedQueries} from '../src/lib/connection-invalidation.ts';

/**
 * Task 2.6 (U10) — adding / removing / toggling a gateway, or creating
 * a device, invalidated only ['gowa-connections'], ['devices'] and the
 * inbox. Every other connection-scoped list kept its stale snapshot:
 * groups, unread counts, misc statuses, schedules, account contacts,
 * newsletters, group workspace, media, assignable agents, notes,
 * avatars, analytics. One shared helper invalidates them all, used by
 * both the connections manager and the create-device dialog.
 *
 * Written RED before the fix.
 */
describe('connection-change-invalidation (U10)', () => {
  it('invalidates every connection-scoped query root and nothing else', () => {
    const client = new QueryClient();
    const scopedKeys: Array<readonly unknown[]> = [
      ['gowa-connections'],
      ['devices', ''],
      ['unified-chats', [{connectionId: '', deviceId: 'd1'}]],
      ['unified-messages', '', 'd1', '201000000001@s.whatsapp.net'],
      ['chat-lifecycle', '', 'd1', '201000000001@s.whatsapp.net'],
      ['unified-groups', []],
      ['unified-groups-unread'],
      ['misc-statuses', 'd1'],
      ['newsletters', 'd1'],
      ['newsletter-live-updates', 'd1'],
      ['schedules', 'd1'],
      ['unified-chat-schedules', 'd1', '201000000001@s.whatsapp.net'],
      ['account-contacts', 'd1'],
      ['account-privacy', '', 'd1'],
      // Review fix (2.6): device settings keyed by the bare device still
      // survive a connection change — business hours, close ratings,
      // daily reset and call auto-reject must invalidate with the rest.
      ['account-business-hours', '', 'd1'],
      ['account-close-ratings', '', 'd1'],
      ['account-daily-reset', '', 'd1'],
      ['call-auto-reject', '', 'd1'],
      ['group-info', 'd1', '120363000000000001@g.us'],
      ['group-participants', 'd1', '120363000000000001@g.us'],
      ['group-requests', 'd1', '120363000000000001@g.us'],
      ['unified-media', 'd1', '201000000001@s.whatsapp.net', 'm1'],
      ['assignable-agents', '', 'd1'],
      ['unified-accounts-assign'],
      ['unified-chat-notes', '', 'd1', '201000000001@s.whatsapp.net'],
      ['unified-chat-notes-history', '', 'd1', '201000000001@s.whatsapp.net', 'n1'],
      ['contact-avatar', '', 'd1', '201000000001@s.whatsapp.net'],
      ['analytics', 'overview'],
    ];
    const unscopedKeys: Array<readonly unknown[]> = [
      ['roles'],
      ['users'],
      ['inbox-policy'],
      ['permissions-catalog'],
    ];
    for (const key of [...scopedKeys, ...unscopedKeys]) {
      client.setQueryData(key, {stored: true});
    }

    invalidateConnectionScopedQueries(client);

    for (const key of scopedKeys) {
      assert.equal(
        client.getQueryState(key)?.isInvalidated,
        true,
        `expected invalidated: ${JSON.stringify(key)}`,
      );
    }
    for (const key of unscopedKeys) {
      assert.equal(
        client.getQueryState(key)?.isInvalidated,
        false,
        `expected untouched: ${JSON.stringify(key)}`,
      );
    }
  });
});
