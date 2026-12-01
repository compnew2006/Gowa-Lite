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
  // Stage 6 (F1): the connection the inbound message arrived on — the
  // fire path sends, caches and logs under this scope.
  connection_id: string;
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

export function getBusinessHoursSettings(deviceId: string, connectionId = ''): BusinessHoursSettings {
  // Stage 6 (F1): exact scope first, then the pre-migration '' scope —
  // settings are still written '' by the settings route (single-gateway
  // admin config), and the fire path must find them from the real
  // connection too.
  const read = (scope: string): SettingsRow | undefined =>
    queryOne<SettingsRow>(
      `SELECT device_id, enabled, utc_offset_min, away_messages, min_delay_min, max_delay_min
       FROM device_business_settings WHERE connection_id = ? AND device_id = ?`,
      scope,
      deviceId,
    );
  const exactRow = read(connectionId);
  const row = exactRow ?? (connectionId ? read('') : undefined);
  if (!row) return defaultBusinessHoursSettings(deviceId);
  // The windows live under the SAME scope the settings row was found in —
  // reading them under the requested connection when the row came from ''
  // would return an empty list (broken config reads as inside hours).
  const effectiveScope = exactRow ? connectionId : '';
  const windows = queryAll<WindowRow>(
    `SELECT id, days, start_time, end_time FROM business_hour_windows
     WHERE connection_id = ? AND device_id = ? ORDER BY id ASC`,
    effectiveScope,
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

/**
 * Task 3.8 (D11) + review fix (phase 3, re-review): collapse duplicate
 * business-hour windows to one row per
 * (connection_id, device_id, canonical days, start_time, end_time),
 * keeping the lowest id. The grouping key uses CANONICAL days
 * (sorted): grouping by the raw `days` text treated [1,2] and [2,1]
 * as two different windows, so both survived. The survivor is also
 * rewritten to canonical form — without that, the UNIQUE index
 * (which keys on the raw text) would still admit a later [1,2] insert
 * next to a surviving [2,1] row. Canonicalising in JS: sorting a JSON
 * array inside SQL is impractical. A row whose days do not parse as a
 * JSON array is grouped by its raw text and left untouched.
 *
 * Two callers, one rule: the boot dedup in bootstrapSchema (which
 * guards on the connection_id column — a genuinely legacy table has
 * none yet) and migrateCategoryB, which must dedup AFTER stamping the
 * connection_id and BEFORE creating the UNIQUE index — otherwise a
 * legacy DB with duplicate windows fails the whole phase-0 migration
 * (CREATE UNIQUE INDEX throws) and the server refuses to boot. The
 * caller creates the index; this helper only dedups and reports what
 * it removed, so the migration's row-count verification can allow
 * exactly that many fewer rows.
 */
export function deduplicateBusinessHourWindows(): {removed: number; rewritten: number} {
  const windowRows = queryAll<{
    id: number;
    connection_id: string;
    device_id: string;
    days: string;
    start_time: string;
    end_time: string;
  }>(
    'SELECT id, connection_id, device_id, days, start_time, end_time FROM business_hour_windows ORDER BY id ASC',
  );
  const seenCanonicalKeys = new Set<string>();
  const duplicateIds: number[] = [];
  const rewriteDays = new Map<number, string>();
  for (const row of windowRows) {
    let canonicalDays: string | null = null;
    try {
      const parsed: unknown = JSON.parse(row.days);
      if (Array.isArray(parsed)) {
        const days = parsed.map((d) => Number(d)).filter((n) => Number.isFinite(n));
        canonicalDays = JSON.stringify([...days].sort((a, b) => a - b));
      }
    } catch {
      canonicalDays = null;
    }
    const key = [
      row.connection_id,
      row.device_id,
      canonicalDays ?? `raw:${row.days}`,
      row.start_time,
      row.end_time,
    ].join('|');
    if (seenCanonicalKeys.has(key)) {
      duplicateIds.push(row.id);
    } else {
      seenCanonicalKeys.add(key);
      if (canonicalDays !== null && row.days !== canonicalDays) {
        rewriteDays.set(row.id, canonicalDays);
      }
    }
  }
  if (duplicateIds.length > 0) {
    const placeholders = duplicateIds.map(() => '?').join(', ');
    db.prepare(`DELETE FROM business_hour_windows WHERE id IN (${placeholders})`).run(...duplicateIds);
  }
  if (rewriteDays.size > 0) {
    const rewriteStmt = db.prepare('UPDATE business_hour_windows SET days = ? WHERE id = ?');
    for (const [id, days] of rewriteDays) {
      rewriteStmt.run(days, id);
    }
  }
  return {removed: duplicateIds.length, rewritten: rewriteDays.size};
}

export function upsertBusinessHoursSettings(
  deviceId: string,
  input: BusinessHoursSettingsInput,
  connectionId = '',
): BusinessHoursSettings {
  const nowIso = new Date().toISOString();
  withImmediateTransaction(() => {
    db.prepare(
      `INSERT INTO device_business_settings
         (connection_id, device_id, enabled, utc_offset_min, away_messages, min_delay_min, max_delay_min, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(connection_id, device_id) DO UPDATE SET
         enabled = excluded.enabled,
         utc_offset_min = excluded.utc_offset_min,
         away_messages = excluded.away_messages,
         min_delay_min = excluded.min_delay_min,
         max_delay_min = excluded.max_delay_min,
         updated_at = excluded.updated_at`,
    ).run(
      connectionId,
      deviceId,
      input.enabled ? 1 : 0,
      input.utc_offset_min,
      JSON.stringify(input.away_messages),
      input.min_delay_min,
      input.max_delay_min,
      nowIso,
    );
    db.prepare('DELETE FROM business_hour_windows WHERE connection_id = ? AND device_id = ?').run(connectionId, deviceId);
    const insertWindow = db.prepare(
      `INSERT INTO business_hour_windows (connection_id, device_id, days, start_time, end_time)
       VALUES (?, ?, ?, ?, ?)`,
    );
    // Task 3.8 (D11): dedup before inserting. The days are canonicalised
    // (sorted) so [2,1] and [1,2] are the same window, and an exact
    // duplicate is skipped. Zod already rejects duplicates at the API;
    // this is the repo-level defense in depth, and the UNIQUE index in
    // bootstrapSchema is the last line.
    const seenWindows = new Set<string>();
    for (const window of input.windows) {
      const days = JSON.stringify([...window.days].sort((a, b) => a - b));
      const key = `${days}|${window.start_time}|${window.end_time}`;
      if (seenWindows.has(key)) continue;
      seenWindows.add(key);
      insertWindow.run(connectionId, deviceId, days, window.start_time, window.end_time);
    }
  });
  return getBusinessHoursSettings(deviceId, connectionId);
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
  connectionId = '',
): PendingAwayReply | null {
  return withImmediateTransaction(() => {
    const log = queryOne<{last_sent_at: number}>(
      'SELECT last_sent_at FROM away_reply_log WHERE connection_id = ? AND device_id = ? AND jid = ?',
      connectionId,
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
      'SELECT id FROM pending_away_replies WHERE connection_id = ? AND device_id = ? AND jid = ? LIMIT 1',
      connectionId,
      deviceId,
      jid,
    );
    if (existing) return null;
    const info = db
      .prepare(
        `INSERT INTO pending_away_replies (connection_id, device_id, jid, scheduled_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(connectionId, deviceId, jid, scheduledAtMs, nowMs);
    db.prepare(
      `INSERT INTO away_reply_log (connection_id, device_id, jid, last_sent_at, last_variant_idx)
       VALUES (?, ?, ?, ?, -1)
       ON CONFLICT(connection_id, device_id, jid) DO UPDATE SET last_sent_at = excluded.last_sent_at`,
    ).run(connectionId, deviceId, jid, nowMs);
    return {
      id: Number(info.lastInsertRowid),
      connection_id: connectionId,
      device_id: deviceId,
      jid,
      scheduled_at: scheduledAtMs,
      created_at: nowMs,
    };
  });
}

export function listPendingAwayReplies(): PendingAwayReply[] {
  return queryAll<PendingAwayReply>(
    `SELECT id, connection_id, device_id, jid, scheduled_at, created_at
     FROM pending_away_replies ORDER BY scheduled_at ASC`,
  );
}

export function getPendingAwayReply(id: number): PendingAwayReply | undefined {
  return queryOne<PendingAwayReply>(
    `SELECT id, connection_id, device_id, jid, scheduled_at, created_at
     FROM pending_away_replies WHERE id = ?`,
    id,
  );
}

export function deletePendingAwayReply(id: number): boolean {
  return db.prepare('DELETE FROM pending_away_replies WHERE id = ?').run(id).changes > 0;
}

export function getAwayReplyLog(deviceId: string, jid: string, connectionId = ''): AwayReplyLogEntry | undefined {
  return queryOne<AwayReplyLogEntry>(
    `SELECT device_id, jid, last_sent_at, last_variant_idx
     FROM away_reply_log WHERE connection_id = ? AND device_id = ? AND jid = ?`,
    connectionId,
    deviceId,
    jid,
  );
}

export function updateAwayReplyLog(
  deviceId: string,
  jid: string,
  patch: {lastSentAtMs?: number; lastVariantIdx?: number},
  connectionId = '',
): void {
  const existing = getAwayReplyLog(deviceId, jid, connectionId);
  const nextSentAt = patch.lastSentAtMs ?? existing?.last_sent_at ?? Date.now();
  const nextVariant = patch.lastVariantIdx ?? existing?.last_variant_idx ?? -1;
  db.prepare(
    `INSERT INTO away_reply_log (connection_id, device_id, jid, last_sent_at, last_variant_idx)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(connection_id, device_id, jid) DO UPDATE SET
       last_sent_at = excluded.last_sent_at,
       last_variant_idx = excluded.last_variant_idx`,
  ).run(connectionId, deviceId, jid, nextSentAt, nextVariant);
}

/** True when an outgoing (agent or system) message was cached after `sinceMs`. */
export function hasAgentRepliedSince(deviceId: string, jid: string, sinceMs: number, connectionId = ''): boolean {
  const row = queryOne<{found: number}>(
    `SELECT 1 AS found FROM cached_messages
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND is_from_me = 1 AND timestamp_ms > ?
     LIMIT 1`,
    connectionId,
    deviceId,
    jid,
    sinceMs,
  );
  return Boolean(row);
}
