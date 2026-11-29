import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {insertAtCursor} from '../src/lib/insert-at-cursor.ts';

/**
 * Unit tests for the shared insert-at-cursor helper (track A1, reused by A2).
 * Pure function: no DOM needed. Cursor positions are UTF-16 offsets, matching
 * HTMLInputElement/HTMLTextAreaElement selectionStart/selectionEnd.
 */

describe('insertAtCursor', () => {
  it('inserts at the start of the text', () => {
    const result = insertAtCursor('hello', '😀', 0, 0);
    assert.equal(result.value, '😀hello');
    assert.equal(result.cursor, 2);
  });

  it('inserts in the middle of the text', () => {
    const result = insertAtCursor('hello', '😀', 2, 2);
    assert.equal(result.value, 'he😀llo');
    assert.equal(result.cursor, 4);
  });

  it('inserts at the end of the text', () => {
    const result = insertAtCursor('hello', '😀', 5, 5);
    assert.equal(result.value, 'hello😀');
    assert.equal(result.cursor, 7);
  });

  it('inserts into an empty draft', () => {
    const result = insertAtCursor('', '😀', 0, 0);
    assert.equal(result.value, '😀');
    assert.equal(result.cursor, 2);
  });

  it('appends at the end when no cursor position is known', () => {
    const result = insertAtCursor('hello', '😀', null, null);
    assert.equal(result.value, 'hello😀');
    assert.equal(result.cursor, 7);
  });

  it('replaces a selected range', () => {
    const result = insertAtCursor('hello world', '😀', 6, 11);
    assert.equal(result.value, 'hello 😀');
    assert.equal(result.cursor, 8);
  });

  it('clamps out-of-range positions instead of throwing', () => {
    const result = insertAtCursor('hi', '😀', 99, 99);
    assert.equal(result.value, 'hi😀');
    assert.equal(result.cursor, 4);
  });

  it('keeps the cursor right after the inserted text', () => {
    const result = insertAtCursor('ab cd', '👍', 3, 3);
    assert.equal(result.value, 'ab 👍cd');
    assert.equal(result.cursor, 5);
    assert.equal(result.value.slice(0, result.cursor), 'ab 👍');
  });
});
