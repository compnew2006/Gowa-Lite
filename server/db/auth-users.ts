/**
 * Users, roles, preferences and password authentication.
 *
 * Split from `server/db/auth-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `auth-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { GowaError } from '../errors.ts';
import { ALL_PERMISSION_KEYS, parseDeviceAccessEntries } from '../rbac.ts';
import { scopedDeviceKey } from '../../shared/gateway-identity.ts';
import { db, queryAll, queryOne } from './connection.ts';
import { getFirstEnabledConnectionId } from './gateway-registry-repo.ts';
import { hashPassword, hashPasswordAsync, verifyPasswordAsync } from './crypto.ts';
import {getRolePermissions, getDefaultRoleRow, getRoleRowById, getRoleRowBySlug, loadRolePermissionsMap, type RoleRow} from './auth-roles.ts';
import {bumpUserCacheVersion} from './auth-cache-version.ts';

export type UserRole = 'admin' | 'agent';

export type ThemePreference = 'light' | 'dark' | 'system';

export type LanguagePreference = 'ar' | 'en';

export interface PublicUser {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  role_id: number | null;
  role_slug: string;
  role_name: string;
  permissions: string[];
  allowed_device_ids: string[];
  /** Stage 6 (F2): composite allow-list — scoped `connection::device` keys. Optional: hand-built subjects omit it and keep bare semantics. */
  allowed_device_pairs?: string[];
  is_active: boolean;
  created_at: string;
  theme: ThemePreference;
  language: LanguagePreference;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  role_id: number | null;
  password_hash: string;
  is_active: number;
  created_at: string;
}

export function hasAnyUsers(): boolean {
  const row = queryOne<{count: number}>('SELECT COUNT(*) AS count FROM users');
  return (row?.count ?? 0) > 0;
}

export function countActiveAdmins(): number {
  const row = queryOne<{count: number}>(
    `SELECT COUNT(*) AS count
     FROM users u
     LEFT JOIN roles r ON r.id = u.role_id
     WHERE u.is_active = 1
       AND (r.slug = 'admin' OR (u.role_id IS NULL AND u.role = 'admin'))`,
  );
  return row?.count ?? 0;
}

function getUserAllowedDeviceIds(userId: number): string[] {
  const rows = queryAll<{device_id: string}>(
    'SELECT device_id FROM user_device_access WHERE user_id = ? ORDER BY device_id ASC',
    userId,
  );
  return Array.from(new Set(rows.map((r) => r.device_id)));
}

/**
 * Stage 6 (F2): the composite allow-list — scoped keys
 * `connection_id::device_id` from `user_device_access`. `''` connection
 * = a row written before the migration or via a bare-id API call.
 * `allowed_device_ids` (bare) stays the wire/display shape; this is the
 * shape the permission checks use.
 */
function getUserAllowedDevicePairs(userId: number): string[] {
  const rows = queryAll<{connection_id: string; device_id: string}>(
    'SELECT connection_id, device_id FROM user_device_access WHERE user_id = ? ORDER BY connection_id ASC, device_id ASC',
    userId,
  );
  return Array.from(
    new Set(rows.map((r) => scopedDeviceKey(r.connection_id ?? '', r.device_id))),
  );
}

function loadUserDevicesMap(): Map<number, string[]> {
  const rows = queryAll<{user_id: number; device_id: string}>(
    'SELECT user_id, device_id FROM user_device_access ORDER BY device_id ASC',
  );
  const byUser = new Map<number, string[]>();
  for (const row of rows) {
    let list = byUser.get(row.user_id);
    if (!list) {
      list = [];
      byUser.set(row.user_id, list);
    }
    list.push(row.device_id);
  }
  for (const list of byUser.values()) {
    const deduped = Array.from(new Set(list));
    list.length = 0;
    list.push(...deduped);
  }
  return byUser;
}

/** Stage 6 (F2): bulk load of the composite allow-lists (scoped keys). */
function loadUserDevicePairsMap(): Map<number, string[]> {
  const rows = queryAll<{user_id: number; connection_id: string; device_id: string}>(
    'SELECT user_id, connection_id, device_id FROM user_device_access ORDER BY connection_id ASC, device_id ASC',
  );
  const byUser = new Map<number, string[]>();
  for (const row of rows) {
    let list = byUser.get(row.user_id);
    if (!list) {
      list = [];
      byUser.set(row.user_id, list);
    }
    list.push(scopedDeviceKey(row.connection_id ?? '', row.device_id));
  }
  for (const list of byUser.values()) {
    const deduped = Array.from(new Set(list));
    list.length = 0;
    list.push(...deduped);
  }
  return byUser;
}

export type HydratedUserRow = UserRow & {
  theme: ThemePreference;
  language: LanguagePreference;
  role_slug: string | null;
  role_name: string | null;
};

export function toPublicUser(
  row: HydratedUserRow,
  permissions?: string[],
  allowedDeviceIds?: string[],
  allowedDevicePairs?: string[],
): PublicUser {
  const roleSlug = row.role_slug || (row.role === 'admin' ? 'admin' : 'agent');
  const roleName =
    row.role_name || (roleSlug === 'admin' ? 'مسؤول النظام' : 'وكيل خدمة');
  const resolvedPermissions =
    roleSlug === 'admin'
      ? [...ALL_PERMISSION_KEYS]
      : (permissions ?? getRolePermissions(row.role_id));
  const resolvedDevices = allowedDeviceIds ?? getUserAllowedDeviceIds(row.id);

  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: roleSlug === 'admin' ? 'admin' : 'agent',
    role_id: row.role_id,
    role_slug: roleSlug,
    role_name: roleName,
    permissions: resolvedPermissions,
    allowed_device_ids: resolvedDevices,
    allowed_device_pairs: allowedDevicePairs ?? getUserAllowedDevicePairs(row.id),
    is_active: row.is_active === 1,
    created_at: row.created_at,
    theme: row.theme,
    language: row.language,
  };
}

export function getUserPreferences(userId: number): {
  theme: ThemePreference;
  language: LanguagePreference;
} {
  const row = queryOne<{theme: ThemePreference; language: LanguagePreference}>(
    'SELECT theme, language FROM user_preferences WHERE user_id = ?',
    userId,
  );
  return {
    theme: row?.theme ?? 'system',
    language: row?.language ?? 'ar',
  };
}

export function setUserPreferences(
  userId: number,
  patch: {theme?: ThemePreference; language?: LanguagePreference},
): void {
  const current = getUserPreferences(userId);
  const nextTheme = patch.theme ?? current.theme;
  const nextLanguage = patch.language ?? current.language;
  db.prepare(
    `INSERT INTO user_preferences (user_id, theme, language, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       theme = excluded.theme,
       language = excluded.language,
       updated_at = datetime('now')`,
  ).run(userId, nextTheme, nextLanguage);
  bumpUserCacheVersion();
}

export function setUserTheme(userId: number, theme: ThemePreference): void {
  setUserPreferences(userId, {theme});
}

const USER_SELECT_BASE = `
  SELECT u.id, u.username, u.display_name, u.role, u.role_id, u.password_hash, u.is_active, u.created_at,
         COALESCE(p.theme, 'system') AS theme,
         COALESCE(p.language, 'ar') AS language,
         r.slug AS role_slug,
         r.name AS role_name
  FROM users u
  LEFT JOIN user_preferences p ON p.user_id = u.id
  LEFT JOIN roles r ON r.id = u.role_id
`;

export function listUsers(): PublicUser[] {
  const rows = queryAll<HydratedUserRow>(`${USER_SELECT_BASE} ORDER BY u.id ASC`);
  const permsMap = loadRolePermissionsMap();
  const devicesMap = loadUserDevicesMap();
  const pairsMap = loadUserDevicePairsMap();
  return rows.map((row) =>
    toPublicUser(
      row,
      row.role_id ? (permsMap.get(row.role_id) ?? []) : undefined,
      devicesMap.get(row.id) ?? [],
      pairsMap.get(row.id) ?? [],
    ),
  );
}

export function getUserById(id: number): PublicUser | null {
  const row = queryOne<HydratedUserRow>(`${USER_SELECT_BASE} WHERE u.id = ?`, id);
  return row ? toPublicUser(row) : null;
}

function resolveRoleForUserWrite(roleId?: number, legacyRole?: UserRole): RoleRow {
  if (roleId !== undefined) {
    const found = getRoleRowById(roleId);
    if (!found) {
      throw new GowaError(400, 'INVALID_ROLE', 'الدور المحدد غير موجود');
    }
    return found;
  }
  if (legacyRole === 'admin') {
    const admin = getRoleRowBySlug('admin');
    if (admin) return admin;
  }
  if (legacyRole === 'agent') {
    const agent = getRoleRowBySlug('agent');
    if (agent) return agent;
  }
  const def = getDefaultRoleRow();
  if (!def) {
    throw new Error('Default RBAC role is missing');
  }
  return def;
}

/**
 * Stage 6 (F2): stamp bare ('', device) pairs with the first connection.
 * The phase-2 migration did the same for pre-existing rows; doing it at
 * write time keeps single-gateway allow-lists working exactly as before
 * while multi-gateway grants stay exact (connection, device) pairs.
 *
 * Task 1.6 (S11): the stamp uses the first ENABLED connection — the
 * earliest-created one may be disabled, and stamping a bare id onto a
 * dead connection would silently grant access to nothing.
 */
function stampBareDevicePairs(
  pairs: Array<{connectionId: string; deviceId: string}>,
): Array<{connectionId: string; deviceId: string}> {
  const firstEnabledId = getFirstEnabledConnectionId();
  if (!firstEnabledId) return pairs;
  return pairs.map((pair) =>
    pair.connectionId === '' ? {...pair, connectionId: firstEnabledId} : pair,
  );
}

/**
 * Review fix (phase 3, item 3): a ('', device) pair that survives the
 * stamp means no connection is enabled to stamp it onto — the insert
 * into `user_device_access` would fail the connection FK with a raw
 * SQLITE_CONSTRAINT_FOREIGNKEY (500) and roll the whole user write
 * back. Fail early with a clear 400 instead, before any row is
 * written. Callers share this check: createUser and updateUser.
 */
function assertNoBareDevicePairs(
  pairs: Array<{connectionId: string; deviceId: string}>,
): void {
  if (pairs.some((pair) => pair.connectionId === '')) {
    throw new GowaError(
      400,
      'NO_ENABLED_CONNECTION',
      'أضف بوابة مفعّلة أولاً قبل تعيين أجهزة للمستخدم',
    );
  }
}

export function createUser(input: {
  username: string;
  display_name: string;
  role?: UserRole;
  role_id?: number;
  allowed_device_ids?: unknown;
  password: string;
  passwordHashOverride?: string;
}): PublicUser {
  const resolvedRole = resolveRoleForUserWrite(input.role_id, input.role);
  const legacyRole: UserRole = resolvedRole.slug === 'admin' ? 'admin' : 'agent';
  // Stage 6 (F2): scoped keys `connection::device` split into the
  // composite key; bare ids are stamped with the first connection (the
  // same rule the phase-2 migration used), so a single-gateway allow-list
  // keeps resolving to that gateway. With no connection yet they stay
  // ('', device) — the legacy scope.
  const devicePairs =
    input.allowed_device_ids !== undefined
      ? stampBareDevicePairs(parseDeviceAccessEntries(input.allowed_device_ids))
      : [];
  assertNoBareDevicePairs(devicePairs);
  const passwordHash = input.passwordHashOverride ?? hashPassword(input.password);

  const sp = 'gowa_create_user';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, role, role_id, password_hash, is_active)
         VALUES (?, ?, ?, ?, ?, 1)`,
      )
      .run(
        input.username.trim(),
        input.display_name.trim(),
        legacyRole,
        resolvedRole.id,
        passwordHash,
      );
    const userId = Number(info.lastInsertRowid);
    setUserTheme(userId, 'system');

    if (devicePairs.length > 0) {
      const insertDevice = db.prepare(
        'INSERT OR IGNORE INTO user_device_access (user_id, connection_id, device_id) VALUES (?, ?, ?)',
      );
      for (const pair of devicePairs) {
        insertDevice.run(userId, pair.connectionId, pair.deviceId);
      }
    }

    db.exec(`RELEASE SAVEPOINT ${sp}`);
    bumpUserCacheVersion();
    const created = getUserById(userId);
    if (!created) {
      throw new Error('Failed to load newly created user');
    }
    return created;
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}

export async function createUserAsync(input: {
  username: string;
  display_name: string;
  role?: UserRole;
  role_id?: number;
  allowed_device_ids?: unknown;
  password: string;
}): Promise<PublicUser> {
  const passwordHashOverride = await hashPasswordAsync(input.password);
  return createUser({...input, passwordHashOverride});
}

export function updateUser(
  id: number,
  patch: {
    display_name?: string;
    role?: UserRole;
    role_id?: number;
    allowed_device_ids?: unknown;
    is_active?: boolean;
    password?: string;
    passwordHashOverride?: string;
  },
): PublicUser | null {
  const existing = queryOne<UserRow>(
    'SELECT id, username, display_name, role, role_id, password_hash, is_active, created_at FROM users WHERE id = ?',
    id,
  );
  if (!existing) return null;

  const nextDisplayName = patch.display_name?.trim() || existing.display_name;
  let nextRoleId = existing.role_id;
  let nextRole: UserRole = existing.role;

  if (patch.role_id !== undefined) {
    const targetRole = resolveRoleForUserWrite(patch.role_id);
    nextRoleId = targetRole.id;
    nextRole = targetRole.slug === 'admin' ? 'admin' : 'agent';
  } else if (patch.role !== undefined && (patch.role !== existing.role || nextRoleId === null)) {
    const targetRole = resolveRoleForUserWrite(undefined, patch.role);
    nextRoleId = targetRole.id;
    nextRole = targetRole.slug === 'admin' ? 'admin' : 'agent';
  }

  const nextDevicePairs =
    patch.allowed_device_ids !== undefined
      ? stampBareDevicePairs(parseDeviceAccessEntries(patch.allowed_device_ids))
      : undefined;
  if (nextDevicePairs !== undefined) assertNoBareDevicePairs(nextDevicePairs);

  const nextActive = patch.is_active === undefined ? existing.is_active : patch.is_active ? 1 : 0;
  const nextPasswordHash = patch.passwordHashOverride
    ? patch.passwordHashOverride
    : patch.password
      ? hashPassword(patch.password)
      : existing.password_hash;

  // Task 1.1 (S4): these three changes revoke every live session below.
  const passwordChanged = Boolean(patch.passwordHashOverride ?? patch.password);
  const roleChanged = nextRoleId !== existing.role_id || nextRole !== existing.role;
  const devicesChanged = nextDevicePairs !== undefined;

  const sp = 'gowa_update_user';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, role_id = ?, is_active = ?, password_hash = ?
       WHERE id = ?`,
    ).run(nextDisplayName, nextRole, nextRoleId, nextActive, nextPasswordHash, id);

    if (nextDevicePairs !== undefined) {
      db.prepare('DELETE FROM user_device_access WHERE user_id = ?').run(id);
      const insertDevice = db.prepare(
        'INSERT OR IGNORE INTO user_device_access (user_id, connection_id, device_id) VALUES (?, ?, ?)',
      );
      for (const pair of nextDevicePairs) {
        insertDevice.run(id, pair.connectionId, pair.deviceId);
      }
    }

    if (nextActive === 0 || passwordChanged || roleChanged || devicesChanged) {
      // Task 1.1 (S4): a password, role, or device-access change — like a
      // deactivation — revokes EVERY live session at once, including the
      // session that made the change: a stolen session must never survive
      // by being the one that changed the password. The changer logs in
      // again with the new credentials.
      deleteAllSessionsForUser(id);
    }

    db.exec(`RELEASE SAVEPOINT ${sp}`);
    bumpUserCacheVersion();
    return getUserById(id);
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}

export async function updateUserAsync(
  id: number,
  patch: {
    display_name?: string;
    role?: UserRole;
    role_id?: number;
    allowed_device_ids?: unknown;
    is_active?: boolean;
    password?: string;
  },
): Promise<PublicUser | null> {
  const passwordHashOverride = patch.password ? await hashPasswordAsync(patch.password) : undefined;
  return updateUser(id, {...patch, passwordHashOverride});
}

export function deleteUser(id: number): boolean {
  const sp = 'gowa_delete_user';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    db.prepare(
      `UPDATE chat_assignments
       SET status = 'pending', assigned_user_id = NULL, assigned_at = NULL, claimed_at = NULL, updated_at = ?
       WHERE assigned_user_id = ? AND status = 'open'`,
    ).run(Date.now(), id);
    const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    if (result.changes > 0) bumpUserCacheVersion();
    return result.changes > 0;
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}

export async function authenticateUserAsync(
  username: string,
  password: string,
): Promise<PublicUser | null> {
  const row = queryOne<HydratedUserRow>(
    `${USER_SELECT_BASE} WHERE u.username = ?`,
    username.trim(),
  );
  if (!row || row.is_active !== 1) return null;
  if (!(await verifyPasswordAsync(password, row.password_hash))) return null;
  return toPublicUser(row);
}

/**
 * Task 1.1 (S4) — revoke a user's sessions. With no exception the user
 * loses EVERY session (password, role, or device-access change, and
 * deactivation); logout-everywhere keeps the caller's current session
 * only. Returns how many session rows were deleted.
 */
export function deleteAllSessionsForUser(userId: number, keepTokenHash?: string): number {
  const result = keepTokenHash
    ? db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
        .run(userId, keepTokenHash)
    : db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return Number(result.changes);
}
