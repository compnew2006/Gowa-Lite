import {create} from 'zustand';
import type {LanguagePreference, ThemePreference, User} from '@/api/types';
import {queryClient} from '@/lib/query-client';
import {clearComposerDrafts, setComposerDraftScope} from '@/features/chat/composer-drafts';

// Draft persistence scope: tenant+user, so persisted composer
// drafts never cross users/tenants on one browser.
function draftScope(user: User | null | undefined): string | null {
  return user ? `${user.tenant_id ?? 'platform'}:${user.id}` : null;
}

export type AuthBootStatus = 'booting' | 'boot_error' | 'needs_setup' | 'setup_disabled' | 'unauthenticated' | 'authenticated' | 'tenant_expired';

interface AuthState {
  status: AuthBootStatus;
  token: string | null;
  user: User | null;
  gowaConfigured: boolean;
  // Whether first-admin setup requires the bootstrap passcode
  // (gowa-unified D34): carried from /auth/status through the
  // needs_setup boot state into the Setup page's «رمز الإعداد» field.
  passcodeRequired: boolean;
  // F-9: expiry instant for the expiry screen (boot/mid-session).
  tenantExpiresAt: string | null;
  // F-13: the previous session expired/was revoked. Unauthenticated
  // routing sends the user to login with this reason shown, never
  // to the marketing landing, until they sign in or explicitly
  // choose the landing/signup from the login screen.
  sessionExpiredNotice: boolean;
  theme: ThemePreference;
  language: LanguagePreference;
  setSession: (token: string, user: User, gowaConfigured?: boolean) => void;
  setUser: (user: User) => void;
  setGowaConfigured: (configured: boolean) => void;
  setThemeLocal: (theme: ThemePreference) => void;
  setLanguageLocal: (language: LanguagePreference) => void;
  clearSession: (needsSetup?: boolean, sessionExpired?: boolean) => void;
  clearSessionExpiredNotice: () => void;
  setTenantExpired: (expiresAt: string | null) => void;
  setBootState: (payload: {
    status: AuthBootStatus;
    user?: User | null;
    gowaConfigured?: boolean;
    passcodeRequired?: boolean;
    tenantExpiresAt?: string | null;
    sessionExpiredNotice?: boolean;
  }) => void;
}

export function hasSameAccessScope(previous: User | null, current: User | null): boolean {
  if (!previous || !current) return previous === current;
  const sameMembers = (left: string[], right: string[]) =>
    left.length === right.length && left.every((item) => right.includes(item));
  return previous.id === current.id && previous.role_id === current.role_id &&
    sameMembers(previous.permissions, current.permissions) &&
    sameMembers(previous.allowed_device_ids, current.allowed_device_ids);
}

export function applyThemeToDom(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isDark = theme !== 'light';
  root.classList.toggle('dark', isDark);
}

export function applyLanguageToDom(language: LanguagePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = language;
  root.dir = language === 'ar' ? 'rtl' : 'ltr';
}

// Platform scope (gowa-unified D23): the super-admin's user carries
// tenant_id: null. A tenant user carries its tenant id; standalone
// Lite users carry no tenant_id at all and are not platform admins.
export function isPlatformAdmin(user: User | null | undefined): boolean {
  return user?.tenant_id === null;
}

// Where Setup/Login send the user (D23 R-L2): the platform admin
// opens the platform admin area (tenants/plans); a tenant user
// keeps today's /chats landing.
export function landingRoute(user: User | null | undefined): string {
  return isPlatformAdmin(user) ? '/admin' : '/chats';
}

export function isAdminUser(user: User | null | undefined): boolean {
  if (!user) return false;
  return user.role_slug === 'admin' || user.role === 'admin';
}

export function hasUserPermission(user: User | null | undefined, key: string): boolean {
  if (!user) return false;
  // R20/D23: the platform super-admin's session carries every tenant
  // key, but the server denies it at the tenant gates — its
  // authority is /api/admin only. Offer it no tenant permission, so
  // nav, route guards and shell queries never point it at tenant
  // screens/data that 403.
  if (isPlatformAdmin(user)) return false;
  if (isAdminUser(user)) return true;
  if (Array.isArray(user.permissions) && user.permissions.length > 0) {
    return user.permissions.includes(key);
  }
  return false;
}

export function hasUserAnyPermission(user: User | null | undefined, keys: string[]): boolean {
  if (!user) return false;
  if (isPlatformAdmin(user)) return false;
  if (isAdminUser(user)) return true;
  return keys.some((key) => hasUserPermission(user, key));
}

export function firstAllowedRoute(user: User | null | undefined): string {
  if (!user) return '/login';
  // Refresh / direct link / root for the platform admin (D23).
  if (isPlatformAdmin(user)) return '/admin';
  if (hasUserPermission(user, 'analytics:read')) return '/dashboard';
  if (hasUserPermission(user, 'chats:read')) return '/chats';
  if (hasUserAnyPermission(user, ['schedules:read', 'schedules:write', 'schedules:manage'])) {
    return '/scheduled';
  }
  if (hasUserAnyPermission(user, ['groups:read', 'groups:write', 'groups:manage'])) {
    return '/groups';
  }
  if (hasUserPermission(user, 'blast:read')) return '/blast';
  if (hasUserAnyPermission(user, ['accounts:read', 'accounts:write'])) return '/account';
  if (hasUserAnyPermission(user, ['misc:status.read', 'misc:channels.manage', 'misc:calls.reject'])) {
    return '/misc';
  }
  if (hasUserAnyPermission(user, ['accounts:read', 'accounts:write'])) return '/accounts';
  if (hasUserAnyPermission(user, ['settings:read', 'settings:write'])) return '/settings';
  if (hasUserAnyPermission(user, ['users:read', 'users:write', 'users:delete'])) {
    return '/settings/users';
  }
  if (hasUserAnyPermission(user, ['roles:read', 'roles:write', 'roles:delete'])) {
    return '/settings/roles';
  }
  return '/chats';
}

export const useAuthStore = create<AuthState>()((set) => ({
  status: 'booting',
  token: null,
  user: null,
  gowaConfigured: false,
  passcodeRequired: false,
  tenantExpiresAt: null,
  sessionExpiredNotice: false,
  theme: 'dark',
  language: 'ar',

  setSession: (token, user, gowaConfigured) => {
    setComposerDraftScope(draftScope(user));
    applyThemeToDom(user.theme);
    applyLanguageToDom(user.language ?? 'ar');
    set((state) => ({
      status: 'authenticated',
      sessionExpiredNotice: false,
      token,
      user,
      theme: user.theme,
      language: user.language ?? 'ar',
      gowaConfigured: gowaConfigured ?? state.gowaConfigured,
    }));
  },

  setUser: (user) => {
    applyThemeToDom(user.theme);
    applyLanguageToDom(user.language ?? 'ar');
    set({user, theme: user.theme, language: user.language ?? 'ar'});
  },

  setGowaConfigured: (gowaConfigured) => set({gowaConfigured}),

  setThemeLocal: (theme) => {
    applyThemeToDom(theme);
    set((state) => ({
      theme,
      user: state.user ? {...state.user, theme} : null,
    }));
  },

  setLanguageLocal: (language) => {
    applyLanguageToDom(language);
    set((state) => ({
      language,
      user: state.user ? {...state.user, language} : null,
    }));
  },

  clearSession: (needsSetup = false, sessionExpired = false) => {
    clearComposerDrafts();
    queryClient.clear();
    set({
      status: needsSetup ? 'needs_setup' : 'unauthenticated',
      token: null,
      user: null,
      tenantExpiresAt: null,
      sessionExpiredNotice: sessionExpired,
    });
  },

  clearSessionExpiredNotice: () => set({sessionExpiredNotice: false}),

  // F-9 mid-session expiry: keep token/user so the expiry
  // screen's logout can still revoke the session server-side.
  setTenantExpired: (expiresAt) => {
    queryClient.clear();
    set({status: 'tenant_expired', tenantExpiresAt: expiresAt});
  },

  setBootState: ({status, user = null, gowaConfigured = false, passcodeRequired = false, tenantExpiresAt = null, sessionExpiredNotice = false}) => {
    setComposerDraftScope(draftScope(user));
    if (user) {
      applyThemeToDom(user.theme);
      applyLanguageToDom(user.language ?? 'ar');
    }
    set((state) => ({
      status,
      user,
      gowaConfigured,
      passcodeRequired,
      tenantExpiresAt,
      sessionExpiredNotice,
      theme: user?.theme ?? state.theme,
      language: user?.language ?? state.language,
    }));
  },
}));
