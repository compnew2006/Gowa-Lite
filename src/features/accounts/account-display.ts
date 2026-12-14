import type {DeviceState} from '@/api/types';
import {toApiError} from '@/lib/http';
import type {AppTranslations} from '@/lib/i18n';

export const accountStateToneClass: Record<DeviceState, string> = {
  logged_in: 'text-emerald-700 dark:text-emerald-400',
  connected: 'text-amber-700 dark:text-amber-400',
  connecting: 'text-amber-700 dark:text-amber-400',
  disconnected: 'text-destructive',
};

const ACCOUNT_DOT_TONES = [
  'bg-emerald-500',
  'bg-sky-500',
  'bg-amber-500',
  'bg-violet-500',
  'bg-teal-500',
];

export function accountDotTone(deviceId: string): string {
  let hash = 0;
  for (let i = 0; i < deviceId.length; i += 1) {
    hash = (hash * 31 + deviceId.charCodeAt(i)) | 0;
  }
  return ACCOUNT_DOT_TONES[Math.abs(hash) % ACCOUNT_DOT_TONES.length];
}

export function shortAccountWidgetLabel(displayName: string): string {
  const cleaned = displayName.replace(/@(s\.whatsapp\.net|c\.us|lid)$/i, '').trim();
  return cleaned || displayName;
}

// Account user/* routes (contacts, push name, avatar, lookups): the
// server answers Arabic messages, so rendering them raw leaks Arabic
// into the English UI (and raw gateway text into both). Map the codes
// the UI can explain to localized copy — the privacy card's pattern —
// and fall back to the caller's localized action error. A validation
// message is shown only when the caller supplies localized copy for it
// (avatar format/size); otherwise the fallback covers it.
export function accountErrorMessage(
  error: unknown,
  t: AppTranslations,
  fallback: string,
  validation?: string,
): string {
  const code = toApiError(error).code;
  if (code === 'DEVICE_NOT_READY') return t.account.deviceNotReady;
  if (code === 'DEVICE_FORBIDDEN') return t.account.deviceForbidden;
  if (code === 'VALIDATION_ERROR' && validation) return validation;
  return fallback;
}
