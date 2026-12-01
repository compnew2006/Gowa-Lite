/**
 * User cache version (phase 5, task 5.4 / A4).
 *
 * Split from `server/db/auth-repo.ts`: the invalidation counter that
 * tells live WS sockets their cached user row is stale. It lives alone
 * because BOTH `auth-users.ts` (user mutations) and `auth-roles.ts`
 * (role mutations) bump it — keeping it here avoids a users <-> roles
 * import cycle. `auth-repo.ts` stays the re-export facade.
 */

let userCacheVersion = 1;

export function getUserCacheVersion(): number {
  return userCacheVersion;
}

export function bumpUserCacheVersion(): void {
  userCacheVersion += 1;
}
