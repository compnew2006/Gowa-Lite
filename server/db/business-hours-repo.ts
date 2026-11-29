import {
  BUSINESS_HOURS_COOLDOWN_MS,
  DEFAULT_AWAY_MESSAGE,
  DEFAULT_BUSINESS_WINDOWS,
  DEFAULT_MAX_DELAY_MIN,
  DEFAULT_MIN_DELAY_MIN,
  DEFAULT_UTC_OFFSET_MIN,
  type BusinessHourWindow,
} from '../../shared/business-hours.ts';
import {db, queryAll, queryOne, withImmediateTransaction} from './connection.ts';

// =========================================================================
// Business Hours + Auto-Reply (track E1)
// =========================================================================
// Per-device settings with a flexible windows list. All writes use
// parameterized SQL. Away messages are stored as a JSON array (1-4
// variants); windows are one row each so add/edit/delete is a full
// replace on PUT.

export interface BusinessWindowRow extends BusinessHourWindow {
  id: number;
}

export interface BusinessHoursSettings {
  device_id: string;
  enabled: boolean;
  utc_offset_min: number;
  away_messages: string[];
  min_delay_min: number;
  max_delay_min: number;
  windows: BusinessWindowRow[];
}

export interface BusinessHoursSettingsInput {
  enabled: boolean;
  utc_offset_min: number;
  away_messages: string[];
  min_delay_min: number;
  max_delay_min: number;
  windows: BusinessHourWindow[];
}

export interface PendingAwayReply {
  id: number;
  device_id: string;
  jid: string;
  scheduled_at: number;
  created_at: number;
}

export interface AwayReplyLogEntry {
  device_id: string;
  jid: string;
  last_sent_at: number;
  last_variant_idx: number;
}

export function defaultBusinessHoursSettings(deviceId: string): BusinessHoursSettings {
  return {
    device_id: deviceId,
    enabled: false,
    utc_offset_min: DEFAULT_UTC_OFFSET_MIN,
    away_messages: [DEFAULT_AWAY_MESSAGE],
    min_delay_min: DEFAULT_MIN_DELAY_MIN,
    max_delay_min: DEFAULT_MAX_DELAY_MIN,
    windows: DEFAULT_BUSINESS_WINDOWS.map((w, index) => ({...w, id: -(index + 1)})),
  };
}

function parseAwayMessages(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [DEFAULT_AWAY_MESSAGE];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [DEFAULT_AWAY_MESSAGE];
    const clean = parsed
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter((v) => v.length > 0)
      .slice(0, 4);
    return clean.length > 0 ? clean : [DEFAULT_AWAY_MESSAGE];
  } catch {
    return [DEFAULT_AWAY_MESSAGE];
  }
}

function parseWindowDays(raw: unknown): number[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is number => Number.isInteger(v) && v >= 0 && v <= 6);
  } catch {
    return [];
  }
}

interface SettingsRow {
  device_id: string;
  enabled: number;
  utc_offset_min: number;
  away_messages: string;
  min_delay_min: number;
  max_delay_min: number;
}

interface WindowRow {
  id: number;
  days: string;
  start_time: string;
  end_time: string;
}

function toWindowRow(row: WindowRow): BusinessWindowRow {
  return {
    id: row.id,
    days: parseWindowDays(row.days),
    start_time: row.start_time,
    end_time: row.end_time,
  };
}

export function getBusinessHoursSettings(deviceId: string): BusinessHoursSettings {
  const row = queryOne<SettingsRow>(
    `SELECT device_id, enabled, utc_offset_min, away_messages, min_delay_min, max_delay_min
     FROM device_business_settings WHERE device_id = ?`,
    deviceId,
  );
  if (!row) return defaultBusinessHoursSettings(deviceId);
  const windows = queryAll<WindowRow>(
    `SELECT id, days, start_time, end_time FROM business_hour_windows
     WHERE device_id = ? ORDER BY id ASC`,
    deviceId,
  ).map(toWindowRow);
  return {
    device_id: row.device_id,
    enabled: row.enabled === 1,
    utc_offset_min: Number.isFinite(row.utc_offset_min) ? row.utc_offset_min : DEFAULT_UTC_OFFSET_MIN,
    away_messages: parseAwayMessages(row.away_messages),
    min_delay_min: Number.isFinite(row.min_delay_min) ? row.min_delay_min : DEFAULT_MIN_DELAY_MIN,
    max_delay_min: Number.isFinite(row.max_delay_min) ? row.max_delay_min : DEFAULT_MAX_DELAY_MIN,
    windows,
  };
}

export function upsertBusinessHoursSettings(
  deviceId: string,
  input: BusinessHoursSettingsInput,
): BusinessHoursSettings {
  const nowIso = new Date().toISOString();
  withImmediateTransaction(() => {
    db.prepare(
      `INSERT INTO device_business_settings
         (device_id, enabled, utc_offset_min, away_messages, min_delay_min, max_delay_min, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         enabled = excluded.enabled,
         utc_offset_min = excluded.utc_offset_min,
         away_messages = excluded.away_messages,
         min_delay_min = excluded.min_delay_min,
         max_delay_min = excluded.max_delay_min,
         updated_at = excluded.updated_at`,
    ).run(
      deviceId,
      input.enabled ? 1 : 0,
      input.utc_offset_min,
      JSON.stringify(input.away_messages),
      input.min_delay_min,
      input.max_delay_min,
      nowIso,
    );
    db.prepare('DELETE FROM business_hour_windows WHERE device_id = ?').run(deviceId);
    const insertWindow = db.prepare(
      `INSERT INTO business_hour_windows (device_id, days, start_time, end_time)
       VALUES (?, ?, ?, ?)`,
    );
    for (const window of input.windows) {
      insertWindow.run(deviceId, JSON.stringify(window.days), window.start_time, window.end_time);
    }
  });
  return getBusinessHoursSettings(deviceId);
}

/**
 * Cooldown check + pending reservation in ONE immediate transaction, so
 * two concurrent inbound messages for the same customer can never
 * schedule two replies. Reserves the 12h cooldown at schedule time
 * (last_sent_at = nowMs) and refuses when a pending row already exists.
 * A last_sent_at in the future (clock skew) never blocks.
 */
export function claimPendingAwayReply(
  deviceId: string,
  jid: string,
  scheduledAtMs: number,
  nowMs: number,
): PendingAwayReply | null {
  return withImmediateTransaction(() => {
    const log = queryOne<{last_sent_at: number}>(
      'SELECT last_sent_at FROM away_reply_log WHERE device_id = ? AND jid = ?',
      deviceId,
      jid,
    );
    if (
      log &&
      nowMs >= log.last_sent_at &&
      nowMs - log.last_sent_at < BUSINESS_HOURS_COOLDOWN_MS
    ) {
      return null;
    }
    const existing = queryOne<{id: number}>(
      'SELECT id FROM pending_away_replies WHERE device_id = ? AND jid = ? LIMIT 1',
      deviceId,
      jid,
    );
    if (existing) return null;
    const info = db
      .prepare(
        `INSERT INTO pending_away_replies (device_id, jid, scheduled_at, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(deviceId, jid, scheduledAtMs, nowMs);
    db.prepare(
      `INSERT INTO away_reply_log (device_id, jid, last_sent_at, last_variant_idx)
       VALUES (?, ?, ?, -1)
       ON CONFLICT(device_id, jid) DO UPDATE SET last_sent_at = excluded.last_sent_at`,
    ).run(deviceId, jid, nowMs);
    return {
      id: Number(info.lastInsertRowid),
      device_id: deviceId,
      jid,
      scheduled_at: scheduledAtMs,
      created_at: nowMs,
    };
  });
}

export function listPendingAwayReplies(): PendingAwayReply[] {
  return queryAll<PendingAwayReply>(
    `SELECT id, device_id, jid, scheduled_at, created_at
     FROM pending_away_replies ORDER BY scheduled_at ASC`,
  );
}

export function getPendingAwayReply(id: number): PendingAwayReply | undefined {
  return queryOne<PendingAwayReply>(
    `SELECT id, device_id, jid, scheduled_at, created_at
     FROM pending_away_replies WHERE id = ?`,
    id,
  );
}

export function deletePendingAwayReply(id: number): boolean {
  return db.prepare('DELETE FROM pending_away_replies WHERE id = ?').run(id).changes > 0;
}

export function getAwayReplyLog(deviceId: string, jid: string): AwayReplyLogEntry | undefined {
  return queryOne<AwayReplyLogEntry>(
    `SELECT device_id, jid, last_sent_at, last_variant_idx
     FROM away_reply_log WHERE device_id = ? AND jid = ?`,
    deviceId,
    jid,
  );
}

export function updateAwayReplyLog(
  deviceId: string,
  jid: string,
  patch: {lastSentAtMs?: number; lastVariantIdx?: number},
): void {
  const existing = getAwayReplyLog(deviceId, jid);
  const nextSentAt = patch.lastSentAtMs ?? existing?.last_sent_at ?? Date.now();
  const nextVariant = patch.lastVariantIdx ?? existing?.last_variant_idx ?? -1;
  db.prepare(
    `INSERT INTO away_reply_log (device_id, jid, last_sent_at, last_variant_idx)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(device_id, jid) DO UPDATE SET
       last_sent_at = excluded.last_sent_at,
       last_variant_idx = excluded.last_variant_idx`,
  ).run(deviceId, jid, nextSentAt, nextVariant);
}

/** True when an outgoing (agent or system) message was cached after `sinceMs`. */
export function hasAgentRepliedSince(deviceId: string, jid: string, sinceMs: number): boolean {
  const row = queryOne<{found: number}>(
    `SELECT 1 AS found FROM cached_messages
     WHERE device_id = ? AND chat_jid = ? AND is_from_me = 1 AND timestamp_ms > ?
     LIMIT 1`,
    deviceId,
    jid,
    sinceMs,
  );
  return Boolean(row);
}
