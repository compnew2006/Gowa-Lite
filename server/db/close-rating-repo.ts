import {db} from './connection.ts';

type RatingTarget = {connection_id: string; device_id: string; chat_jid: string};

// Review re-check 1 — the account-level rating report is scoped to
// the (connection, device) pair: ratings are queued/recorded under the
// connection that closed the chat, and a report for one gateway must
// never count the other gateway's ratings (spec acceptance criterion
// 4). The '' scope is the pre-migration / unbound-write scope: it is
// counted only when exactly one connection is enabled, where it can
// only belong to that gateway (the spec S2 single-connection
// exception). With two or more enabled connections an '' row is
// ambiguous and is excluded from every pair's report.
function includeLegacyScope(): boolean {
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM gowa_connections WHERE enabled = 1`,
  ).get() as {n: number} | undefined;
  return Number(row?.n ?? 0) === 1;
}

export function getAccountRatingRows(deviceId: string, connectionId = '') {
  const legacy = includeLegacyScope() ? 1 : 0;
  const summary = db.prepare(
    `SELECT COUNT(score) AS count, AVG(score) AS average
     FROM chat_close_ratings
     WHERE (connection_id = ? OR (? = 1 AND connection_id = '')) AND device_id = ? AND status = 'rated'`,
  ).get(connectionId, legacy, deviceId) as {count: number; average: number | null};

  const recent = db.prepare(
    `SELECT r.closed_event_id AS id,
            r.score,
            r.rated_at,
            r.chat_jid,
            r.rated_user_id AS user_id,
            COALESCE(u.display_name, NULLIF(r.rated_user_name, ''), '') AS user_name
     FROM chat_close_ratings r
     LEFT JOIN users u ON u.id = r.rated_user_id
     WHERE (r.connection_id = ? OR (? = 1 AND r.connection_id = '')) AND r.device_id = ? AND r.status = 'rated'
     ORDER BY r.rated_at DESC, r.closed_event_id DESC LIMIT 10`,
  ).all(connectionId, legacy, deviceId) as {
    id: number;
    score: number;
    rated_at: string;
    chat_jid: string;
    user_id: number | null;
    user_name: string;
  }[];

  const byUser = db.prepare(
    `SELECT r.rated_user_id AS user_id,
            COALESCE(u.display_name, NULLIF(r.rated_user_name, ''), '') AS user_name,
            COUNT(r.score) AS count,
            AVG(r.score) AS average
     FROM chat_close_ratings r
     LEFT JOIN users u ON u.id = r.rated_user_id
     WHERE (r.connection_id = ? OR (? = 1 AND r.connection_id = '')) AND r.device_id = ? AND r.status = 'rated'
     GROUP BY r.rated_user_id, user_name
     ORDER BY count DESC, average DESC`,
  ).all(connectionId, legacy, deviceId) as {
    user_id: number | null;
    user_name: string;
    count: number;
    average: number;
  }[];

  return {summary, recent, byUser};
}

/** Review re-check 1 — distinct real connections owning rated rows for a device (migration owners). */
export function listRatingConnectionIds(deviceId: string): string[] {
  return db.prepare(
    `SELECT DISTINCT connection_id FROM chat_close_ratings
     WHERE device_id = ? AND connection_id <> '' ORDER BY connection_id`,
  ).all(deviceId).map((row) => String((row as {connection_id: string}).connection_id));
}

export function listUsersCloseRatingSummaries(): Array<{
  user_id: number;
  count: number;
  average: number | null;
}> {
  return db.prepare(
    `SELECT rated_user_id AS user_id,
            COUNT(score) AS count,
            AVG(score) AS average
     FROM chat_close_ratings
     WHERE status = 'rated' AND rated_user_id IS NOT NULL
     GROUP BY rated_user_id`,
  ).all() as Array<{user_id: number; count: number; average: number | null}>;
}

export function getUserRatingRows(userId: number) {
  const summary = db.prepare(
    `SELECT COUNT(score) AS count, AVG(score) AS average
     FROM chat_close_ratings
     WHERE rated_user_id = ? AND status = 'rated'`,
  ).get(userId) as {count: number; average: number | null};

  const recentRows = db.prepare(
    `SELECT closed_event_id AS id, score, rated_at, device_id, chat_jid
     FROM chat_close_ratings
     WHERE rated_user_id = ? AND status = 'rated'
     ORDER BY rated_at DESC, closed_event_id DESC LIMIT 20`,
  ).all(userId) as Array<{
    id: number;
    score: number;
    rated_at: string;
    device_id: string;
    chat_jid: string;
  }>;

  const byAccountRows = db.prepare(
    `SELECT device_id, COUNT(score) AS count, AVG(score) AS average
     FROM chat_close_ratings
     WHERE rated_user_id = ? AND status = 'rated'
     GROUP BY device_id
     ORDER BY count DESC, average DESC`,
  ).all(userId) as Array<{device_id: string; count: number; average: number}>;

  return {summary, recentRows, byAccountRows};
}

export function expireChatCloseRatings(deviceId: string, chatJid: string, connectionId = ''): void {
  db.prepare(
    `UPDATE chat_close_ratings SET status = 'expired'
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND status IN ('queued', 'sending', 'pending')`,
  ).run(connectionId, deviceId, chatJid);
}

export function insertQueuedRating(
  deviceId: string,
  chatJid: string,
  closedEventId: number,
  expiresAt: number,
  attribution?: {
    ratedUserId?: number | null;
    ratedUserName?: string;
    closedByUserId?: number | null;
  },
  connectionId = '',
): void {
  db.prepare(
    `INSERT INTO chat_close_ratings (
       closed_event_id, connection_id, device_id, chat_jid,
       rated_user_id, rated_user_name, closed_by_user_id,
       status, expires_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
  ).run(
    closedEventId,
    connectionId,
    deviceId,
    chatJid,
    attribution?.ratedUserId ?? null,
    (attribution?.ratedUserName ?? '').trim(),
    attribution?.closedByUserId ?? null,
    expiresAt,
  );
}

export function claimQueuedRating(closedEventId: number, nowMs: number): RatingTarget | undefined {
  return db.prepare(
    `UPDATE chat_close_ratings SET status = 'sending'
     WHERE closed_event_id = ? AND status = 'queued' AND expires_at > ? AND next_retry_at <= ?
       AND EXISTS (
         SELECT 1 FROM chat_assignments a WHERE a.connection_id = chat_close_ratings.connection_id
           AND a.device_id = chat_close_ratings.device_id
           AND a.chat_jid = chat_close_ratings.chat_jid AND a.status = 'closed'
       )
     RETURNING connection_id, device_id, chat_jid`,
  ).get(closedEventId, nowMs, nowMs) as RatingTarget | undefined;
}

// Task 4.10 (R13, decision ل) — retry backoff for a failed prompt:
// 1m, 5m, 15m, 1h, then hourly until 24h total, then terminal.
// Delays are indexed by the failure number (0-based): the delay AFTER
// failure N+1 is RATING_RETRY_DELAYS_MS[min(N, 3)] — the 4th delay
// (1h) repeats hourly. ratingRetryExhausted(retryCount) is true once
// the delays already spent reach the 24h window: 1m+5m+15m+1h, then
// hourly — 26 retries stay under 24h, the 27th crosses it.
export const RATING_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
export const RATING_RETRY_WINDOW_MS = 24 * 60 * 60_000;

export function ratingRetryDelayMs(retryIndex: number): number {
  return RATING_RETRY_DELAYS_MS[Math.min(Math.max(retryIndex, 0), RATING_RETRY_DELAYS_MS.length - 1)] as number;
}

export function ratingRetryExhausted(retryCount: number): boolean {
  let spentMs = 0;
  for (let i = 0; i < retryCount; i++) spentMs += ratingRetryDelayMs(i);
  return spentMs >= RATING_RETRY_WINDOW_MS;
}

/**
 * Task 4.10 (R13): a failed prompt is REQUEUED, not terminal — the
 * row goes back to 'queued' with retry_count + 1 and next_retry_at =
 * now + backoff, so the periodic resume tick retries it when due.
 * Only after 24h of retries does the row become terminal 'failed',
 * and the log says it needs intervention — never a silent delete,
 * never a silent drop. Returns what happened to the row, or undefined
 * when the row was not in 'sending' (someone else already handled it).
 */
export function failRatingPrompt(closedEventId: number, nowMs: number = Date.now()): 'retried' | 'failed' | undefined {
  const row = db.prepare(
    'SELECT retry_count FROM chat_close_ratings WHERE closed_event_id = ? AND status = \'sending\'',
  ).get(closedEventId) as {retry_count: number} | undefined;
  if (!row) return undefined;
  const retryCount = row.retry_count + 1;
  if (ratingRetryExhausted(retryCount)) {
    db.prepare(
      `UPDATE chat_close_ratings SET status = 'failed', retry_count = ?, next_retry_at = 0
       WHERE closed_event_id = ? AND status = 'sending'`,
    ).run(retryCount, closedEventId);
    console.error(
      `[close-rating] rating prompt for closed event ${closedEventId} needs intervention — gateway send failed ${retryCount} times over 24h of retries; the row stays 'failed' for manual follow-up`,
    );
    return 'failed';
  }
  const nextRetryAt = nowMs + ratingRetryDelayMs(retryCount - 1);
  db.prepare(
    `UPDATE chat_close_ratings SET status = 'queued', retry_count = ?, next_retry_at = ?
     WHERE closed_event_id = ? AND status = 'sending'`,
  ).run(retryCount, nextRetryAt, closedEventId);
  return 'retried';
}

export function markRatingPromptSent(closedEventId: number, messageId: string, sentAt: number, expiresAt: number): void {
  db.prepare(
    `UPDATE chat_close_ratings
     SET status = 'pending', prompt_message_id = ?, sent_at = ?, expires_at = ?,
         retry_count = 0, next_retry_at = 0
     WHERE closed_event_id = ? AND status = 'sending'`,
  ).run(messageId, sentAt, expiresAt, closedEventId);
}

export function listQueuedRatingEvents(nowMs: number): {closed_event_id: number}[] {
  return db.prepare(
    `SELECT closed_event_id FROM chat_close_ratings
     WHERE status = 'queued' AND expires_at > ? AND next_retry_at <= ? ORDER BY closed_event_id`,
  ).all(nowMs, nowMs) as {closed_event_id: number}[];
}

export function hasPendingChatCloseRating(chatJid: string, deviceId?: string, connectionId?: string): boolean {
  // Stage 6 (F3): a given connection matches that scope OR the
  // pre-migration '' scope (a rating queued before the connection was
  // known must still be found); null still means any connection.
  return Boolean(db.prepare(
    `SELECT 1 FROM chat_close_ratings r
     JOIN chat_assignments a ON a.connection_id = r.connection_id AND a.device_id = r.device_id AND a.chat_jid = r.chat_jid
     WHERE r.chat_jid = ? AND r.status = 'pending' AND r.expires_at > ?
       AND a.status = 'closed' AND (? IS NULL OR r.device_id = ?) AND (? IS NULL OR r.connection_id = ? OR r.connection_id = '') LIMIT 1`,
  ).get(chatJid, Date.now(), deviceId ?? null, deviceId ?? null, connectionId ?? null, connectionId ?? null));
}

export function hasRecordedRatingReply(deviceId: string, chatJid: string, messageId: string, connectionId = ''): boolean {
  // Stage 6 (F1): exact scope first, then the pre-migration '' scope.
  const row = db.prepare(
    `SELECT 1 FROM chat_close_ratings WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND reply_message_id = ?`,
  ).get(connectionId, deviceId, chatJid, messageId);
  if (row || !connectionId) return Boolean(row);
  return Boolean(db.prepare(
    `SELECT 1 FROM chat_close_ratings WHERE connection_id = '' AND device_id = ? AND chat_jid = ? AND reply_message_id = ?`,
  ).get(deviceId, chatJid, messageId));
}

export function recordPendingRating(options: {
  score: number;
  messageId: string;
  deviceId: string;
  chatJid: string;
  now: number;
  timestampMs: number;
  quote: string | null;
  connectionId?: string;
}): boolean {
  const {score, messageId, deviceId, chatJid, now, timestampMs, quote} = options;
  const connectionId = options.connectionId ?? '';
  // Stage 6 (F1): record against the pending row's own scope — the exact
  // connection first, then the pre-migration '' scope (a rating queued
  // before its connection was known must still be recordable).
  const update = db.prepare(
    `UPDATE chat_close_ratings
     SET status = 'rated', score = ?, reply_message_id = ?, rated_at = ?
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
       AND status = 'pending' AND expires_at > ?
       AND sent_at - (sent_at % 1000) <= ? AND ? <= expires_at
       AND EXISTS (
         SELECT 1 FROM chat_assignments a WHERE a.connection_id = chat_close_ratings.connection_id
           AND a.device_id = chat_close_ratings.device_id
           AND a.chat_jid = chat_close_ratings.chat_jid AND a.status = 'closed'
       )
       AND (? IS NULL OR prompt_message_id = ?)`,
  );
  const runFor = (scope: string): number =>
    Number(update.run(
      score, messageId, new Date(now).toISOString(),
      scope, deviceId, chatJid, now, timestampMs, timestampMs,
      quote, quote,
    ).changes);
  if (runFor(connectionId) > 0) return true;
  if (connectionId) return runFor('') > 0;
  return false;
}
