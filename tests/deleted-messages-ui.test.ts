import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {MessageInfo} from '../src/api/types.ts';
import {resolveChatPreview} from '../src/lib/chat-preview.ts';
import {extractWsRevokeTarget} from '../src/lib/events.ts';
import {applyRevokeToMessagePages} from '../src/features/chat/message-reactions.ts';

// Deleted-for-everyone stays visible (owner order): retained content
// flagged is_revoked + revoked_at, chat-list snippet flagged
// last_message_revoked*, and a live delete-for-everyone of a message
// the client never loaded inserts an empty placeholder — never
// invented content, never for delete-for-me, never into a redacted
// page.

const labels = {image: 'صورة', call: 'مكالمة واردة'};
const chatJid = '966500000001@s.whatsapp.net';

function msg(id: string, content: string): MessageInfo {
  return {
    id,
    chat_jid: chatJid,
    sender_jid: chatJid,
    content,
    timestamp: '2026-12-14T10:00:00.000Z',
    is_from_me: false,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
  };
}

describe('deleted messages UI contracts', () => {
  it('chat preview keeps retained text and flags it revoked', () => {
    assert.deepEqual(
      resolveChatPreview(
        {last_message_text: 'نص محفوظ', last_message_revoked: true, last_message_revoked_at: '2026-12-14T10:05:00Z'},
        labels,
      ),
      {kind: 'text', text: 'نص محفوظ', revoked: true},
    );
    assert.deepEqual(
      resolveChatPreview({last_message_type: 'image', last_message_revoked: true}, labels),
      {kind: 'media', mediaType: 'image', label: 'صورة', revoked: true},
    );
  });

  it('revoked placeholder snippet previews as marker alone, unrevoked empty stays null', () => {
    assert.deepEqual(resolveChatPreview({last_message_revoked: true}, labels), {
      kind: 'text',
      text: '',
      revoked: true,
    });
    assert.equal(resolveChatPreview({}, labels), null);
    assert.deepEqual(resolveChatPreview({last_message_text: 'عادي'}, labels), {
      kind: 'text',
      text: 'عادي',
    });
  });

  it('extracts delete_for_everyone from the revoke frame', () => {
    const target = extractWsRevokeTarget({
      code: 'MESSAGE_REVOKED',
      message: 'revoked',
      device_id: 'dev-1',
      connection_id: '',
      result: {
        chat_jid: chatJid,
        message_id: 'm-unknown',
        revoked_by: chatJid,
        revoked_at: '2026-12-14T10:05:00Z',
        is_revoked: true,
        delete_for_everyone: true,
      },
    });
    assert.ok(target);
    assert.equal(target.deleteForEveryone, true);
    assert.equal(target.messageId, 'm-unknown');

    const forMe = extractWsRevokeTarget({
      code: 'MESSAGE_REVOKED',
      message: 'revoked',
      device_id: 'dev-1',
      result: {chat_jid: chatJid, message_id: 'm-1', is_revoked: true, delete_for_everyone: false},
    });
    assert.ok(forMe);
    assert.equal(forMe.deleteForEveryone, undefined);
  });

  it('live unknown delete-for-everyone inserts an empty placeholder once', () => {
    const cache = {pages: [{data: [msg('m-1', 'أهلاً')]}], pageParams: [0]};
    const revoke = {
      messageId: 'm-unknown',
      chatJid,
      revokedBy: chatJid,
      revokedAt: '2026-12-14T10:05:00Z',
      deleteForEveryone: true,
    };
    const next = applyRevokeToMessagePages(cache, revoke);
    assert.ok(next);
    assert.equal(next.pages[0].data.length, 2);
    const placeholder = next.pages[0].data[1];
    assert.equal(placeholder.id, 'm-unknown');
    assert.equal(placeholder.content, '');
    assert.equal(placeholder.media_type, '');
    assert.equal(placeholder.is_revoked, true);
    assert.equal(placeholder.revoked_at, '2026-12-14T10:05:00Z');
    assert.equal(placeholder.timestamp, '2026-12-14T10:05:00Z');

    const again = applyRevokeToMessagePages(next, revoke);
    assert.equal(again, next, 'second delivery is a no-op');
  });

  it('no placeholder for delete-for-me, unknown chat, or redacted page', () => {
    const cache = {pages: [{data: [msg('m-1', 'أهلاً')]}], pageParams: [0]};
    assert.equal(
      applyRevokeToMessagePages(cache, {messageId: 'x', chatJid, deleteForEveryone: false}),
      cache,
    );
    assert.equal(
      applyRevokeToMessagePages(cache, {messageId: 'x', deleteForEveryone: true}),
      cache,
    );
    const redacted = {pages: [{data: [] as MessageInfo[], content_redacted: true}], pageParams: [0]};
    assert.equal(
      applyRevokeToMessagePages(redacted, {messageId: 'x', chatJid, deleteForEveryone: true}),
      redacted,
    );
  });

  it('known message is marked revoked with content retained', () => {
    const cache = {pages: [{data: [msg('m-1', 'نص يبقى')]}], pageParams: [0]};
    const next = applyRevokeToMessagePages(cache, {
      messageId: 'm-1',
      chatJid,
      revokedAt: '2026-12-14T10:05:00Z',
      deleteForEveryone: true,
    });
    assert.ok(next);
    assert.equal(next.pages[0].data.length, 1);
    assert.equal(next.pages[0].data[0].content, 'نص يبقى');
    assert.equal(next.pages[0].data[0].is_revoked, true);
    assert.equal(next.pages[0].data[0].revoked_at, '2026-12-14T10:05:00Z');
  });
});
