import {db, queryAll, queryOne} from './connection.ts';

/**
 * Ownership of gateway schedules (P0-2) — storage half.
 *
 * Moved here from `server/services/schedule-ownership.ts` (arch-simplify
 * phase 2) so no SQL lives outside `server/db/`. The service module keeps
 * the policy (can-manage, annotation, gateway matching) and re-exports
 * these functions so existing import paths keep working. Everything here
 * is re-exported through `server/db.ts` with unchanged signatures.
 */

export interface ScheduleOwner {
  created_by_user_id: number;
  created_by_name: string;
}

export interface ScheduleCreator {
  id: number;
  display_name: string;
}

/**
 * Review fix 4 — `connectionId` is REQUIRED in every function below
 * (no `''` default): a schedule-ownership lookup/write without a
 * resolved connection is a caller bug, and the compiler must catch it
 * instead of silently scoping the row to the transitional '' scope.
 * Callers resolve via `resolveRoutingConnectionId(deviceId)` (routes)
 * or carry the connection the gateway call went to (services).
 * `deleteScheduleOwnership` keeps its optional id: `undefined` means
 * "delete the schedule on every connection" (legacy callers); a
 * connection deletes only that connection's row.
 */
export function getScheduleOwnership(
  deviceId: string,
  scheduleId: string,
  connectionId: string,
): ScheduleOwner | undefined {
  if (!scheduleId) return undefined;
  return queryOne<ScheduleOwner>(
    'SELECT created_by_user_id, created_by_name FROM schedule_ownership WHERE connection_id = ? AND schedule_id = ? AND device_id = ?',
    connectionId,
    scheduleId,
    deviceId,
  );
}

export function recordScheduleOwnership(
  deviceId: string,
  scheduleId: string,
  user: ScheduleCreator,
  chatJid: string,
  connectionId: string,
): void {
  if (!deviceId || !scheduleId) return;
  db.prepare(
    `INSERT OR REPLACE INTO schedule_ownership
       (connection_id, schedule_id, device_id, created_by_user_id, created_by_name, chat_jid, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(connectionId, scheduleId, deviceId, user.id, user.display_name || '', chatJid ?? '');
}

/**
 * P2-11: the recipient chat of a gateway schedule, for system lines on
 * pause/resume/cancel from the Schedules page (no chat in that URL).
 * Returns null when the schedule has no ownership row or no known chat
 * (e.g. created before the chat_jid column existed).
 */
export function getScheduleChatJid(deviceId: string, scheduleId: string, connectionId: string): string | null {
  if (!deviceId || !scheduleId) return null;
  const row = queryOne<{chat_jid: string}>(
    'SELECT chat_jid FROM schedule_ownership WHERE connection_id = ? AND schedule_id = ? AND device_id = ?',
    connectionId,
    scheduleId,
    deviceId,
  );
  const chatJid = (row?.chat_jid ?? '').trim();
  return chatJid || null;
}

export function deleteScheduleOwnership(scheduleId: string, connectionId?: string): void {
  if (!scheduleId) return;
  // No connection given: the row is identified by the globally unique
  // schedule id alone (legacy callers). With a connection, delete only
  // that connection's row — the same schedule id may exist on another
  // gateway (category C composite key).
  if (connectionId === undefined) {
    db.prepare('DELETE FROM schedule_ownership WHERE schedule_id = ?').run(scheduleId);
  } else {
    db.prepare('DELETE FROM schedule_ownership WHERE connection_id = ? AND schedule_id = ?').run(connectionId, scheduleId);
  }
}

export function transferScheduleOwnership(
  deviceId: string,
  oldScheduleId: string,
  newScheduleId: string,
  connectionId: string,
): void {
  if (!oldScheduleId || !newScheduleId || oldScheduleId === newScheduleId) return;
  const owner = getScheduleOwnership(deviceId, oldScheduleId, connectionId);
  if (!owner) return;
  const chatJid = getScheduleChatJid(deviceId, oldScheduleId, connectionId);
  deleteScheduleOwnership(oldScheduleId, connectionId);
  db.prepare(
    `INSERT OR REPLACE INTO schedule_ownership
       (connection_id, schedule_id, device_id, created_by_user_id, created_by_name, chat_jid, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(connectionId, newScheduleId, deviceId, owner.created_by_user_id, owner.created_by_name, chatJid ?? '');
}

export interface ScheduleOwnershipRow {
  schedule_id: string;
  created_by_user_id: number;
}

/**
 * All ownership rows for one device. Used by
 * `annotateSchedulesWithCanManage` in the service layer; the annotation
 * policy stays there, this is only the query.
 */
export function listScheduleOwnersByDevice(deviceId: string, connectionId: string): ScheduleOwnershipRow[] {
  return queryAll<ScheduleOwnershipRow>(
    'SELECT schedule_id, created_by_user_id FROM schedule_ownership WHERE connection_id = ? AND device_id = ?',
    connectionId,
    deviceId,
  );
}
