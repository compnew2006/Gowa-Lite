import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// Chats-list audit §9 / P2-8 (discoverability + contrast).
//
// Measured before the fix (WCAG 2.x relative-luminance ratio, small
// text AA needs >= 4.5; row text is 11-11.5px):
//   secondary (--muted-foreground) light #667781:
//     on sidebar #ffffff 4.65, on selected/hover row #f5f4f2 4.23,
//     on muted #efeeec 4.01  -> below AA off the plain sidebar
//   secondary dark #8696a0:
//     on sidebar #161717 5.89, on selected row #242626 4.99,
//     on muted #202c33 4.68  -> passes
//   amber status light amber-700 (~#bb4d00):
//     on sidebar 5.03, on selected row 4.58 -> passes
//   amber status dark amber-400 (~#ffb900):
//     on sidebar 10.43, on selected row 8.83 -> passes
// So only the light secondary token is raised (one step darker);
// amber and dark secondary already meet AA and stay untouched.

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

function themeTokens(css: string, selector: string): Record<string, string> {
  const block = css.match(new RegExp(`\\${selector} \\{([^}]*)\\}`))?.[1];
  assert.ok(block, `${selector} token block exists`);
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/gi)) {
    tokens[match[1]] = match[2].toLowerCase();
  }
  return tokens;
}

describe('P2-8 secondary/amber contrast (WCAG AA small text)', () => {
  const css = read('src/index.css');
  const themes = [
    {name: 'light', tokens: themeTokens(css, ':root')},
    {name: 'dark', tokens: themeTokens(css, '.dark')},
  ];

  it('secondary text meets 4.5:1 on sidebar, selected-row and muted surfaces', () => {
    for (const {name, tokens} of themes) {
      const fg = tokens['--muted-foreground'];
      for (const surface of ['--sidebar', '--secondary', '--muted']) {
        const ratio = contrastRatio(fg, tokens[surface]);
        assert.ok(
          ratio >= 4.5,
          `${name} muted-foreground ${fg} on ${surface} ${tokens[surface]} = ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }
  });

  it('amber status text meets 4.5:1 on sidebar and selected-row surfaces', () => {
    // Tailwind v4 amber-700/amber-400 oklch values rendered to sRGB.
    const amber = {light: '#bb4d00', dark: '#ffb900'} as const;
    const row = read('src/features/chat/chat-list-row.tsx');
    assert.match(row, /text-amber-700 dark:text-amber-400/);
    for (const {name, tokens} of themes) {
      const fg = amber[name as keyof typeof amber];
      for (const surface of ['--sidebar', '--secondary']) {
        const ratio = contrastRatio(fg, tokens[surface]);
        assert.ok(
          ratio >= 4.5,
          `${name} amber ${fg} on ${surface} ${tokens[surface]} = ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }
  });
});

describe('P2-8 row options chevron discoverability', () => {
  it('stays visible at fixed width on touch (pointer: coarse), hover-only on fine pointers', () => {
    const row = read('src/features/chat/chat-list-row.tsx');
    assert.match(row, /pointer-coarse:w-6/);
    assert.match(row, /pointer-coarse:h-6/);
    assert.match(row, /pointer-coarse:opacity-100/);
    // Fine-pointer behaviour is unchanged: reveal on hover/focus.
    assert.match(row, /group-hover:w-6/);
    assert.match(row, /group-focus-within:w-6/);
  });
});

describe('P2-8 composer placeholder at 390px', () => {
  it('gives the input room: compact icon buttons below sm, smaller placeholder', () => {
    const composer = read('src/features/chat/message-composer.tsx');
    assert.doesNotMatch(composer, /flex size-9 shrink-0/);
    assert.match(composer, /size-8 shrink-0[^"]*sm:size-9/);
    assert.match(composer, /placeholder:text-\[13px\]/);
    assert.match(composer, /sm:placeholder:text-sm/);
  });

  it('offline placeholder is short enough for the 390px input', () => {
    // The offline banner above the composer already explains the
    // state in full; the placeholder only needs the short form or
    // it clips at 390px (EN especially).
    assert.match(read('src/lib/i18n.ts'), /accountCurrentlyOffline: 'الحساب غير متصل',/);
    assert.match(read('src/lib/i18n-en.ts'), /accountCurrentlyOffline: 'Account offline',/);
  });
});

describe('390px crowded row + reply placeholder clipping (PR #109 retest)', () => {
  it('row meta line wraps so status/account labels keep natural width', () => {
    const row = read('src/features/chat/chat-list-row.tsx');
    // Markers wrap to a second line instead of squeezing the labels.
    assert.match(row, /flex flex-wrap items-center gap-x-1\.5 gap-y-0\.5/);
    // Account + lifecycle labels no longer shrink below their text.
    assert.match(row, /max-w-\[50%\] shrink-0 truncate font-medium text-foreground\/80/);
    assert.match(row, /'max-w-full shrink-0 truncate font-medium'/);
    // Other-account line wraps instead of truncating the account name.
    assert.doesNotMatch(row, /gap-1\.5 truncate text-\[11px\]/);
    // Touch chevron from P2-8 is untouched.
    assert.match(row, /pointer-coarse:w-6/);
  });

  it('narrow composer uses the short reply placeholder, full text in title', () => {
    const composer = read('src/features/chat/message-composer.tsx');
    assert.match(composer, /matchMedia\?\.\('\(max-width: 639px\)'\)/);
    assert.match(composer, /isNarrow\s*\?\s*t\.chats\.replyPlaceholderShort/);
    assert.match(composer, /title=\{isNarrow \? t\.chats\.replyPlaceholder\(deviceDisplayName\)/);
    // Short forms fit the ~130px input at 390px for any account name;
    // the account name itself stays in the chat header + title.
    assert.match(read('src/lib/i18n.ts'), /replyPlaceholderShort: 'اكتب ردك\.\.\.',/);
    assert.match(read('src/lib/i18n-en.ts'), /replyPlaceholderShort: 'Write your reply\.\.\.',/);
    // Offline placeholder from PR #16 is unchanged.
    assert.match(read('src/lib/i18n.ts'), /accountCurrentlyOffline: 'الحساب غير متصل',/);
    assert.match(read('src/lib/i18n-en.ts'), /accountCurrentlyOffline: 'Account offline',/);
  });
});
