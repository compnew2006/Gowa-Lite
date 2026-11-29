/**
 * Track D1: dashboard day boundary (pure rules, shared by server and UI).
 *
 * The dashboard's "today" is the library's operating day: midnight to
 * midnight in Asia/Riyadh (fixed UTC+3, no daylight saving). All dashboard
 * timestamps are epoch milliseconds, so the boundary is a [startMs, endMs)
 * window plus the Riyadh calendar date (YYYY-MM-DD) for display.
 */

export const RIYADH_TIME_ZONE = 'Asia/Riyadh';

export interface RiyadhDayBounds {
  /** Riyadh calendar date, YYYY-MM-DD. */
  day: string;
  /** Inclusive start of the Riyadh day, epoch ms. */
  startMs: number;
  /** Exclusive end of the Riyadh day, epoch ms (startMs + 24h). */
  endMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Offset of a timezone at an instant, in milliseconds (east positive).
 * Computed through Intl so the rule stays correct if the zone ever gains
 * daylight saving; rounded to the minute because real zones are
 * minute-aligned and the formatter truncates seconds.
 */
function timeZoneOffsetMs(timeZone: string, atMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(atMs));
  const get = (type: string): number => {
    const part = parts.find((p) => p.type === type);
    return part ? Number(part.value) : 0;
  };
  const asUtcMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  return Math.round((asUtcMs - atMs) / 60000) * 60000;
}

export function getRiyadhDayBounds(nowMs: number): RiyadhDayBounds {
  const offsetMs = timeZoneOffsetMs(RIYADH_TIME_ZONE, nowMs);
  const local = new Date(nowMs + offsetMs);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const dayOfMonth = local.getUTCDate();
  const startMs = Date.UTC(year, month, dayOfMonth) - offsetMs;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    day: `${year}-${pad(month + 1)}-${pad(dayOfMonth)}`,
    startMs,
    endMs: startMs + DAY_MS,
  };
}
