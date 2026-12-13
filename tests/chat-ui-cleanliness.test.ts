import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {
  formatNavUnreadCount,
  formatSecondaryChatPhone,
  shouldShowAccountFilter,
  shouldShowNavUnreadBadge,
  shouldShowRowAccountName,
  shouldShowRowLifecycle,
} from '../src/features/chat/chat-ui-helpers.ts';

describe('Chats Screen Decluttering & Unread Hygiene', () => {
  it('suppresses duplicate phone number when contact displayName is already the phone number', () => {
    assert.equal(formatSecondaryChatPhone('+966 50 123 4567', '+966 50 123 4567'), null);
    assert.equal(formatSecondaryChatPhone('  +966 50 123 4567  ', '+966 50 123 4567'), null);
    assert.equal(formatSecondaryChatPhone('أحمد محمد', '+966 50 123 4567'), '+966 50 123 4567');
    assert.equal(formatSecondaryChatPhone('أحمد محمد', ''), null);
    // Same number in a different format is still a duplicate (audit §4.3).
    assert.equal(formatSecondaryChatPhone('+20 101 234 5678', '201012345678'), null);
    assert.equal(formatSecondaryChatPhone('201012345678', '+20 101 234 5678'), null);
    assert.equal(formatSecondaryChatPhone('أحمد محمد', '+20 101 234 5678'), '+20 101 234 5678');
  });

  it('hides single-account filter dropdown and single-account row labels unless multi-account or filtered', () => {
    assert.equal(shouldShowAccountFilter(0, 0), false);
    assert.equal(shouldShowAccountFilter(1, 0), false);
    assert.equal(shouldShowAccountFilter(1, 1), true);
    assert.equal(shouldShowAccountFilter(2, 0), true);

    assert.equal(shouldShowRowAccountName(0), false);
    assert.equal(shouldShowRowAccountName(1), false);
    assert.equal(shouldShowRowAccountName(2), true);
  });

  it('omits redundant pending/closed status text on rows inside dedicated pending/closed tabs', () => {
    assert.equal(shouldShowRowLifecycle('pending', 'pending'), false);
    assert.equal(shouldShowRowLifecycle('closed', 'closed'), false);
    assert.equal(shouldShowRowLifecycle('all', 'pending'), true);
    assert.equal(shouldShowRowLifecycle('me', 'open'), true);
    assert.equal(shouldShowRowLifecycle('pending', 'open'), true);
    assert.equal(shouldShowRowLifecycle(undefined, 'pending'), true);
  });

  it('hides global unread badge while already viewing the active route and formats actual unread counts without 99+ cap', () => {
    assert.equal(shouldShowNavUnreadBadge(true, 150), false);
    assert.equal(shouldShowNavUnreadBadge(false, 0), false);
    assert.equal(shouldShowNavUnreadBadge(false, 150), true);

    assert.equal(formatNavUnreadCount(0), '0');
    assert.equal(formatNavUnreadCount(7), '7');
    assert.equal(formatNavUnreadCount(150), '150');
    // P1-7: counts route through formatNumber, so thousands group (was '1240').
    assert.equal(formatNavUnreadCount(1240), '1,240');
  });

  it('keeps ChatList and AppShell free of redundant global unread widgets and 99+ caps, and shows unread badges on /chats and /groups', () => {
    const chatListSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/chat/chat-list.tsx'),
      'utf8',
    );
    const appShellSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/layout/app-shell.tsx'),
      'utf8',
    );
    assert.equal(chatListSource.includes('user-unread-widget'), false);
    assert.equal(chatListSource.includes('totalUnreadCount'), false);
    assert.equal(chatListSource.includes('userUnreadTitle'), false);
    assert.equal(chatListSource.includes("'99+'"), false);
    assert.equal(appShellSource.includes("'99+'"), false);
    assert.equal(appShellSource.includes("to === '/groups'"), true);
    assert.equal(appShellSource.includes('totalGroupsUnread'), true);
  });
});


describe('chat row identity + bidi (chats-list audit P1-4)', () => {
  it('uses the LID-safe display phone and bidi-isolates name and time', () => {
    const rowSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/chat/chat-list-row.tsx'),
      'utf8',
    );
    assert.equal(rowSource.includes('displayPhoneFromJid(chat.jid)'), true);
    assert.equal(rowSource.includes('formatJidPhone'), false);
    assert.equal(rowSource.includes('<bdi'), true);
    assert.equal(rowSource.includes('dir="ltr"'), true);
  });
});

describe('@lid identity on header/panel/forward + group sender bidi (PR #96 retest)', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

  it('header and panel fall back to the localized unnamed label', () => {
    assert.equal(
      read('src/features/chat/message-view.tsx').includes(
        'chatDisplayName(resolvedChat, t.chats.unknownContact)',
      ),
      true,
    );
    assert.equal(
      read('src/features/chat/message-view-header.tsx').includes(
        'displayName || t.chats.unknownContact',
      ),
      true,
    );
    assert.equal(
      read('src/features/chat/chat-contact-panel.tsx').includes(
        'displayName || chatDisplayName(chat, t.chats.unknownContact)',
      ),
      true,
    );
  });

  it('panel shows the identifier once, in its labelled row only', () => {
    const panel = read('src/features/chat/chat-contact-panel.tsx');
    assert.equal(panel.split('{identifier}').length - 1, 1);
    assert.equal(panel.includes('identifierLabel'), true);
  });

  it('forward never fills the recipient box with a raw JID', () => {
    const forward = read('src/features/chat/forward-message-dialog.tsx');
    assert.equal(forward.includes('setRecipient(jid)'), false);
    assert.equal(forward.includes('chatDisplayName(chat, t.chats.unknownContact)'), true);
    assert.equal(forward.includes('t.chats.contactJidLabel'), true);
    assert.equal(forward.includes('selectedRecentJid || toWhatsAppJid(recipient)'), true);
  });

  it('forward recent chats wrap instead of clipping in a native select (PR #99 retest)', () => {
    const forward = read('src/features/chat/forward-message-dialog.tsx');
    assert.equal(forward.includes('id="forward-recent-chat"'), false);
    assert.equal(forward.includes('role="radiogroup"'), true);
    assert.equal(forward.includes('role="radio"'), true);
    assert.equal(forward.includes('break-words'), true);
    assert.equal(forward.includes('break-all'), true);
    assert.equal(forward.includes('max-h-56'), true);
  });

  it('no surface renders a stored display name raw (PR #99 retest)', () => {
    assert.equal(
      read('src/features/chat/message-reactions.ts').includes('senderDisplayName(reaction)'),
      true,
    );
    assert.equal(
      read('src/features/chat/schedule-dialog.tsx').includes(
        'chatDisplayName(chat, t.chats.unknownContact)',
      ),
      true,
    );
    assert.equal(
      read('src/features/groups/group-participants-panel.tsx').includes(
        'member.display_name || member.phone_number || member.jid',
      ),
      false,
    );
    assert.equal(
      read('src/features/misc/status-helpers.ts').includes('senderDisplayName(item)'),
      true,
    );
    assert.equal(
      read('src/lib/notifications.ts').includes('senderDisplayName({'),
      true,
    );
  });

  it('group sender name is bidi-isolated and start-aligned', () => {
    const bubble = read('src/features/chat/message-bubble.tsx');
    assert.equal(bubble.includes('senderDisplayName(message, t.chats.unknownContact)'), true);
    assert.equal(bubble.includes('<bdi dir="ltr">'), true);
    assert.equal(bubble.includes('mb-1 text-start text-xs font-medium text-primary'), true);
  });
});
