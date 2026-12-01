import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {QueryClient} from '@tanstack/react-query';
import {markPrivateChatReadInInboxCache} from '../src/features/chat/inbox-queries.ts';
import type {UnifiedChatsResponse, UnifiedChat} from '../src/api/types.ts';
import {
  buildChatViewersPayload,
  createPresenceRegistry,
  getChatViewers,
  registerChatViewing,
} from '../shared/presence.ts';
import {
  buildChatDeepLink,
  buildConversationDeepLink,
  buildGroupDeepLink,
} from '../src/lib/deep-links.ts';

/**
 * Task 2.9 (U7 + U8 + U12) — the same (device, chat) on two gateways
 * must stay apart in three more places:
 *
 * - U7: marking a private chat read in the inbox cache must clear only
 *   that connection's copy (today it clears both copies of the chat).
 * - U8: presence is per gateway — a viewer of the chat on A must not
 *   appear in (or receive) B's viewer list. Warning only (decision 7):
 *   the registry still gates nothing.
 * - U12: toast deep links must carry the connection, or the chats page
 *   opens the chat on the wrong gateway (first match wins there).
 *
 * Written RED before the fix.
 */
const JID = '201000000001@s.whatsapp.net';
const GROUP_JID = '120363000000000001@g.us';

function makeChat(connectionId: string, unread: number): UnifiedChat {
  return {
    jid: JID,
    name: `Chat on ${connectionId}`,
    last_message_time: '',
    ephemeral_expiration: 0,
    created_at: '',
    updated_at: '',
    archived: false,
    device_id: 'd1',
    device_display_name: 'Line',
    device_state: 'logged_in',
    connection_id: connectionId,
    unread_count: unread,
  };
}

describe('pair-scoped-read-presence-links (U7/U8/U12)', () => {
  it('U7: marking one connection read clears only that connection copy', () => {
    const client = new QueryClient();
    const response: UnifiedChatsResponse = {
      data: [makeChat('connA', 3), makeChat('connB', 5)],
      total: 2,
      accounts: [],
      device_errors: [],
      total_unread: 8,
      pagination: {limit: 50, offset: 0, total: 2, has_more: false},
    };
    client.setQueryData(['unified-chats', [{connectionId: '', deviceId: 'd1'}]], response);

    markPrivateChatReadInInboxCache(client, 'd1', JID, 'connB');

    const updated = client.getQueryData<UnifiedChatsResponse>([
      'unified-chats',
      [{connectionId: '', deviceId: 'd1'}],
    ]);
    assert.ok(updated);
    assert.equal(updated.data[0]?.unread_count, 3, 'the A copy keeps its unread');
    assert.equal(updated.data[1]?.unread_count, 0, 'the B copy is cleared');
    assert.equal(updated.total_unread, 3);
  });

  it('U7: marking read without a connection keeps the legacy behaviour (both copies)', () => {
    const client = new QueryClient();
    const response: UnifiedChatsResponse = {
      data: [makeChat('connA', 3), makeChat('connB', 5)],
      total: 2,
      accounts: [],
      device_errors: [],
      total_unread: 8,
      pagination: {limit: 50, offset: 0, total: 2, has_more: false},
    };
    client.setQueryData(['unified-chats', [{connectionId: '', deviceId: 'd1'}]], response);

    markPrivateChatReadInInboxCache(client, 'd1', JID);

    const updated = client.getQueryData<UnifiedChatsResponse>([
      'unified-chats',
      [{connectionId: '', deviceId: 'd1'}],
    ]);
    assert.ok(updated);
    assert.equal(updated.total_unread, 0);
  });

  it('U8: viewers are scoped per gateway', () => {
    const registry = createPresenceRegistry();
    registerChatViewing(registry, {
      userId: 1,
      displayName: 'User A',
      deviceId: 'd1',
      chatJid: JID,
      connectionId: 'socket-a',
      gatewayConnectionId: 'connA',
    });
    registerChatViewing(registry, {
      userId: 2,
      displayName: 'User B',
      deviceId: 'd1',
      chatJid: JID,
      connectionId: 'socket-b',
      gatewayConnectionId: 'connB',
    });

    assert.deepEqual(
      getChatViewers(registry, 'd1', JID, 'connA').map((v) => v.user_id),
      [1],
    );
    assert.deepEqual(
      getChatViewers(registry, 'd1', JID, 'connB').map((v) => v.user_id),
      [2],
    );
    assert.equal(getChatViewers(registry, 'd1', JID).length, 2, 'unfiltered keeps both');
  });

  it('U8: the viewers payload carries the gateway connection id', () => {
    const payload = buildChatViewersPayload(
      'd1',
      JID,
      [{user_id: 2, display_name: 'User B'}],
      'connB',
    );
    assert.equal(payload.result.connection_id, 'connB');
  });

  it('U12: chat deep links carry the connection when given', () => {
    assert.equal(
      buildChatDeepLink('d1', JID, 'connB'),
      `/chats?device=d1&jid=${encodeURIComponent(JID)}&connection=connB`,
    );
    assert.equal(
      buildChatDeepLink('d1', JID),
      `/chats?device=d1&jid=${encodeURIComponent(JID)}`,
    );
  });

  it('U12: group and conversation deep links carry the connection when given', () => {
    assert.equal(
      buildGroupDeepLink('d1', GROUP_JID, 'connA'),
      `/groups?device=d1&jid=${encodeURIComponent(GROUP_JID)}&connection=connA`,
    );
    assert.equal(
      buildConversationDeepLink('d1', GROUP_JID, 'connA'),
      `/groups?device=d1&jid=${encodeURIComponent(GROUP_JID)}&connection=connA`,
    );
    assert.equal(
      buildConversationDeepLink('d1', JID, 'connB'),
      `/chats?device=d1&jid=${encodeURIComponent(JID)}&connection=connB`,
    );
  });
});
