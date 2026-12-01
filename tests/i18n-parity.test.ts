import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {arabicTranslations} from '../src/lib/i18n.ts';
import en from '../src/lib/i18n-en.ts';

/**
 * Task 2.11 (U14/U15) — i18n parity: every Arabic key must exist in
 * English and vice versa, at every nesting level. The `en` object is
 * already typed `AppTranslations`, so a missing English key fails the
 * build — but a missing Arabic key (a key added to `en` only) would
 * silently fall back, and a key added to `ar` only would never be
 * translated. This test compares the key sets both ways.
 *
 * Functions count as leaves (parameterised keys such as
 * `newMessageFromAccount(sender, account)`); only plain objects are
 * descended into.
 */
function collectKeyPaths(value: unknown, prefix: string, out: string[]): void {
  if (typeof value !== 'object' || value === null) {
    out.push(prefix);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof child === 'object' && child !== null) {
      collectKeyPaths(child, path, out);
    } else {
      out.push(path);
    }
  }
}

describe('i18n parity (U14/U15)', () => {
  it('Arabic and English translations have identical key sets', () => {
    const arPaths: string[] = [];
    const enPaths: string[] = [];
    collectKeyPaths(arabicTranslations, '', arPaths);
    collectKeyPaths(en, '', enPaths);
    const arOnly = arPaths.filter((p) => !enPaths.includes(p));
    const enOnly = enPaths.filter((p) => !arPaths.includes(p));
    assert.deepEqual(arOnly, [], `keys only in Arabic: ${arOnly.join(', ')}`);
    assert.deepEqual(enOnly, [], `keys only in English: ${enOnly.join(', ')}`);
  });

  it('the new Phase 2 keys exist in both languages', () => {
    const arPaths: string[] = [];
    collectKeyPaths(arabicTranslations, '', arPaths);
    for (const key of [
      'scheduled.recurrenceEndAfterStart',
      'chats.noteRelativeNow',
      'chats.noteRelativeMinutes',
      'chats.noteRelativeHours',
      'chats.noteRelativeDays',
      'chats.connectionFilterMixed',
    ]) {
      assert.ok(arPaths.includes(key), `missing Arabic key: ${key}`);
    }
  });
});
