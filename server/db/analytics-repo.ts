import {queryAll, queryOne} from './connection.ts';

/**
 * Analytics counts (D1 dashboard), computed on demand from existing data.
 * All SQL for the analytics service lives here, behind `server/db.ts` —
 * no query text in `server/services/analytics-service.ts`.
 *
 * Task 1.6 (S8): every count takes an optional pair filter. A
 * device-restricted user passes their allowed (connection, device)
 * pairs and sees only those rows; an unrestricted user (empty pairs)
 * passes nothing and gets the totals exactly as before.
 */

export interface AssignedChatCountRow {
  assigned_user_id: number;
  n: number;
}

export interface ClosedChatCountRow {
  actor_user_id: number;
  n: number;
}

/** One allowed (connection, device) pair, as the service derives it. */
export interface DevicePairFilter {
  connectionId: string;
  deviceId: string;
}

function countOne(sql: string, ...params: (string | number | null)[]): number {
  const row = queryOne<{n: number}>(sql, ...params);
  return row?.n ?? 0;
}

/**
 * The `(connection_id, device_id) IN ((?, ?), ...)` clause for a pair
 * filter. Empty/undefined pairs mean "unrestricted" — no clause at
 * all, so the unscoped totals are byte-identical to before S8.
 * Parameterised throughout (AGENTS.md: SQL مُعامَل).
 */
function pairClause(pairs: DevicePairFilter[] | undefined): {
  sql: string;
  params: string[];
} {
  if (!pairs || pairs.length === 0) return {sql: '', params: []};
  const placeholders = pairs.map(() => '(?, ?)').join(', ');
  return {
    sql: ` AND (connection_id, device_id) IN (${placeholders})`,
    params: pairs.flatMap((pair) => [pair.connectionId, pair.deviceId]),
  };
}

export function countOpenChats(pairs?: DevicePairFilter[]): number {
  const {sql, params} = pairClause(pairs);
  return countOne(
    `SELECT COUNT(*) AS n FROM chat_assignments WHERE status = 'open'${sql}`,
    ...params,
  );
}

export function countWaitingChats(pairs?: DevicePairFilter[]): number {
  const {sql, params} = pairClause(pairs);
  return countOne(
    `SELECT COUNT(*) AS n FROM chat_assignments
     WHERE status = 'pending' AND assigned_user_id IS NULL${sql}`,
    ...params,
  );
}

export function countClosedChatsToday(
  startMs: number,
  endMs: number,
  pairs?: DevicePairFilter[],
): number {
  const {sql, params} = pairClause(pairs);
  // Scoped: a chat on two connections is two chats — the DISTINCT must
  // carry connection_id, or the same (device, chat) on A and B would
  // collapse into one. Unscoped keeps the original distinctness.
  const distinct =
    pairs && pairs.length > 0
      ? 'SELECT DISTINCT connection_id, device_id, chat_jid FROM chat_lifecycle_events'
      : 'SELECT DISTINCT device_id, chat_jid FROM chat_lifecycle_events';
  return countOne(
    `SELECT COUNT(*) AS n FROM (
       ${distinct}
       WHERE event_type = 'closed' AND created_at_ms >= ? AND created_at_ms < ?${sql}
     )`,
    startMs,
    endMs,
    ...params,
  );
}

export function countMessagesToday(
  isFromMe: boolean,
  startMs: number,
  endMs: number,
  pairs?: DevicePairFilter[],
): number {
  const {sql, params} = pairClause(pairs);
  return countOne(
    `SELECT COUNT(*) AS n FROM cached_messages
     WHERE is_from_me = ? AND is_revoked = 0 AND timestamp_ms >= ? AND timestamp_ms < ?${sql}`,
    isFromMe ? 1 : 0,
    startMs,
    endMs,
    ...params,
  );
}

export function listAssignedChatCountsByUser(pairs?: DevicePairFilter[]): AssignedChatCountRow[] {
  const {sql, params} = pairClause(pairs);
  return queryAll<AssignedChatCountRow>(
    `SELECT assigned_user_id, COUNT(*) AS n FROM chat_assignments
     WHERE status = 'open' AND assigned_user_id IS NOT NULL${sql}
     GROUP BY assigned_user_id`,
    ...params,
  );
}

export function listClosedChatCountsByActor(
  startMs: number,
  endMs: number,
  pairs?: DevicePairFilter[],
): ClosedChatCountRow[] {
  const {sql, params} = pairClause(pairs);
  const distinct =
    pairs && pairs.length > 0
      ? 'SELECT DISTINCT connection_id, device_id, chat_jid, actor_user_id FROM chat_lifecycle_events'
      : 'SELECT DISTINCT device_id, chat_jid, actor_user_id FROM chat_lifecycle_events';
  return queryAll<ClosedChatCountRow>(
    `SELECT actor_user_id, COUNT(*) AS n FROM (
       ${distinct}
       WHERE event_type = 'closed' AND actor_user_id IS NOT NULL
         AND created_at_ms >= ? AND created_at_ms < ?${sql}
     ) GROUP BY actor_user_id`,
    startMs,
    endMs,
    ...params,
  );
}
