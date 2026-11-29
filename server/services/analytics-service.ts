import {listUsers, queryAll, queryOne} from '../db.ts';
import {getRiyadhDayBounds} from '../../shared/analytics.ts';

/**
 * Track D1: dashboard numbers, computed on demand from existing data.
 * No cache in v1, no new table, no new data collection.
 *
 * Sources (one clear source per number):
 * - open chats / waiting chats: chat_assignments by status. Waiting means
 *   pending with nobody assigned (a pending chat with an assignee is
 *   claimed, not waiting).
 * - chats closed today: chat_lifecycle_events of type 'closed' inside the
 *   Riyadh day, counted per distinct chat — closing the same chat twice
 *   in one day is one chat closed today. The overview counts every close,
 *   including system closes with no actor; the per-agent table counts
 *   only closes with an actor.
 * - messages received/sent today: cached_messages inside the Riyadh day
 *   by is_from_me. Revoked messages are excluded (they are no longer in
 *   the conversation); messages without a timestamp are never counted.
 * - per-agent "messages sent today" is NOT here: Lite never records which
 *   user sent a message (cached_messages only has sender_jid 'me'), and
 *   attributing sends to the current assignee would present wrong data
 *   as fact. Dropped from v1 by owner-delegated decision (2026-11-29).
 */
export interface AnalyticsOverview {
  /** Riyadh calendar date the numbers cover, YYYY-MM-DD. */
  day: string;
  openChats: number;
  waitingChats: number;
  closedToday: number;
  messagesReceivedToday: number;
  messagesSentToday: number;
}

export interface AgentAnalyticsRow {
  userId: number;
  username: string;
  displayName: string;
  assignedNow: number;
  closedToday: number;
}

function countOne(sql: string, ...params: (string | number | null)[]): number {
  const row = queryOne<{n: number}>(sql, ...params);
  return row?.n ?? 0;
}

export function getAnalyticsOverview(nowMs: number = Date.now()): AnalyticsOverview {
  const {day, startMs, endMs} = getRiyadhDayBounds(nowMs);
  const openChats = countOne(
    `SELECT COUNT(*) AS n FROM chat_assignments WHERE status = 'open'`,
  );
  const waitingChats = countOne(
    `SELECT COUNT(*) AS n FROM chat_assignments
     WHERE status = 'pending' AND assigned_user_id IS NULL`,
  );
  const closedToday = countOne(
    `SELECT COUNT(*) AS n FROM (
       SELECT DISTINCT device_id, chat_jid FROM chat_lifecycle_events
       WHERE event_type = 'closed' AND created_at_ms >= ? AND created_at_ms < ?
     )`,
    startMs,
    endMs,
  );
  const messagesReceivedToday = countOne(
    `SELECT COUNT(*) AS n FROM cached_messages
     WHERE is_from_me = 0 AND is_revoked = 0 AND timestamp_ms >= ? AND timestamp_ms < ?`,
    startMs,
    endMs,
  );
  const messagesSentToday = countOne(
    `SELECT COUNT(*) AS n FROM cached_messages
     WHERE is_from_me = 1 AND is_revoked = 0 AND timestamp_ms >= ? AND timestamp_ms < ?`,
    startMs,
    endMs,
  );
  return {day, openChats, waitingChats, closedToday, messagesReceivedToday, messagesSentToday};
}

export function getAnalyticsAgents(nowMs: number = Date.now()): AgentAnalyticsRow[] {
  const {startMs, endMs} = getRiyadhDayBounds(nowMs);
  const assignedRows = queryAll<{assigned_user_id: number; n: number}>(
    `SELECT assigned_user_id, COUNT(*) AS n FROM chat_assignments
     WHERE status = 'open' AND assigned_user_id IS NOT NULL
     GROUP BY assigned_user_id`,
  );
  const closedRows = queryAll<{actor_user_id: number; n: number}>(
    `SELECT actor_user_id, COUNT(*) AS n FROM (
       SELECT DISTINCT device_id, chat_jid, actor_user_id FROM chat_lifecycle_events
       WHERE event_type = 'closed' AND actor_user_id IS NOT NULL
         AND created_at_ms >= ? AND created_at_ms < ?
     ) GROUP BY actor_user_id`,
    startMs,
    endMs,
  );
  const assignedByUser = new Map(assignedRows.map((row) => [row.assigned_user_id, row.n]));
  const closedByUser = new Map(closedRows.map((row) => [row.actor_user_id, row.n]));
  return listUsers()
    .filter((user) => user.role !== 'admin' && user.is_active)
    .map((user) => ({
      userId: user.id,
      username: user.username,
      displayName: user.display_name,
      assignedNow: assignedByUser.get(user.id) ?? 0,
      closedToday: closedByUser.get(user.id) ?? 0,
    }))
    .sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, 'ar') ||
        a.username.localeCompare(b.username),
    );
}
