/**
 * Per-user chat preferences (mute / favourite).
 *
 * Split from `server/db/chat-states-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `chat-states-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { scopedChatKey } from '../../shared/gateway-identity.ts';
import { db, queryAll } from './connection.ts';
import { normalizeScopedDeviceRefs, scopedDevicePairParams, type ScopedDeviceRef } from './scoped-read.ts';

import { getChatDeviceStatesMap } from './chat-device-states.ts';

export interface UserChatPreference {
  is_favourite: boolean;
  muted_until_ms: number;
}

export type MuteDuration = '8h' | '1w' | 'always' | 'unmute';

export function computeMutedUntilMs(duration: MuteDuration, nowMs = Date.now()): number {
  if (duration === 'unmute') return 0;
  if (duration === 'always') return -1;
  if (duration === '8h') return nowMs + 8 * 60 * 60 * 1000;
  return nowMs + 7 * 24 * 60 * 60 * 1000;
}

export function normalizeActiveMutedUntil(rawMutedUntilMs: number, nowMs = Date.now()): number {
  if (rawMutedUntilMs === -1) return -1;
  if (rawMutedUntilMs > nowMs) return rawMutedUntilMs;
  return 0;
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — SQL and keys
 * unchanged) or scoped (connection, device) pairs (scoped keys, exact
 * row wins, '' row fills requested connections without an exact row —
 * see getChatDeviceStatesMap above).
 */
export function getUserChatPreferencesMap(
  userId: number,
  deviceIds: string[] | ScopedDeviceRef[],
  nowMs = Date.now(),
): Map<string, UserChatPreference> {
  const out = new Map<string, UserChatPreference>();
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return out;

  if (!scoped) {
    const cleanIds = pairs.map((p) => p.deviceId);
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = queryAll<{
      connection_id: string;
      device_id: string;
      chat_jid: string;
      is_favourite: number;
      muted_until_ms: number;
    }>(
      `SELECT connection_id, device_id, chat_jid, is_favourite, muted_until_ms
       FROM user_chat_preferences
       WHERE user_id = ? AND device_id IN (${placeholders})`,
      userId,
      ...cleanIds,
    );
    // Bare device ids: rows are keyed by their OWN scoped triple (see
    // lifecycle-repo.getChatLifecycleMap) — never by the bare pair.
    for (const row of rows) {
      out.set(scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid), {
        is_favourite: row.is_favourite === 1,
        muted_until_ms: normalizeActiveMutedUntil(Number(row.muted_until_ms) || 0, nowMs),
      });
    }
    return out;
  }

  const triple = scopedDevicePairParams(pairs);
  if (!triple) return out;
  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    is_favourite: number;
    muted_until_ms: number;
  }>(
    `SELECT connection_id, device_id, chat_jid, is_favourite, muted_until_ms
     FROM user_chat_preferences
     WHERE user_id = ? AND (connection_id, device_id) IN (${triple.placeholders})`,
    userId,
    ...triple.params,
  );
  const hydrate = (row: {
    is_favourite: number;
    muted_until_ms: number;
  }): UserChatPreference => ({
    is_favourite: row.is_favourite === 1,
    muted_until_ms: normalizeActiveMutedUntil(Number(row.muted_until_ms) || 0, nowMs),
  });
  for (const row of rows) {
    if (!row.connection_id) continue;
    out.set(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), hydrate(row));
  }
  for (const row of rows) {
    if (row.connection_id) continue;
    for (const pair of pairs) {
      if (pair.deviceId !== row.device_id) continue;
      const key = scopedChatKey(pair.connectionId, row.device_id, row.chat_jid);
      if (!out.has(key)) out.set(key, hydrate(row));
    }
  }
  return out;
}

// Phase 1 (multi-gateway): muted keys are scoped by the row's own
// connection_id, so the same (device, chat) muted on two connections
// yields two distinct keys (the frontend looks them up the same way).
export function getUserMutedChatKeys(userId: number, nowMs = Date.now()): string[] {
  const rows = queryAll<{connection_id: string; device_id: string; chat_jid: string}>(
    `SELECT connection_id, device_id, chat_jid
     FROM user_chat_preferences
     WHERE user_id = ? AND (muted_until_ms = -1 OR muted_until_ms > ?)`,
    userId,
    nowMs,
  );
  return rows.map((r) => scopedChatKey(r.connection_id, r.device_id, r.chat_jid));
}

export function setUserChatMute(
  userId: number,
  deviceId: string,
  chatJid: string,
  duration: MuteDuration,
  nowMs = Date.now(),
  connectionId = '',
): number {
  const mutedUntilMs = computeMutedUntilMs(duration, nowMs);
  db.prepare(`
    INSERT INTO user_chat_preferences (connection_id, user_id, device_id, chat_jid, muted_until_ms, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, user_id, device_id, chat_jid) DO UPDATE SET
      muted_until_ms = excluded.muted_until_ms,
      updated_at = excluded.updated_at
  `).run(connectionId, userId, deviceId, chatJid, mutedUntilMs, nowMs);
  return mutedUntilMs;
}

export function setUserChatFavourite(
  userId: number,
  deviceId: string,
  chatJid: string,
  favourite: boolean,
  nowMs = Date.now(),
  connectionId = '',
): boolean {
  db.prepare(`
    INSERT INTO user_chat_preferences (connection_id, user_id, device_id, chat_jid, is_favourite, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, user_id, device_id, chat_jid) DO UPDATE SET
      is_favourite = excluded.is_favourite,
      updated_at = excluded.updated_at
  `).run(connectionId, userId, deviceId, chatJid, favourite ? 1 : 0, nowMs);
  return favourite;
}
