import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  chatDisplayName,
  displayPhoneFromJid,
  formatPhoneDisplay,
  isPhoneLikeDisplayName,
  phoneFromJid,
  senderDisplayName,
} from '../src/features/chat/display-name.ts';

/**
 * Phase 3 Path C — P1-12 (decision 13): the phone number may only be derived
 * from a JID that ends in @s.whatsapp.net or @c.us. An @lid JID is a linked
 * identity, not a phone number, and must never be displayed as one.
 */
describe('phoneFromJid', () => {
  it('derives the number from @s.whatsapp.net JIDs', () => {
    assert.equal(phoneFromJid('966500000001@s.whatsapp.net'), '966500000001');
  });

  it('derives the number from @c.us JIDs', () => {
    assert.equal(phoneFromJid('966500000001@c.us'), '966500000001');
  });

  it('strips a device suffix before the @', () => {
    assert.equal(phoneFromJid('966500000001:7@s.whatsapp.net'), '966500000001');
  });

  it('returns empty for @lid JIDs', () => {
    assert.equal(phoneFromJid('123456789@lid'), '');
  });

  it('returns empty for group JIDs', () => {
    assert.equal(phoneFromJid('123456789@g.us'), '');
  });

  it('returns empty for a bare number without a phone JID suffix', () => {
    assert.equal(phoneFromJid('966500000001'), '');
  });

  it('returns empty for missing JIDs', () => {
    assert.equal(phoneFromJid(''), '');
    assert.equal(phoneFromJid(undefined), '');
    assert.equal(phoneFromJid(null), '');
  });
});


describe('normalized phone display (chats-list audit P1-4)', () => {
  it('formats one canonical + grouped display form', () => {
    assert.equal(formatPhoneDisplay('966500000001'), '+966 50 000 0001');
    assert.equal(formatPhoneDisplay('+20 101 234 5678'), '+20 101 234 5678');
    assert.equal(formatPhoneDisplay('201012345678'), '+20 101 234 5678');
    assert.equal(formatPhoneDisplay('0044 20 7946 0958'), '+44 207 946 0958');
    assert.equal(formatPhoneDisplay('123'), '');
    assert.equal(formatPhoneDisplay(''), '');
  });

  it('derives the display phone only from phone JIDs, never @lid', () => {
    assert.equal(displayPhoneFromJid('966500000001@s.whatsapp.net'), '+966 50 000 0001');
    assert.equal(displayPhoneFromJid('201012345678@c.us'), '+20 101 234 5678');
    assert.equal(displayPhoneFromJid('123456789012345@lid'), '');
    assert.equal(displayPhoneFromJid('123456789@g.us'), '');
  });
});

describe('chatDisplayName identity fallback (chats-list audit P1-4)', () => {
  it('keeps a plausible stored name', () => {
    assert.equal(chatDisplayName({jid: '966500000001@s.whatsapp.net', name: 'أحمد محمد'}), 'أحمد محمد');
    assert.equal(chatDisplayName({jid: '123456789012345@lid', name: 'أحمد محمد'}), 'أحمد محمد');
  });

  it('rejects single-digit and implausible names, falling back to the phone', () => {
    for (const name of ['0', '1', '2', '12', '12345', '*', '♥', '  ']) {
      assert.equal(
        chatDisplayName({jid: '966500000001@s.whatsapp.net', name}),
        '+966 50 000 0001',
        `name ${JSON.stringify(name)}`,
      );
    }
  });

  it('never shows an @lid identifier as a phone number', () => {
    assert.equal(chatDisplayName({jid: '123456789012345@lid', name: ''}), '');
    assert.equal(chatDisplayName({jid: '123456789012345@lid', name: '2'}), '');
    assert.equal(
      chatDisplayName({jid: '123456789012345@lid', name: '123456789012345'}),
      '',
    );
  });

  it('normalizes a phone-like stored name to the canonical display form', () => {
    assert.equal(
      chatDisplayName({jid: '201012345678@s.whatsapp.net', name: '201012345678'}),
      '+20 101 234 5678',
    );
    assert.equal(
      chatDisplayName({jid: '201012345678@s.whatsapp.net', name: '+20 1012345678'}),
      '+20 101 234 5678',
    );
    assert.equal(isPhoneLikeDisplayName('+20 101 234 5678'), true);
    assert.equal(isPhoneLikeDisplayName('أحمد محمد'), false);
  });

  it('applies the same fallback to sender names', () => {
    assert.equal(
      senderDisplayName({sender_jid: '966500000001@s.whatsapp.net', sender_display_name: '1'}),
      '+966 50 000 0001',
    );
    assert.equal(
      senderDisplayName({sender_jid: '123456789012345@lid', sender_display_name: ''}),
      '',
    );
  });

  it('shows the localized unnamed label on every @lid surface (PR #96 retest)', () => {
    for (const unnamed of ['عميل بدون اسم', 'Unnamed contact']) {
      assert.equal(
        chatDisplayName({jid: '123456789012345@lid', name: ''}, unnamed),
        unnamed,
      );
      assert.equal(
        chatDisplayName({jid: '123456789012345@lid', name: '123456789012345'}, unnamed),
        unnamed,
      );
      assert.equal(
        senderDisplayName(
          {sender_jid: '123456789012345@lid', sender_display_name: '1'},
          unnamed,
        ),
        unnamed,
      );
    }
    // A real name or phone still wins over the unnamed label.
    assert.equal(
      chatDisplayName({jid: '123456789012345@lid', name: 'أحمد محمد'}, 'Unnamed contact'),
      'أحمد محمد',
    );
    assert.equal(
      chatDisplayName({jid: '966500000001@s.whatsapp.net', name: '1'}, 'Unnamed contact'),
      '+966 50 000 0001',
    );
  });

  it('treats a stored name that is a full JID as implausible (PR #99 retest)', () => {
    // @lid: unnamed label, never the raw JID, on chat and sender alike.
    for (const unnamed of ['عميل بدون اسم', 'Unnamed contact']) {
      assert.equal(
        chatDisplayName({jid: '123456789012345@lid', name: '123456789012345@lid'}, unnamed),
        unnamed,
      );
      assert.equal(
        senderDisplayName(
          {sender_jid: '123456789012345@lid', sender_display_name: '123456789012345@lid'},
          unnamed,
        ),
        unnamed,
      );
    }
    // Phone JID stored as the name: normalized phone, once.
    assert.equal(
      chatDisplayName(
        {jid: '966500000001@s.whatsapp.net', name: '966500000001@s.whatsapp.net'},
        'Unnamed contact',
      ),
      '+966 50 000 0001',
    );
    assert.equal(
      senderDisplayName(
        {sender_jid: '201012345678@c.us', sender_display_name: '201012345678@c.us'},
        'Unnamed contact',
      ),
      '+20 101 234 5678',
    );
    // Any other server, a device-suffixed JID, and a JID that is not the
    // chat's own are all identifiers, not names.
    for (const name of [
      '120363000000000000@g.us',
      '123456789@newsletter',
      '966500000001:7@s.whatsapp.net',
      ' 123456789012345@LID ',
      '999999999999999@lid',
    ]) {
      assert.equal(
        chatDisplayName({jid: '123456789012345@lid', name}, 'Unnamed contact'),
        'Unnamed contact',
        `name ${JSON.stringify(name)}`,
      );
    }
    // A name merely containing @ with spaces is still a name.
    assert.equal(
      chatDisplayName({jid: '123456789012345@lid', name: 'أحمد @ المكتب'}, 'Unnamed contact'),
      'أحمد @ المكتب',
    );
  });
});
