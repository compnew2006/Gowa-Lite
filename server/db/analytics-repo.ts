import {queryAll, queryOne} from './connection.ts';

/**
 * Analytics counts (D1 dashboard), computed on demand from existing data.
 * All SQL for the analytics service lives here, behind `server/db.ts` —
 * no query text in `server/services/analytics-service.ts`.
 */

export interface AssignedChatCountRow {
  assigned_user_id: number;
  n: number;
}

export interface ClosedChatCountRow {
  actor_user_id: number;
  n: number;
}

function countOne(sql: string, ...params: (string | number | null)[]): number {
  const row = queryOne<{n: number}>(sql, ...params);
  return row?.n ?? 0;
}

export function countOpenChats(): number {
  return countOne(`SELECT COUNT(*) AS n FROM chat_assignments WHERE status = 'open'`);
}

export function countWaitingChats(): number {
  return countOne(
    `SELECT COUNT(*) AS n FROM chat_assignments
     WHERE status = 'pending' AND assigned_user_id IS NULL`,
  );
}

export function countClosedChatsToday(startMs: number, endMs: number): number {
  return countOne(
    `SELECT COUNT(*) AS n FROM (
       SELECT DISTINCT device_id, chat_jid FROM chat_lifecycle_events
       WHERE event_type = 'closed' AND created_at_ms >= ? AND created_at_ms < ?
     )`,
    startMs,
    endMs,
  );
}

export function countMessagesToday(isFromMe: boolean, startMs: number, endMs: number): number {
  return countOne(
    `SELECT COUNT(*) AS n FROM cached_messages
     WHERE is_from_me = ? AND is_revoked = 0 AND timestamp_ms >= ? AND timestamp_ms < ?`,
    isFromMe ? 1 : 0,
    startMs,
    endMs,
  );
}

export function listAssignedChatCountsByUser(): AssignedChatCountRow[] {
  return queryAll<AssignedChatCountRow>(
    `SELECT assigned_user_id, COUNT(*) AS n FROM chat_assignments
     WHERE status = 'open' AND assigned_user_id IS NOT NULL
     GROUP BY assigned_user_id`,
  );
}

export function listClosedChatCountsByActor(
  startMs: number,
  endMs: number,
): ClosedChatCountRow[] {
  return queryAll<ClosedChatCountRow>(
    `SELECT actor_user_id, COUNT(*) AS n FROM (
       SELECT DISTINCT device_id, chat_jid, actor_user_id FROM chat_lifecycle_events
       WHERE event_type = 'closed' AND actor_user_id IS NOT NULL
         AND created_at_ms >= ? AND created_at_ms < ?
     ) GROUP BY actor_user_id`,
    startMs,
    endMs,
  );
}
