import type {LanguagePreference} from '@/api/types';
import {useAuthStore} from '@/stores/auth';

function resolveLang(lang?: LanguagePreference): LanguagePreference {
  return lang ?? useAuthStore.getState().language ?? 'ar';
}

export function formatBytes(bytes: number, lang?: LanguagePreference): string {
  const activeLang = resolveLang(lang);
  const units =
    activeLang === 'ar'
      ? ['ب', 'ك.ب', 'م.ب', 'ج.ب', 'ت.ب']
      : ['B', 'KB', 'MB', 'GB', 'TB'];
  if (!Number.isFinite(bytes) || bytes <= 0) return `0 ${units[0]}`;
  const power = Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1);
  const value = bytes / 1000 ** power;
  return `${value % 1 === 0 ? value : value.toFixed(1)} ${units[power]}`;
}

/**
 * Parse a chat timestamp from the gateway/store. Remote gateways can
 * hand back whitespace-padded RFC3339Nano values
 * (`' 2026-12-13T08:00:00.000000001Z '`), which `new Date()` rejects
 * outright — the row then showed no date beside the name (Instinct
 * PR #101 display note). Trim, and truncate fractional seconds past
 * milliseconds (JS Date resolution) instead of relying on the
 * engine accepting 9-digit fractions. Null for empty/zero/garbage.
 */
export function parseChatTimestamp(
  iso: string | number | null | undefined,
): Date | null {
  if (!iso) return null;
  // Defensive: a numeric epoch still parses (raw `new Date(n)` did).
  if (typeof iso === 'number') {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) || iso <= 0 ? null : date;
  }
  const cleaned = iso
    .trim()
    .replace(/(\.\d{3})\d+(?=(?:[zZ]|[+-]\d{2}:?\d{2})?$)/, '$1');
  if (!cleaned) return null;
  const date = new Date(cleaned);
  const millis = date.getTime();
  return Number.isNaN(millis) || millis <= 0 ? null : date;
}

export function isZeroTime(iso: string | null | undefined): boolean {
  return parseChatTimestamp(iso) === null;
}

const LATIN_AR_LOCALE = 'ar-EG-u-nu-latn';

const formatters = {
  ar: {
    dateTime: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {dateStyle: 'long', timeStyle: 'short'}),
    day: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {dateStyle: 'long'}),
    timeOnly: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {timeStyle: 'short'}),
    weekday: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {weekday: 'long'}),
    dayMonth: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {day: 'numeric', month: 'long'}),
    yesterday: new Intl.RelativeTimeFormat(LATIN_AR_LOCALE, {numeric: 'auto'}),
  },
  en: {
    dateTime: new Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeStyle: 'short'}),
    day: new Intl.DateTimeFormat('en-US', {dateStyle: 'medium'}),
    timeOnly: new Intl.DateTimeFormat('en-US', {timeStyle: 'short'}),
    weekday: new Intl.DateTimeFormat('en-US', {weekday: 'long'}),
    dayMonth: new Intl.DateTimeFormat('en-US', {month: 'short', day: 'numeric'}),
    yesterday: new Intl.RelativeTimeFormat('en-US', {numeric: 'auto'}),
  },
};

// Calendar-part formatters for the date picker: the month/weekday names of
// the grid, and the long date used as the day buttons' accessible name.
const calendarFormatters = {
  ar: {
    month: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {month: 'long'}),
    weekday: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {weekday: 'short'}),
    full: new Intl.DateTimeFormat(LATIN_AR_LOCALE, {dateStyle: 'full'}),
  },
  en: {
    month: new Intl.DateTimeFormat('en-US', {month: 'long'}),
    weekday: new Intl.DateTimeFormat('en-US', {weekday: 'short'}),
    full: new Intl.DateTimeFormat('en-US', {dateStyle: 'full'}),
  },
};

// Decision 1: Latin digits everywhere. The single home for number formatting;
// every display site must go through this instead of building its own
// Intl.NumberFormat or calling toLocaleString() without a locale.
const numberFormatterCache = new Map<string, Intl.NumberFormat>();

export function formatNumber(
  n: number,
  lang?: LanguagePreference,
  options?: Intl.NumberFormatOptions,
): string {
  const activeLang = resolveLang(lang);
  const locale = activeLang === 'ar' ? LATIN_AR_LOCALE : 'en-US';
  const key = `${locale}|${JSON.stringify(options ?? {})}`;
  let formatter = numberFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    numberFormatterCache.set(key, formatter);
  }
  return formatter.format(n);
}

export function formatDate(iso: string, lang?: LanguagePreference): string {
  const date = parseChatTimestamp(iso);
  if (!date) return '—';
  return formatters[resolveLang(lang)].dateTime.format(date);
}

export function formatDay(iso: string, lang?: LanguagePreference): string {
  const date = parseChatTimestamp(iso);
  if (!date) return '—';
  return formatters[resolveLang(lang)].day.format(date);
}

/**
 * WhatsApp-style relative label for chat-list rows (chats-list audit
 * P1-5): today = time only, yesterday = أمس/Yesterday, within the
 * past week = weekday name, earlier this year = day + month with no
 * year, older = full date. Calendar-day distance in local time, so
 * "yesterday" is the previous calendar day however many hours ago.
 * `now` is injectable for tests.
 */
export function formatShortTime(iso: string, lang?: LanguagePreference, now: Date = new Date()): string {
  const date = parseChatTimestamp(iso);
  if (!date) return '';
  const activeLang = resolveLang(lang);
  const f = formatters[activeLang];
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Rounded: local midnights are 23/25h apart across a DST switch.
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (daysAgo === 0) return f.timeOnly.format(date);
  if (daysAgo === 1) {
    const label = f.yesterday.format(-1, 'day');
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  if (daysAgo >= 2 && daysAgo <= 6) return f.weekday.format(date);
  if (date.getFullYear() === now.getFullYear()) return f.dayMonth.format(date);
  return f.day.format(date);
}

/** A local date without its time — the date picker's trigger label. */
export function formatLocalDay(date: Date, lang?: LanguagePreference): string {
  const activeLang = resolveLang(lang);
  return formatters[activeLang].day.format(date);
}

/** The month name of a local date, e.g. "ديسمبر" / "December". */
export function formatMonthName(date: Date, lang?: LanguagePreference): string {
  const activeLang = resolveLang(lang);
  return calendarFormatters[activeLang].month.format(date);
}

/** The short weekday name of a local date, e.g. "السبت" / "Sat". */
export function formatWeekdayName(date: Date, lang?: LanguagePreference): string {
  const activeLang = resolveLang(lang);
  return calendarFormatters[activeLang].weekday.format(date);
}

/** The full date of a local date — the day buttons' accessible name. */
export function formatFullDate(date: Date, lang?: LanguagePreference): string {
  const activeLang = resolveLang(lang);
  return calendarFormatters[activeLang].full.format(date);
}
