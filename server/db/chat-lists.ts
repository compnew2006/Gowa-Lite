/**
 * User chat lists and memberships.
 *
 * Split from `server/db/chat-states-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `chat-states-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { GowaError } from '../errors.ts';
import { scopedChatKey } from '../../shared/gateway-identity.ts';
import { db, queryAll, queryOne, withImmediateTransaction } from './connection.ts';
import { normalizeScopedDeviceRefs, scopedDevicePairParams, type ScopedDeviceRef } from './scoped-read.ts';

import { getChatDeviceStatesMap } from './chat-device-states.ts';

export interface ChatListSummary {
  id: number;
  name: string;
  chat_count: number;
  created_at: string;
  updated_at: string;
}

export function listChatListsForUser(userId: number): ChatListSummary[] {
  return queryAll<ChatListSummary>(
    `SELECT l.id,
            l.name,
            COUNT(i.chat_jid) AS chat_count,
            l.created_at,
            l.updated_at
     FROM chat_lists l
     LEFT JOIN chat_list_items i ON i.list_id = l.id
     WHERE l.user_id = ?
     GROUP BY l.id
     ORDER BY l.id ASC`,
    userId,
  ).map((r) => ({
    ...r,
    chat_count: Number(r.chat_count) || 0,
  }));
}

export function createChatListForUser(userId: number, rawName: string): ChatListSummary {
  const name = rawName.trim();
  if (!name) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'اسم القائمة مطلوب');
  }
  const existing = queryOne<{id: number}>(
    'SELECT id FROM chat_lists WHERE user_id = ? AND name = ? COLLATE NOCASE',
    userId,
    name,
  );
  if (existing) {
    throw new GowaError(409, 'DUPLICATE_LIST_NAME', 'توجد قائمة بهذا الاسم بالفعل');
  }
  const countRow = queryOne<{total: number}>(
    'SELECT COUNT(*) AS total FROM chat_lists WHERE user_id = ?',
    userId,
  );
  if ((countRow?.total ?? 0) >= 50) {
    throw new GowaError(400, 'LIST_LIMIT_REACHED', 'تم الوصول للحد الأقصى لعدد القوائم (50)');
  }

  const nowIso = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO chat_lists (user_id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(userId, name, nowIso, nowIso);
  return {
    id: Number(info.lastInsertRowid),
    name,
    chat_count: 0,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export function deleteChatListForUser(userId: number, listId: number): boolean {
  const info = db
    .prepare('DELETE FROM chat_lists WHERE id = ? AND user_id = ?')
    .run(listId, userId);
  return info.changes > 0;
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — SQL and keys
 * unchanged) or scoped (connection, device) pairs (scoped keys, exact
 * row wins, '' row fills requested connections without an exact row —
 * see getChatDeviceStatesMap above).
 */
export function getUserChatListMemberships(
  userId: number,
  deviceIds: string[] | ScopedDeviceRef[],
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return out;

  if (!scoped) {
    const cleanIds = pairs.map((p) => p.deviceId);
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = queryAll<{connection_id: string; list_id: number; device_id: string; chat_jid: string}>(
      `SELECT i.connection_id, i.list_id, i.device_id, i.chat_jid
       FROM chat_list_items i
       INNER JOIN chat_lists l ON l.id = i.list_id
       WHERE l.user_id = ? AND i.device_id IN (${placeholders})
       ORDER BY i.list_id ASC`,
      userId,
      ...cleanIds,
    );
    // Bare device ids: rows are keyed by their OWN scoped triple (see
    // lifecycle-repo.getChatLifecycleMap) — never by the bare pair.
    for (const row of rows) {
      const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
      const existing = out.get(key);
      if (existing) existing.push(row.list_id);
      else out.set(key, [row.list_id]);
    }
    return out;
  }

  const triple = scopedDevicePairParams(pairs);
  if (!triple) return out;
  const rows = queryAll<{connection_id: string; list_id: number; device_id: string; chat_jid: string}>(
    `SELECT i.connection_id, i.list_id, i.device_id, i.chat_jid
     FROM chat_list_items i
     INNER JOIN chat_lists l ON l.id = i.list_id
     WHERE l.user_id = ? AND (i.connection_id, i.device_id) IN (${triple.placeholders})
     ORDER BY i.list_id ASC`,
    userId,
    ...triple.params,
  );
  const add = (key: string, listId: number): void => {
    const existing = out.get(key);
    if (existing) {
      if (!existing.includes(listId)) existing.push(listId);
    } else {
      out.set(key, [listId]);
    }
  };
  for (const row of rows) {
    if (!row.connection_id) continue;
    add(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row.list_id);
  }
  for (const row of rows) {
    if (row.connection_id) continue;
    for (const pair of pairs) {
      if (pair.deviceId !== row.device_id) continue;
      add(scopedChatKey(pair.connectionId, row.device_id, row.chat_jid), row.list_id);
    }
  }
  return out;
}

export function setChatListMembership(
  userId: number,
  deviceId: string,
  chatJid: string,
  listIds: number[],
  // Task 0.3 (X1): no '' default — the caller must pass the resolved
  // write connection so a list assignment can never stamp '' again.
  connectionId: string,
): number[] {
  const uniqueIds = Array.from(new Set(listIds.filter((id) => Number.isInteger(id) && id > 0)));
  const ownedRows = queryAll<{id: number}>('SELECT id FROM chat_lists WHERE user_id = ?', userId);
  const ownedSet = new Set(ownedRows.map((r) => r.id));

  for (const id of uniqueIds) {
    if (!ownedSet.has(id)) {
      throw new GowaError(404, 'LIST_NOT_FOUND', 'إحدى القوائم المحددة غير موجودة');
    }
  }

  const nowMs = Date.now();
  return withImmediateTransaction(() => {
    db.prepare(
      `DELETE FROM chat_list_items
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
         AND list_id IN (SELECT id FROM chat_lists WHERE user_id = ?)`,
    ).run(connectionId, deviceId, chatJid, userId);

    const insertStmt = db.prepare(
      `INSERT INTO chat_list_items (connection_id, list_id, device_id, chat_jid, added_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const id of uniqueIds) {
      insertStmt.run(connectionId, id, deviceId, chatJid, nowMs);
    }
    return uniqueIds;
  });
}
