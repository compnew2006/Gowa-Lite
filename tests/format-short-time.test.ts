import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {formatShortTime} from '../src/lib/format.ts';

// Chats-list audit P1-5: formatShortTime used to render every
// non-today chat as a full long date ("12 يونيو 2026") — no أمس,
// no weekday, year always shown. WhatsApp-style relative labels:
// today = time, yesterday = أمس/Yesterday, 2–6 calendar days ago =
// weekday, earlier this year = day + month, older = full date.
// `now` is injected so the cases never rot with the calendar.
describe('P1-5 relative chat-list dates (formatShortTime)', () => {
  const now = new Date(2026, 11, 13, 17, 0, 0); // Sunday 13 Dec 2026, local
  const iso = (d: Date) => d.toISOString();
  const at = (y: number, m: number, day: number, h = 9, min = 5) =>
    iso(new Date(y, m, day, h, min, 0));

  it('today shows the time only, Arabic and English', () => {
    assert.equal(formatShortTime(at(2026, 11, 13), 'ar', now), '9:05 ص');
    assert.equal(formatShortTime(at(2026, 11, 13), 'en', now), '9:05 AM');
    // Earlier today but many hours ago is still today, not أمس.
    assert.equal(formatShortTime(at(2026, 11, 13, 0, 1), 'ar', now), '12:01 ص');
  });

  it('yesterday is أمس / Yesterday by calendar day, not by 24h', () => {
    assert.equal(formatShortTime(at(2026, 11, 12, 23, 59), 'ar', now), 'أمس');
    assert.equal(formatShortTime(at(2026, 11, 12, 0, 1), 'ar', now), 'أمس');
    assert.equal(formatShortTime(at(2026, 11, 12), 'en', now), 'Yesterday');
  });

  it('2–6 days ago shows the weekday name', () => {
    assert.equal(formatShortTime(at(2026, 11, 11), 'ar', now), 'الجمعة');
    assert.equal(formatShortTime(at(2026, 11, 11), 'en', now), 'Friday');
    assert.equal(formatShortTime(at(2026, 11, 7), 'ar', now), 'الاثنين');
    assert.equal(formatShortTime(at(2026, 11, 7), 'en', now), 'Monday');
  });

  it('a week or more ago in the same year drops the year', () => {
    assert.equal(formatShortTime(at(2026, 11, 6), 'ar', now), '6 ديسمبر');
    assert.equal(formatShortTime(at(2026, 11, 6), 'en', now), 'Dec 6');
    assert.equal(formatShortTime(at(2026, 5, 12), 'ar', now), '12 يونيو');
    assert.equal(formatShortTime(at(2026, 5, 12), 'en', now), 'Jun 12');
  });

  it('a previous year keeps the full date', () => {
    assert.equal(formatShortTime(at(2025, 5, 12), 'ar', now), '12 يونيو 2025');
    assert.equal(formatShortTime(at(2025, 5, 12), 'en', now), 'Jun 12, 2025');
  });

  it('relative labels win across the year boundary', () => {
    const newYear = new Date(2027, 0, 1, 10, 0, 0);
    assert.equal(formatShortTime(at(2026, 11, 31), 'ar', newYear), 'أمس');
    const jan3 = new Date(2027, 0, 3, 10, 0, 0);
    assert.equal(formatShortTime(at(2026, 11, 30), 'en', jan3), 'Wednesday');
    // …but a week-old previous-year date is a full date again.
    assert.equal(formatShortTime(at(2026, 11, 20), 'ar', jan3), '20 ديسمبر 2026');
  });

  it('future dates never read as yesterday/weekday', () => {
    assert.equal(formatShortTime(at(2026, 11, 14), 'ar', now), '14 ديسمبر');
    assert.equal(formatShortTime(at(2027, 0, 5), 'en', now), 'Jan 5, 2027');
  });

  it('zero and invalid times stay empty', () => {
    assert.equal(formatShortTime('', 'ar', now), '');
    assert.equal(formatShortTime('0001-01-01T00:00:00Z', 'ar', now), '');
    assert.equal(formatShortTime('not-a-time', 'en', now), '');
  });
});
