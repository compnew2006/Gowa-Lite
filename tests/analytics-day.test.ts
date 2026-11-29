import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {RIYADH_TIME_ZONE, getRiyadhDayBounds} from '../shared/analytics.ts';

/**
 * Track D1: Riyadh day boundary (pure, in-process).
 *
 * The dashboard's "today" is the library's operating day: midnight to
 * midnight in Asia/Riyadh (fixed UTC+3, no daylight saving). All dashboard
 * timestamps are epoch milliseconds, so the boundary is a [startMs, endMs)
 * window plus the Riyadh calendar date for display.
 */

// Saturday 2026-11-28 15:00 Riyadh == 12:00 UTC.
const SAT_1500_MS = Date.UTC(2026, 10, 28, 12, 0, 0);
// Saturday 2026-11-28 02:00 Riyadh == Friday 23:00 UTC (early morning).
const SAT_0200_MS = Date.UTC(2026, 10, 27, 23, 0, 0);
// Friday 2026-11-27 23:30 Riyadh == 20:30 UTC.
const FRI_2330_MS = Date.UTC(2026, 10, 27, 20, 30, 0);
// Saturday 2026-11-28 00:00 Riyadh == Friday 21:00 UTC (exact midnight).
const SAT_MIDNIGHT_MS = Date.UTC(2026, 10, 27, 21, 0, 0);
// Friday 2026-11-27 23:59:59 Riyadh — the last second of Friday.
const FRI_2359_MS = Date.UTC(2026, 10, 27, 20, 59, 59);

describe('getRiyadhDayBounds', () => {
  it('uses Asia/Riyadh as the dashboard timezone', () => {
    assert.equal(RIYADH_TIME_ZONE, 'Asia/Riyadh');
  });

  it('returns the Saturday Riyadh day for a Saturday afternoon instant', () => {
    const bounds = getRiyadhDayBounds(SAT_1500_MS);
    assert.equal(bounds.day, '2026-11-28');
    assert.equal(bounds.startMs, SAT_MIDNIGHT_MS);
    assert.equal(bounds.endMs, SAT_MIDNIGHT_MS + 24 * 60 * 60 * 1000);
    assert.ok(bounds.startMs <= SAT_1500_MS && SAT_1500_MS < bounds.endMs);
  });

  it('keeps an early-morning instant in the same Riyadh day', () => {
    // 02:00 Saturday Riyadh is still Friday in UTC — but it is Saturday
    // on the dashboard.
    const bounds = getRiyadhDayBounds(SAT_0200_MS);
    assert.equal(bounds.day, '2026-11-28');
    assert.equal(bounds.startMs, SAT_MIDNIGHT_MS);
    assert.equal(bounds.endMs, SAT_MIDNIGHT_MS + 24 * 60 * 60 * 1000);
  });

  it('returns Friday for a late Friday-night instant', () => {
    const bounds = getRiyadhDayBounds(FRI_2330_MS);
    assert.equal(bounds.day, '2026-11-27');
    assert.equal(bounds.startMs, Date.UTC(2026, 10, 26, 21, 0, 0));
    assert.equal(bounds.endMs, SAT_MIDNIGHT_MS);
  });

  it('treats midnight as the start of the new day (inclusive) and the end of the old one (exclusive)', () => {
    const atMidnight = getRiyadhDayBounds(SAT_MIDNIGHT_MS);
    assert.equal(atMidnight.day, '2026-11-28');
    assert.equal(atMidnight.startMs, SAT_MIDNIGHT_MS);

    const justBefore = getRiyadhDayBounds(FRI_2359_MS);
    assert.equal(justBefore.day, '2026-11-27');
    assert.equal(justBefore.endMs, SAT_MIDNIGHT_MS);
  });
});
