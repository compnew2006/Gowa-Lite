import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {normalizeWhatsAppJid} from '../shared/whatsapp-identity.ts';

describe('F-20 local number without country code', () => {
  it('rejects bare numbers starting with 0 (would fabricate a wrong JID)', () => {
    for (const input of ['01001234567', '0501234567', '0 100 123 4567', '+01001234567', '00966501234567', '٠١٠٠١٢٣٤٥٦٧']) {
      assert.equal(normalizeWhatsAppJid(input), '', input);
    }
  });

  it('still accepts full international numbers and explicit JIDs', () => {
    assert.equal(normalizeWhatsAppJid('+966 50 123 4567'), '966501234567@s.whatsapp.net');
    assert.equal(normalizeWhatsAppJid('201001234567'), '201001234567@s.whatsapp.net');
    // Meta's official PSA chat and group/lid JIDs are not phone numbers.
    assert.equal(normalizeWhatsAppJid('0@s.whatsapp.net'), '0@s.whatsapp.net');
    assert.equal(normalizeWhatsAppJid('120363123456@g.us'), '120363123456@g.us');
    assert.equal(normalizeWhatsAppJid('123456@lid'), '123456@lid');
  });
});
