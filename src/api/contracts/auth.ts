export type UserRole = 'admin' | 'agent';
export type ThemePreference = 'light' | 'dark' | 'system';
export type LanguagePreference = 'ar' | 'en';

export type PermissionResource =
  | 'chats'
  | 'notes'
  | 'schedules'
  | 'groups'
  | 'accounts'
  | 'misc'
  | 'users'
  | 'roles'
  | 'settings'
  | 'blast';

export interface PermissionItem {
  key: string;
  resource: PermissionResource;
  action: string;
}

export interface PermissionGroup {
  resource: PermissionResource;
  permissions: PermissionItem[];
}

export interface RoleRecord {
  id: number;
  name: string;
  slug: string;
  description: string;
  is_system: boolean;
  is_default: boolean;
  permissions: string[];
  user_count: number;
  created_at: string;
  updated_at: string;
}

export interface User {
  id: number;
  // gowa-unified tenancy scope: null = platform super-admin
  // (مسؤول المنصة), a tenant id = tenant user. Standalone Lite
  // users carry no tenant_id (undefined) and are NOT platform
  // admins — branch on `tenant_id === null`, never on absence.
  tenant_id?: string | null;
  // Tenant subscription expiry (F-9): drives the 7-day countdown
  // banner. Null/absent = never expires (or super-admin).
  tenant_expires_at?: string | null;
  username: string;
  display_name: string;
  role: UserRole;
  role_id: number;
  role_slug: string;
  role_name: string;
  permissions: string[];
  allowed_device_ids: string[];
  // Stage 6 (multi-gateway): the enforcement shape — scoped
  // `connection::device` keys. The dialogs prefer these over the bare
  // wire ids when present.
  allowed_device_pairs?: string[];
  is_active: boolean;
  created_at: string;
  theme: ThemePreference;
  language: LanguagePreference;
}

export interface UserCreatePayload {
  display_name: string;
  username: string;
  password: string;
  role_id?: number;
  role?: UserRole;
  allowed_device_ids?: string[];
}

export interface UserUpdatePayload {
  display_name?: string;
  role_id?: number;
  role?: UserRole;
  allowed_device_ids?: string[];
  is_active?: boolean;
  password?: string;
}

export interface AuthStatus {
  initialized: boolean;
  // Whether first-admin setup would be accepted right now: no
  // super-admin exists AND ADMIN_PASSCODE is set (tenant/trial
  // users never count). The boot gate in App.tsx reads this, not
  // initialized: a virgin DB with ADMIN_PASSCODE set offers setup
  // instead of login (gowa-unified D25, owner defect D2).
  setup_available: boolean;
  // No super-admin exists but no ADMIN_PASSCODE is configured, so
  // setup is disabled (never granted to the first visitor). The
  // boot gate shows an explanatory screen. Optional: the
  // standalone Lite server does not send it.
  setup_disabled?: boolean;
  // Whether Setup would demand the bootstrap passcode: no active
  // super-admin AND ADMIN_PASSCODE is set (gowa-unified D34). The
  // Setup page shows the «رمز الإعداد» field iff this is true.
  passcode_required: boolean;
  authenticated: boolean;
  // F-9: the supplied session belongs to an expired tenant. The
  // boot gate shows the expiry screen (with logout) instead of
  // treating it as a vanished session.
  tenant_expired?: boolean;
  // F-13: a session token was supplied but is no longer valid
  // (expired/revoked/inactive). Boot routes to login with the
  // reason instead of the marketing landing. Optional: the
  // standalone Lite server does not send it.
  session_expired?: boolean;
  tenant_expires_at?: string | null;
  user: User | null;
  gowaConfigured: boolean;
}
