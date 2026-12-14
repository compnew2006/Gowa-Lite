// Tenant subscription expiry (F-9 full operational stop): pure
// helpers shared by the expiry screen, the login error path and
// the 7-day countdown banner. The server is the authority — it
// 403s TENANT_EXPIRED (with expires_at) and stops every background
// operation; these helpers only decide what the UI shows.

export const EXPIRY_WARNING_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days until expiry, rounded up (expiry tomorrow = 1).
 *  Null when there is no expiry or it does not parse; <= 0 when
 *  already expired. */
export function daysUntilExpiry(
  expiresAt: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!expiresAt) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  return Math.ceil((at - now.getTime()) / DAY_MS);
}

/** True inside the last EXPIRY_WARNING_DAYS days (still live). */
export function isWithinExpiryWarning(
  expiresAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const days = daysUntilExpiry(expiresAt, now);
  return days !== null && days > 0 && days <= EXPIRY_WARNING_DAYS;
}

export function isTenantExpiredError(error: {code?: string} | null | undefined): boolean {
  return error?.code === 'TENANT_EXPIRED';
}
