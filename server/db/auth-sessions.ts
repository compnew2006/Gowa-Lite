/**
 * Login sessions (create / resolve / revoke). `deleteAllSessionsForUser` stays in `auth-users.ts`: user deactivation revokes sessions from inside `updateUser`, so it belongs to user lifecycle — keeping it there also avoids a users <-> sessions import cycle.
 *
 * Split from `server/db/auth-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `auth-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import crypto from 'node:crypto';
import { db, queryOne } from './connection.ts';
import { hashSessionToken } from './crypto.ts';

import { toPublicUser, type HydratedUserRow, type PublicUser } from './auth-users.ts';

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function createSession(userId: number): string {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    tokenHash,
    userId,
    now + SESSION_TTL_MS,
    now,
  );
  return rawToken;
}

export function getSessionUser(rawToken: string): PublicUser | null {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();
  const row = queryOne<HydratedUserRow & {expires_at: number}>(
    `SELECT u.id, u.username, u.display_name, u.role, u.role_id, u.password_hash, u.is_active, u.created_at,
            s.expires_at,
            COALESCE(p.theme, 'system') AS theme,
            COALESCE(p.language, 'ar') AS language,
            r.slug AS role_slug,
            r.name AS role_name
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN user_preferences p ON p.user_id = u.id
     LEFT JOIN roles r ON r.id = u.role_id
     WHERE s.token_hash = ?`,
    tokenHash,
  );

  if (!row) return null;
  if (row.expires_at <= now || row.is_active !== 1) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return toPublicUser(row);
}

export function deleteSession(rawToken: string): void {
  if (!rawToken) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(rawToken));
}

export function hasActiveSession(sessionHash: string, userId: number): boolean {
  return Boolean(
    queryOne(
      'SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?',
      sessionHash,
      userId,
      Date.now(),
    ),
  );
}
