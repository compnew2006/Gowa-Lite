import {http, results} from '@/lib/http';
import type {
  AuthStatus,
  LanguagePreference,
  ThemePreference,
  User,
} from '@/api/contracts/auth';

export function getAuthStatus(): Promise<AuthStatus> {
  return results(http.get('/auth/status'));
}

export function submitInitialSetup(payload: {
  display_name: string;
  username: string;
  password: string;
  // The bootstrap passcode (ADMIN_PASSCODE): sent only when the
  // Setup page shows the «رمز الإعداد» field (gowa-unified D34).
  passcode?: string;
  // F-10: no external-server fields — the unified server's setup handler
  // ignores them (the WhatsApp server is embedded); sending them
  // only pretended an external server was being configured.
}): Promise<{token: string; user: User}> {
  return results(http.post('/auth/setup', payload));
}

export function loginUser(payload: {
  username: string;
  password: string;
}): Promise<{token: string; user: User}> {
  return results(http.post('/auth/login', payload));
}

export async function logoutUser(): Promise<void> {
  await http.post('/auth/logout');
}

export function updateMyPreferences(payload: {
  theme?: ThemePreference;
  language?: LanguagePreference;
}): Promise<User> {
  return results(http.put('/me/preferences', payload));
}

export function updateMyTheme(theme: ThemePreference): Promise<User> {
  return updateMyPreferences({theme});
}

// Users & RBAC Roles

// F-12 self-service password change: the server revokes every
// session (this one included) and returns a fresh token — the
// caller must swap its stored token for the returned one.
export function changeMyPassword(payload: {
  current_password: string;
  new_password: string;
}): Promise<{token: string; revokedCount: number}> {
  return results(http.post('/auth/change-password', payload));
}
