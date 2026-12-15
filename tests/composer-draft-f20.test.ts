import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {
  composerDraftKey,
  getComposerDraft,
  setComposerDraft,
  setComposerDraftScope,
} from '../src/features/chat/composer-drafts.ts';

describe('F-20 composer drafts', () => {
  it('keeps a separate draft per connection+device+chat', () => {
    setComposerDraftScope('tenant-a:7');
    const a = composerDraftKey('c1', 'd1', '9665@s.whatsapp.net');
    const b = composerDraftKey('c1', 'd1', '2010@s.whatsapp.net');
    const sameChatOtherGateway = composerDraftKey('c2', 'd1', '9665@s.whatsapp.net');
    setComposerDraft(a, 'مسودة أ');
    setComposerDraft(b, 'draft b');
    assert.equal(getComposerDraft(a), 'مسودة أ');
    assert.equal(getComposerDraft(b), 'draft b');
    assert.equal(getComposerDraft(sameChatOtherGateway), '');
    // Clearing (send) removes only that chat's draft.
    setComposerDraft(a, '');
    assert.equal(getComposerDraft(a), '');
    assert.equal(getComposerDraft(b), 'draft b');
    setComposerDraft(b, '');
  });

  it('message view restores the chat draft instead of wiping it on switch', () => {
    const view = readFileSync('src/features/chat/message-view.tsx', 'utf8');
    assert.match(view, /setDraft\(getComposerDraft\(/);
    assert.doesNotMatch(view, /setSearch\(''\);\s*\n\s*setMediaOnly\(false\);\s*\n\s*setDraft\(''\)/);
  });

  it('composer is a multiline textarea: Enter sends, Shift+Enter breaks', () => {
    const composer = readFileSync('src/features/chat/message-composer.tsx', 'utf8');
    assert.match(composer, /<textarea/);
    assert.match(composer, /rows=\{1\}/);
    assert.match(composer, /event\.key === 'Enter' && !event\.shiftKey/);
    assert.match(composer, /requestSubmit\(\)/);
  });
});
