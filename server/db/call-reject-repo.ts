import {db} from './connection.ts';

/** Review re-check 1 — '' rows (pre-migration / unbound writes) are listed only when exactly one connection is enabled (see close-rating-repo.ts). */
function includeLegacyScope(): boolean {
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM gowa_connections WHERE enabled = 1`,
  ).get() as {n: number} | undefined;
  return Number(row?.n ?? 0) === 1;
}

export type CallRejectStatus = 'pending' | 'rejected' | 'already_rejected' | 'failed';
export type CallReplyStatus = 'pending' | 'sent' | 'failed' | 'no_message' | 'skipped';

export interface CallAutoRejectLogEntry {
  device_id: string;
  call_id: string;
  caller_jid: string;
  caller_name: string;
  reject_status: CallRejectStatus;
  reply_status: CallReplyStatus;
  reply_message: string;
  created_at: string;
}

export function listRecentCallRejections(deviceId: string, connectionId = ''): CallAutoRejectLogEntry[] {
  const legacy = includeLegacyScope() ? 1 : 0;
  const rows = db
    .prepare(
      `SELECT device_id, call_id, caller_jid, caller_name, reject_status, reply_status, reply_message, created_at
       FROM call_auto_reject_logs
       WHERE (connection_id = ? OR (? = 1 AND connection_id = '')) AND device_id = ?
       ORDER BY created_at_ms DESC
       LIMIT 15`,
    )
    .all(connectionId, legacy, deviceId);

  return rows.map((row) => ({
    device_id: String(row.device_id ?? ''),
    call_id: String(row.call_id ?? ''),
    caller_jid: String(row.caller_jid ?? ''),
    caller_name: String(row.caller_name ?? ''),
    reject_status: String(row.reject_status ?? 'pending') as CallRejectStatus,
    reply_status: String(row.reply_status ?? 'pending') as CallReplyStatus,
    reply_message: String(row.reply_message ?? ''),
    created_at: String(row.created_at ?? ''),
  }));

}

/** Review re-check 1 — distinct real connections owning reject-log rows for a device (migration owners). */
export function listCallRejectConnectionIds(deviceId: string): string[] {
  return db.prepare(
    `SELECT DISTINCT connection_id FROM call_auto_reject_logs
     WHERE device_id = ? AND connection_id <> '' ORDER BY connection_id`,
  ).all(deviceId).map((row) => String((row as {connection_id: string}).connection_id));
}

export function beginCallRejection(
  deviceId: string,
  details: {callId: string; callerJid: string; callerName: string},
  createdAt: string,
  nowMs: number,
  connectionId = '',
): boolean {
  const insertResult = db
    .prepare(
      `INSERT OR IGNORE INTO call_auto_reject_logs (
         connection_id, device_id, call_id, caller_jid, caller_name,
         reject_status, reply_status, reply_message,
         created_at, created_at_ms
       )
       VALUES (?, ?, ?, ?, ?, 'pending', 'pending', '', ?, ?)`,
    )
    .run(connectionId, deviceId, details.callId, details.callerJid, details.callerName, createdAt, nowMs);

  return insertResult.changes > 0;
}

export function completeCallRejection(entry: CallAutoRejectLogEntry, connectionId = ''): void {
  db.prepare(
    `UPDATE call_auto_reject_logs
     SET reject_status = ?, reply_status = ?, reply_message = ?
     WHERE connection_id = ? AND device_id = ? AND call_id = ?`,
  ).run(entry.reject_status, entry.reply_status, entry.reply_message, connectionId, entry.device_id, entry.call_id);
}
