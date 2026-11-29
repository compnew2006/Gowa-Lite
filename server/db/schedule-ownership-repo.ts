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

export function getScheduleOwnership(
  deviceId: string,
  scheduleId: string,
): ScheduleOwner | undefined {
  if (!scheduleId) return undefined;
  return queryOne<ScheduleOwner>(
    'SELECT created_by_user_id, created_by_name FROM schedule_ownership WHERE schedule_id = ? AND device_id = ?',
    scheduleId,
    deviceId,
  );
}

export function recordScheduleOwnership(
  deviceId: string,
  scheduleId: string,
  user: ScheduleCreator,
  chatJid?: string,
): void {
  if (!deviceId || !scheduleId) return;
  db.prepare(
    `INSERT OR REPLACE INTO schedule_ownership
       (schedule_id, device_id, created_by_user_id, created_by_name, chat_jid, created_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`,
  ).run(scheduleId, deviceId, user.id, user.display_name || '', chatJid ?? '');
}

/**
 * P2-11: the recipient chat of a gateway schedule, for system lines on
 * pause/resume/cancel from the Schedules page (no chat in that URL).
 * Returns null when the schedule has no ownership row or no known chat
 * (e.g. created before the chat_jid column existed).
 */
export function getScheduleChatJid(deviceId: string, scheduleId: string): string | null {
  if (!deviceId || !scheduleId) return null;
  const row = queryOne<{chat_jid: string}>(
    'SELECT chat_jid FROM schedule_ownership WHERE schedule_id = ? AND device_id = ?',
    scheduleId,
    deviceId,
  );
  const chatJid = (row?.chat_jid ?? '').trim();
  return chatJid || null;
}

export function deleteScheduleOwnership(scheduleId: string): void {
  if (!scheduleId) return;
  db.prepare('DELETE FROM schedule_ownership WHERE schedule_id = ?').run(scheduleId);
}

export function transferScheduleOwnership(
  deviceId: string,
  oldScheduleId: string,
  newScheduleId: string,
): void {
  if (!oldScheduleId || !newScheduleId || oldScheduleId === newScheduleId) return;
  const owner = getScheduleOwnership(deviceId, oldScheduleId);
  if (!owner) return;
  const chatJid = getScheduleChatJid(deviceId, oldScheduleId);
  deleteScheduleOwnership(oldScheduleId);
  db.prepare(
    `INSERT OR REPLACE INTO schedule_ownership
       (schedule_id, device_id, created_by_user_id, created_by_name, chat_jid, created_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`,
  ).run(newScheduleId, deviceId, owner.created_by_user_id, owner.created_by_name, chatJid ?? '');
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
export function listScheduleOwnersByDevice(deviceId: string): ScheduleOwnershipRow[] {
  return queryAll<ScheduleOwnershipRow>(
    'SELECT schedule_id, created_by_user_id FROM schedule_ownership WHERE device_id = ?',
    deviceId,
  );
}
