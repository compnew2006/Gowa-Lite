/**
 * Shared insert-at-cursor helper (track A1, reused by A2 canned responses).
 *
 * Pure function over the draft string plus the input's selection offsets, so
 * it works for both the composer's text input and a textarea: both expose
 * `selectionStart` / `selectionEnd` as UTF-16 offsets, which is what the
 * returned `cursor` is. A `null` selection means "no cursor known": append
 * at the end. Out-of-range offsets are clamped instead of throwing.
 */

export interface InsertAtCursorResult {
  value: string;
  cursor: number;
}

export function insertAtCursor(
  value: string,
  text: string,
  selectionStart: number | null,
  selectionEnd?: number | null,
): InsertAtCursorResult {
  const start =
    selectionStart === null
      ? value.length
      : Math.min(Math.max(selectionStart, 0), value.length);
  const end =
    selectionEnd === null || selectionEnd === undefined
      ? start
      : Math.min(Math.max(selectionEnd, start), value.length);
  const nextValue = value.slice(0, start) + text + value.slice(end);
  return {value: nextValue, cursor: start + text.length};
}
