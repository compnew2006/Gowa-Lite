// Composite gateway identity (multi-gateway, phase 1).
//
// The legal identity of a device is (connection_id, device_id) — never a
// bare device id. These helpers build the scoped keys used by React Query,
// live-event dedup maps and server-side caches, so no site hand-rolls the
// `${connectionId}::${deviceId}` shape (and no site can silently fall back
// to a bare device id).
//
// TRANSITIONAL_CONNECTION_ID is the pre-migration value: until phase 2
// migrates the live database, every row and every cache key carries ''.
// It is a named constant (not a bare '' literal at each call site) so the
// migration can find every transitional use with one grep.
//
// @deprecated — Phase 5, task 5.6 (A8). The legacy single-gateway path
// (`''` = the pre-migration gateway, read via `getGowaConfig()` in
// `server/gowa/config.ts`) is ISOLATED, not deleted: it is still live in
// the migration itself, the settings save (`setGowaConfig`), the
// `listEnabledConnectionTargets()` legacy fallback and the eight
// `= TRANSITIONAL_CONNECTION_ID` default parameters snapshotted in
// `tests/legacy-path-isolation.test.ts`. Do NOT add new uses — the
// isolation test fails on any new default parameter or new server-side
// `''` writer.
//
// Drop date (owner decision ج, 2026-12-01): after two gateways
// stabilize — i.e. after a live two-connection deployment is accepted
// and the migration has run on every live database. The deletion itself
// is a separate later task, decided then; this module is the one place
// the date is recorded.

export const TRANSITIONAL_CONNECTION_ID = '';

/** `connectionId::deviceId` — the scoped device key. */
export function scopedDeviceKey(connectionId: string, deviceId: string): string {
  return `${connectionId}::${deviceId}`;
}

/** `connectionId::deviceId::chatJid` — the scoped chat key. */
export function scopedChatKey(connectionId: string, deviceId: string, chatJid: string): string {
  return `${connectionId}::${deviceId}::${chatJid}`;
}

/** Inverse of scopedDeviceKey; null when the key has no `::` separator. */
export function parseScopedDeviceKey(
  key: string,
): {connectionId: string; deviceId: string} | null {
  const sep = key.indexOf('::');
  if (sep === -1) return null;
  return {connectionId: key.slice(0, sep), deviceId: key.slice(sep + 2)};
}
