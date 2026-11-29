/**
 * Track E1: business hours + auto-reply — pure rules shared by server and
 * frontend (AGENTS.md: pure rules used by both live in `shared/`).
 *
 * Days use JavaScript `getDay()` numbering: 0 = Sunday .. 6 = Saturday,
 * matching the CRM's `business_hours.go` (0 = الأحد .. 6 = السبت).
 *
 * Fail-silent rule (from the CRM): a broken window is treated as inside
 * business hours, so a bad config can never spam every customer. An empty
 * windows list is treated the same way.
 */

export interface BusinessHourWindow {
  days: number[];
  start_time: string;
  end_time: string;
}

export const BUSINESS_HOURS_COOLDOWN_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_AWAY_MESSAGE =
  'أهلاً بيك في مكتبة الأركان المثالية، إحنا حاليًا خارج مواعيد العمل، وهنفتح {open_time} وهنرد عليك أول ما نفتح.';
export const DEFAULT_UTC_OFFSET_MIN = 180; // Riyadh
export const DEFAULT_MIN_DELAY_MIN = 2;
export const DEFAULT_MAX_DELAY_MIN = 5;

// The library's real hours: Sat-Thu 08:00-15:00 and 16:00-24:00,
// Friday 16:00-24:00 — the 15:00-16:00 break stays closed.
export const DEFAULT_BUSINESS_WINDOWS: BusinessHourWindow[] = [
  {days: [6, 0, 1, 2, 3, 4], start_time: '08:00', end_time: '15:00'},
  {days: [6, 0, 1, 2, 3, 4], start_time: '16:00', end_time: '24:00'},
  {days: [5], start_time: '16:00', end_time: '24:00'},
];

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Minutes since midnight for an "HH:MM" string. "24:00" parses to 1440
 * (valid only as a window end — midnight). Anything else returns null.
 */
export function parseHHMM(value: string): number | null {
  if (value === '24:00') return 1440;
  const match = HHMM_RE.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(value.slice(3, 5));
}

export function isValidBusinessWindow(window: BusinessHourWindow): boolean {
  if (!window || !Array.isArray(window.days) || window.days.length === 0) return false;
  const seen = new Set<number>();
  for (const day of window.days) {
    if (!Number.isInteger(day) || day < 0 || day > 6 || seen.has(day)) return false;
    seen.add(day);
  }
  const start = parseHHMM(window.start_time);
  const end = parseHHMM(window.end_time);
  if (start === null || end === null) return false;
  if (start < 0 || start > 1439) return false; // a window cannot start at 24:00
  if (end < 1 || end > 1440) return false;
  if (start === end) return false;
  return true;
}

function toLocalParts(nowMs: number, utcOffsetMin: number): {day: number; minutes: number} {
  const offset = Number.isFinite(utcOffsetMin) ? utcOffsetMin : 0;
  const local = new Date(nowMs + offset * 60_000);
  return {
    day: local.getUTCDay(),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

export function isWithinBusinessHours(
  windows: BusinessHourWindow[],
  nowInput: number | Date,
  utcOffsetMin: number,
): boolean {
  if (!Array.isArray(windows) || windows.length === 0) return true;
  const nowMs = nowInput instanceof Date ? nowInput.getTime() : nowInput;
  if (!Number.isFinite(nowMs)) return true;
  const {day, minutes} = toLocalParts(nowMs, utcOffsetMin);
  const prevDay = (day + 6) % 7;
  for (const window of windows) {
    if (!isValidBusinessWindow(window)) return true;
    const start = parseHHMM(window.start_time) as number;
    const end = parseHHMM(window.end_time) as number;
    if (start < end) {
      if (window.days.includes(day) && minutes >= start && minutes < end) return true;
    } else {
      // Overnight window: [start, 24:00) on its days, [00:00, end) on the next day.
      if (window.days.includes(day) && minutes >= start) return true;
      if (window.days.includes(prevDay) && minutes < end) return true;
    }
  }
  return false;
}

export function formatOpenTimeLabel(atMs: number, utcOffsetMin: number, nowMs: number): string {
  const offset = Number.isFinite(utcOffsetMin) ? utcOffsetMin : 0;
  const openLocal = new Date(atMs + offset * 60_000);
  const nowLocal = new Date(nowMs + offset * 60_000);
  const timeFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'UTC',
  });
  const time = timeFmt.format(openLocal);
  const sameDay =
    openLocal.getUTCFullYear() === nowLocal.getUTCFullYear() &&
    openLocal.getUTCMonth() === nowLocal.getUTCMonth() &&
    openLocal.getUTCDate() === nowLocal.getUTCDate();
  if (sameDay) return time;
  const weekdayFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    weekday: 'long',
    timeZone: 'UTC',
  });
  return `${weekdayFmt.format(openLocal)} ${time}`;
}

export function nextOpeningTime(
  windows: BusinessHourWindow[],
  nowInput: number | Date,
  utcOffsetMin: number,
): {atMs: number; label: string} | null {
  if (!Array.isArray(windows) || windows.length === 0) return null;
  const nowMs = nowInput instanceof Date ? nowInput.getTime() : nowInput;
  if (!Number.isFinite(nowMs)) return null;
  for (const window of windows) {
    if (!isValidBusinessWindow(window)) return null;
  }
  const offset = Number.isFinite(utcOffsetMin) ? utcOffsetMin : 0;
  const localMs = nowMs + offset * 60_000;
  const local = new Date(localMs);
  const midnightUtcMs = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  let best: number | null = null;
  for (let dayOffset = 0; dayOffset < 8; dayOffset++) {
    const dayMidnight = midnightUtcMs + dayOffset * 86_400_000;
    const dayOfWeek = new Date(dayMidnight).getUTCDay();
    for (const window of windows) {
      if (!window.days.includes(dayOfWeek)) continue;
      const start = parseHHMM(window.start_time) as number;
      const candidateMs = dayMidnight + start * 60_000 - offset * 60_000;
      if (candidateMs > nowMs && (best === null || candidateMs < best)) {
        best = candidateMs;
      }
    }
  }
  if (best === null) return null;
  return {atMs: best, label: formatOpenTimeLabel(best, offset, nowMs)};
}

interface DayInterval {
  start: number;
  end: number;
}

function dayIntervals(window: BusinessHourWindow): Map<number, DayInterval[]> {
  const map = new Map<number, DayInterval[]>();
  const add = (day: number, interval: DayInterval) => {
    const list = map.get(day) ?? [];
    list.push(interval);
    map.set(day, list);
  };
  const start = parseHHMM(window.start_time) as number;
  const end = parseHHMM(window.end_time) as number;
  for (const day of window.days) {
    if (start < end) {
      add(day, {start, end});
    } else {
      add(day, {start, end: 1440});
      add((day + 1) % 7, {start: 0, end});
    }
  }
  return map;
}

/** True when two (individually valid) windows cover a common minute. */
export function windowsOverlap(a: BusinessHourWindow, b: BusinessHourWindow): boolean {
  if (!isValidBusinessWindow(a) || !isValidBusinessWindow(b)) return false;
  const aDays = dayIntervals(a);
  const bDays = dayIntervals(b);
  for (const [day, aList] of aDays) {
    const bList = bDays.get(day);
    if (!bList) continue;
    for (const x of aList) {
      for (const y of bList) {
        if (x.start < y.end && y.start < x.end) return true;
      }
    }
  }
  return false;
}

/**
 * Uniform variant pick that never repeats the last variant sent to the
 * same customer (when more than one variant exists). `lastVariantIdx` -1
 * means no variant was sent yet.
 */
export function pickVariantIndex(
  variantCount: number,
  lastVariantIdx: number,
  random: () => number = Math.random,
): number {
  if (variantCount <= 1) return 0;
  if (!Number.isInteger(lastVariantIdx) || lastVariantIdx < 0 || lastVariantIdx >= variantCount) {
    return Math.floor(random() * variantCount);
  }
  const picked = Math.floor(random() * (variantCount - 1));
  return picked >= lastVariantIdx ? picked + 1 : picked;
}

/** Uniform random delay in [minDelayMin, maxDelayMin] minutes, in ms. */
export function sampleDelayMs(
  minDelayMin: number,
  maxDelayMin: number,
  random: () => number = Math.random,
): number {
  const min = Math.max(0, minDelayMin);
  const max = Math.max(min, maxDelayMin);
  return Math.round((min + random() * (max - min)) * 60_000);
}

export function renderAwayMessage(template: string, openTimeLabel: string): string {
  return template.split('{open_time}').join(openTimeLabel);
}
