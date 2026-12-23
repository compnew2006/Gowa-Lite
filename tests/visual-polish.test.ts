import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// Visual polish guardrails: one motion/elevation language in index.css,
// entrance animation only on floating/empty surfaces — never on
// virtualized chat rows or message bubbles (they mount while scrolling).
const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('visual polish motion language', () => {
  const css = read('src/index.css');

  it('defines shared motion and elevation tokens for both themes', () => {
    for (const token of ['--motion-fast', '--motion-base', '--motion-slow', '--ease-out-soft', '--ease-pop']) {
      assert.ok(css.includes(`${token}:`), `${token} token exists`);
    }
    // Elevation steps are redefined for dark surfaces.
    assert.equal(css.match(/--elevation-pop:/g)?.length, 2);
    assert.equal(css.match(/--elevation-card:/g)?.length, 2);
  });

  it('reduced motion also cancels stagger delays', () => {
    const block = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    assert.match(block, /animation-duration: 0\.01ms !important/);
    assert.match(block, /animation-delay: 0ms !important/);
    assert.match(block, /transition-duration: 0\.01ms !important/);
  });

  it('keeps entrance animation off virtualized rows and bubbles', () => {
    for (const rel of [
      'src/features/chat/chat-list-row.tsx',
      'src/features/chat/message-bubble.tsx',
      'src/features/chat/message-album-bubble.tsx',
    ]) {
      const source = read(rel);
      // The reaction pill / gallery grid may pop; the row/bubble shell may not.
      assert.equal(source.includes('empty-rise'), false, `${rel} has no empty-state entrance`);
      assert.equal(source.includes('drawer-in'), false, `${rel} has no drawer entrance`);
    }
    const row = read('src/features/chat/chat-list-row.tsx');
    assert.equal(row.includes('surface-pop'), false);
    assert.equal(row.includes('stagger'), false);
  });

  it('floating surfaces opt into the shared pop entrance', () => {
    for (const rel of [
      'src/components/ui/dialog.tsx',
      'src/features/chat/emoji-picker.tsx',
      'src/features/chat/canned-responses-picker.tsx',
      'src/features/chat/chat-row-menu.tsx',
      'src/components/layout/avatar-menu.tsx',
    ]) {
      assert.ok(read(rel).includes('surface-pop'), `${rel} uses surface-pop`);
    }
  });
});
