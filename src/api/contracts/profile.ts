// Account Profile & Lookups

/**
 * Privacy settings returned by
 * `GET /api/devices/:deviceId/user/privacy` and accepted one at a
 * time by `POST` on the same path (`{setting, value}`). The value
 * lists are the backend contract — the UI only offers these, and
 * any other value the server returns is shown read-only.
 */
export const PRIVACY_SETTING_VALUES = {
  group_add: ['all', 'contacts', 'contact_blacklist', 'none'],
  last_seen: ['all', 'contacts', 'contact_blacklist', 'none'],
  status: ['all', 'contacts', 'contact_blacklist', 'none'],
  profile: ['all', 'contacts', 'contact_blacklist', 'none'],
  read_receipts: ['all', 'none'],
  online: ['all', 'match_last_seen'],
  call_add: ['all', 'known'],
  messages: ['all', 'contacts'],
  defense: ['on_standard', 'off'],
  stickers: ['contacts', 'contact_allowlist', 'none'],
} as const;

export type PrivacySetting = keyof typeof PRIVACY_SETTING_VALUES;

export const PRIVACY_SETTINGS = Object.keys(PRIVACY_SETTING_VALUES) as PrivacySetting[];

export type PrivacySettingValue<S extends PrivacySetting = PrivacySetting> =
  (typeof PRIVACY_SETTING_VALUES)[S][number];

export function isPrivacySettingValue(
  setting: PrivacySetting,
  value: string | undefined,
): value is PrivacySettingValue {
  return (
    value !== undefined &&
    (PRIVACY_SETTING_VALUES[setting] as readonly string[]).includes(value)
  );
}

export type PrivacyResponse = Partial<Record<PrivacySetting, string>> &
  Record<string, string | undefined>;

export interface AccountContact {
  jid: string;
  name: string;
}

export interface UserInfoResponse {
  verified_name?: string;
  status?: string;
  picture_id?: string;
  devices?: Array<{
    Device: string;
    DeviceID: number;
    DomainType?: number;
    Index?: number;
  }>;
}

export interface AvatarResponse {
  url: string;
  id: string;
  type: string;
}

export interface CheckResponse {
  is_on_whatsapp: boolean;
}

/** `GET /api/devices/:deviceId/user/lid?phone=...` — LID/PN pair. */
export interface LidLookupResponse {
  lid: string;
  pn: string;
}

export interface BusinessProfileResponse {
  jid: string;
  email?: string;
  address?: string;
  categories?: Array<{id: string; name: string}>;
  profile_options?: Record<string, string>;
  business_hours_timezone?: string;
  business_hours?: Array<{
    day_of_week: string;
    mode: string;
    open_time: string;
    close_time: string;
  }>;
}
