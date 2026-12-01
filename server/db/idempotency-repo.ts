import {db, withImmediateTransaction} from './connection.ts';

// Task 0.4 (R1) — send idempotency store (`sent_message_idempotency`).
//
// One row per client send press. The key is a client UUID (one per
// press); the row is claimed `pending` BEFORE the gateway call, then
// completed with the outcome. A retry with the same key replays the
// stored result instead of calling the gateway again — except a
// `failed` send, which may re-attempt, and a stale `pending` row
// (older than IDEMPOTENCY_PENDING_STALE_MS, e.g. a crashed process),
// which may be reclaimed.
//
// A `unknown` row is terminal for dedup on purpose: the gateway call
// timed out, so the message may or may not have been sent, and the
// retry must NOT resend — it replays `unknown` and the client verifies
// in the chat. A timeout cannot be told apart from a failure-after-
// execution without querying the gateway (see the plan note).

export type IdempotencyStatus = 'pending' | 'sent' | 'failed' | 'unknown';

export interface IdempotencyResult {
  message_id: string | null;
  status: string;
}

/** A stored result is replayable for 24 h after it lands. */
export const IDEMPOTENCY_RESULT_TTL_MS = 24 * 60 * 60 * 1000;

/** A `pending` row older than this had its process die mid-send. */
export const IDEMPOTENCY_PENDING_STALE_MS = 5 * 60 * 1000;

export interface IdempotencyMeta {
  userId: number;
  deviceId: string;
  chatJid: string;
  connectionId: string;
  kind: 'text' | 'forward' | 'media';
}

export type ClaimOutcome =
  | {outcome: 'claimed'}
  | {outcome: 'replay'; result: IdempotencyResult}
  | {outcome: 'in-progress'}
  | {outcome: 'conflict'};

interface IdempotencyRow {
  idempotency_key: string;
  user_id: number;
  device_id: string;
  chat_jid: string;
  connection_id: string;
  kind: string;
  status: IdempotencyStatus;
  result_json: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
}

function parseResult(row: IdempotencyRow): IdempotencyResult {
  if (row.status === 'unknown') return {message_id: null, status: 'unknown'};
  if (!row.result_json) return {message_id: null, status: row.status};
  try {
    const parsed = JSON.parse(row.result_json) as {message_id?: unknown; status?: unknown};
    return {
      message_id: typeof parsed.message_id === 'string' ? parsed.message_id : null,
      status: typeof parsed.status === 'string' ? parsed.status : row.status,
    };
  } catch {
    return {message_id: null, status: row.status};
  }
}

export function claimIdempotencyKey(
  key: string,
  meta: IdempotencyMeta,
  nowMs = Date.now(),
): ClaimOutcome {
  return withImmediateTransaction(() => {
    const row = db
      .prepare('SELECT * FROM sent_message_idempotency WHERE idempotency_key = ?')
      .get(key) as IdempotencyRow | undefined;
    if (!row) {
      db.prepare(
        `INSERT INTO sent_message_idempotency
           (idempotency_key, user_id, device_id, chat_jid, connection_id, kind,
            status, result_json, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)`,
      ).run(
        key,
        meta.userId,
        meta.deviceId,
        meta.chatJid,
        meta.connectionId,
        meta.kind,
        nowMs,
        nowMs,
        nowMs + IDEMPOTENCY_RESULT_TTL_MS,
      );
      return {outcome: 'claimed'} as const;
    }
    // The same key for a different send (another user, device, chat,
    // connection, or kind) is a client bug, not a retry: refuse instead
    // of replaying another send's result into this one. (Review fix 6:
    // the connection is part of the identity — the same key on two
    // connections is a conflict, never the other connection's result.)
    if (
      row.user_id !== meta.userId ||
      row.device_id !== meta.deviceId ||
      row.chat_jid !== meta.chatJid ||
      row.connection_id !== meta.connectionId ||
      row.kind !== meta.kind
    ) {
      return {outcome: 'conflict'} as const;
    }
    if (row.status === 'sent' && nowMs < row.expires_at) {
      return {outcome: 'replay', result: parseResult(row)} as const;
    }
    if (row.status === 'unknown' && nowMs < row.expires_at) {
      return {outcome: 'replay', result: {message_id: null, status: 'unknown'}} as const;
    }
    if (row.status === 'pending' && nowMs - row.created_at <= IDEMPOTENCY_PENDING_STALE_MS) {
      return {outcome: 'in-progress'} as const;
    }
    // Failed, expired, or stale pending: reclaim the key for a fresh
    // attempt (the old result, if any, is discarded).
    db.prepare(
      `UPDATE sent_message_idempotency
          SET status = 'pending', result_json = NULL, created_at = ?, updated_at = ?, expires_at = ?
        WHERE idempotency_key = ?`,
    ).run(nowMs, nowMs, nowMs + IDEMPOTENCY_RESULT_TTL_MS, key);
    return {outcome: 'claimed'} as const;
  });
}

export function completeIdempotencyKey(
  key: string,
  status: 'sent' | 'failed' | 'unknown',
  result?: IdempotencyResult,
  nowMs = Date.now(),
): void {
  db.prepare(
    `UPDATE sent_message_idempotency
        SET status = ?, result_json = ?, updated_at = ?, expires_at = ?
      WHERE idempotency_key = ?`,
  ).run(
    status,
    result ? JSON.stringify(result) : null,
    nowMs,
    nowMs + IDEMPOTENCY_RESULT_TTL_MS,
    key,
  );
}

/** Drop rows past their replay window (wired into the periodic cleanup in 0.5). */
export function deleteExpiredIdempotencyKeys(nowMs = Date.now()): number {
  return Number(
    db.prepare('DELETE FROM sent_message_idempotency WHERE expires_at <= ?').run(nowMs).changes,
  );
}
