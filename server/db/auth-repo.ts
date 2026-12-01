/**

 * Re-export facade (phase 5, task 5.4 / A4).

 *

 * `auth-repo.ts` was split by responsibility into the modules below;

 * this file only re-exports them so every existing import path

 * (including `server/db.ts` and the tests) keeps working with

 * the same public surface. No behaviour change.

 */

export {
  type UserRole,
  type ThemePreference,
  type LanguagePreference,
  type PublicUser,
  hasAnyUsers,
  countActiveAdmins,
  getUserPreferences,
  setUserPreferences,
  setUserTheme,
  listUsers,
  getUserById,
  createUser,
  createUserAsync,
  updateUser,
  updateUserAsync,
  deleteUser,
  authenticateUserAsync,
  deleteAllSessionsForUser,
} from './auth-users.ts';

export {getUserCacheVersion, bumpUserCacheVersion} from './auth-cache-version.ts';

export { type RoleRecord, listRoles, getRoleById, getRoleBySlug, createRole, updateRole, deleteRole } from './auth-roles.ts';

export { createSession, getSessionUser, deleteSession, hasActiveSession } from './auth-sessions.ts';
