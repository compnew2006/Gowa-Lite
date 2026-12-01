/**
 * Lifecycle event rows and the lifecycle-status chat list.
 *
 * Split from `server/db/lifecycle-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `lifecycle-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import { isGroupJid, isNewsletterJid, isStatusBroadcastJid } from '../../shared/whatsapp-identity.ts';
import { scopedChatKey } from '../../shared/gateway-identity.ts';
import { db, parseTimestampMs, queryAll, queryOne } from './connection.ts';
import { normalizeScopedDeviceRefs, scopedDevicePairParams, type ScopedDeviceRef } from './scoped-read.ts';

import { hydrateAssignmentRow, type AssignmentJoinRow, type ChatLifecycleEvent, type ChatLifecycleEventType, type DbLifecycleChatEntry } from './lifecycle-assignments.ts';

interface LifecycleEventRow {
  id: number;
  device_id: string;
  chat_jid: string;
  event_type: ChatLifecycleEventType;
  actor_user_id: number | null;
  actor_name: string;
  target_user_id: number | null;
  target_name: string;
  note: string;
  created_at: string;
  created_at_ms: number;
}

const LIFECYCLE_EVENT_COLUMNS = `
  id, device_id, chat_jid, event_type,
  actor_user_id, actor_name, target_user_id, target_name,
  note, created_at, created_at_ms
`;

export function insertChatLifecycleEventRow(params: {
  deviceId: string;
  chatJid: string;
  connectionId?: string;
  eventType: ChatLifecycleEventType;
  actorUserId: number | null;
  actorName: string;
  targetUserId?: number | null;
  targetName?: string;
  note?: string;
  createdAt?: string;
  createdAtMs?: number;
}): ChatLifecycleEvent {
  const nowMs = params.createdAtMs ?? Date.now();
  const nowIso = params.createdAt ?? new Date(nowMs).toISOString();
  const note = (params.note ?? '').trim().slice(0, 500);
  const info = db
    .prepare(
      `INSERT INTO chat_lifecycle_events (
         connection_id, device_id, chat_jid, event_type,
         actor_user_id, actor_name,
         target_user_id, target_name,
         note, created_at, created_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.connectionId ?? '',
      params.deviceId,
      params.chatJid,
      params.eventType,
      params.actorUserId,
      params.actorName,
      params.targetUserId ?? null,
      params.targetName ?? '',
      note,
      nowIso,
      nowMs,
    );
  const row = queryOne<LifecycleEventRow>(
    `SELECT ${LIFECYCLE_EVENT_COLUMNS} FROM chat_lifecycle_events WHERE id = ?`,
    Number(info.lastInsertRowid),
  );
  if (!row) {
    throw new Error('Failed to load inserted chat lifecycle event');
  }
  return {
    id: row.id,
    device_id: row.device_id,
    chat_jid: row.chat_jid,
    event_type: row.event_type,
    actor_user_id: row.actor_user_id,
    actor_name: row.actor_name,
    target_user_id: row.target_user_id,
    target_name: row.target_name,
    note: row.note,
    created_at: row.created_at,
    created_at_ms: Number(row.created_at_ms) || nowMs,
  };
}

/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — rows carry
 * connection_id '' and the joins stay bare) or scoped (connection,
 * device) pairs. In scoped mode the assignment scan matches the exact
 * pairs plus the transitional ('', device) pairs, the sync/message joins
 * accept the assignment's connection or '' (an exact-connection row
 * never leaks across connections), and duplicate join rows for one
 * assignment are collapsed keeping the newest effective activity.
 */
/**
 * WHERE / JOIN fragments for the lifecycle-status list (phase 5, task 5.4):
 * the device filter, owner filter, pagination and the scoped-vs-bare
 * sync/message join scope. Returns null when a scoped list has no
 * usable device pairs (the caller answers with an empty list).
 */
function buildLifecycleListClauses(
  params: {
    deviceIds: string[] | ScopedDeviceRef[];
    status: 'closed' | 'open';
    ownerUserId?: number | null;
    limit?: number;
    offset?: number;
  },
  scoped: boolean,
  pairs: ScopedDeviceRef[],
): {
  deviceWhere: string;
  args: Array<string | number>;
  ownerClause: string;
  limitClause: string;
  scopeJoin: string;
  syncScopeJoin: string;
} | null {
  let deviceWhere: string;
  const args: Array<string | number> = [params.status];
  if (scoped) {
    const triple = scopedDevicePairParams(pairs);
    if (!triple) return null;
    deviceWhere = `(ca.connection_id, ca.device_id) IN (${triple.placeholders})`;
    args.push(...triple.params);
  } else {
    const cleanIds = pairs.map((p) => p.deviceId);
    deviceWhere = `ca.device_id IN (${cleanIds.map(() => '?').join(', ')})`;
    args.push(...cleanIds);
  }
  let ownerClause = '';
  if (params.status === 'open') {
    ownerClause = ' AND ca.assigned_user_id IS NOT NULL';
    if (typeof params.ownerUserId === 'number' && params.ownerUserId > 0) {
      ownerClause += ' AND ca.assigned_user_id = ?';
      args.push(params.ownerUserId);
    }
  } else if (params.status === 'closed') {
    // Closed rows always have assigned_user_id NULL (closeChat clears it) —
    // the only owner column is closed_by_id.
    if (typeof params.ownerUserId === 'number' && params.ownerUserId > 0) {
      ownerClause = ' AND ca.closed_by_id = ?';
      args.push(params.ownerUserId);
    }
  }

  let limitClause = '';
  if (typeof params.limit === 'number' && params.limit > 0) {
    limitClause = ' LIMIT ? OFFSET ?';
    args.push(Math.floor(params.limit), Math.max(0, Math.floor(params.offset ?? 0)));
  }

  // In scoped mode the sync/message joins accept the assignment's own
  // connection or the transitional '' scope; in legacy mode they stay
  // bare (device + chat only), exactly as before.
  const scopeJoin = scoped
    ? `AND cm.connection_id IN (ca.connection_id, '')`
    : '';
  const syncScopeJoin = scoped
    ? `AND css.connection_id IN (ca.connection_id, '')`
    : '';
  return {deviceWhere, args, ownerClause, limitClause, scopeJoin, syncScopeJoin};
}

/** One joined assignment row -> one list entry (phase 5, task 5.4). */
function mapLifecycleListRow(
  row: AssignmentJoinRow & {
    sync_last_time: string | null;
    sync_last_ms: number | null;
    cached_sender_name: string | null;
    cached_max_ms: number | null;
  },
): DbLifecycleChatEntry {
  const assignment = hydrateAssignmentRow(row);
  const effectiveMs = Math.max(
    assignment.last_activity_ms,
    Number(row.sync_last_ms) || 0,
    Number(row.cached_max_ms) || 0,
    assignment.closed_at ? parseTimestampMs(assignment.closed_at) : 0,
    assignment.updated_at || 0,
  );
  const lastMessageTime =
    (row.sync_last_time && row.sync_last_time.trim()) ||
    (effectiveMs > 0 ? new Date(effectiveMs).toISOString() : '') ||
    assignment.closed_at ||
    '';
  const fallbackPhone = row.chat_jid.split('@')[0]?.split(':')[0] || row.chat_jid;
  const resolvedName =
    assignment.cached_title ||
    (row.cached_sender_name && row.cached_sender_name.trim()) ||
    fallbackPhone;

  return {
    jid: row.chat_jid,
    name: resolvedName,
    last_message_time: lastMessageTime,
    last_activity_ms: effectiveMs,
    device_id: row.device_id,
    connection_id: row.connection_id ?? '',
    assignment,
  };
}

export function listDbChatsByLifecycleStatus(params: {
  deviceIds: string[] | ScopedDeviceRef[];
  status: 'closed' | 'open';
  ownerUserId?: number | null;
  limit?: number;
  offset?: number;
}): DbLifecycleChatEntry[] {
  const {scoped, pairs} = normalizeScopedDeviceRefs(params.deviceIds);
  if (pairs.length === 0) return [];

  const clauses = buildLifecycleListClauses(params, scoped, pairs);
  if (!clauses) return [];
  const {deviceWhere, args, ownerClause, limitClause, scopeJoin, syncScopeJoin} = clauses;
  const rows = queryAll<
    AssignmentJoinRow & {
      sync_last_time: string | null;
      sync_last_ms: number | null;
      cached_sender_name: string | null;
      cached_max_ms: number | null;
    }
  >(
    `SELECT ca.connection_id,
            ca.device_id,
            ca.chat_jid,
            ca.status,
            ca.assigned_user_id,
            ua.display_name AS assigned_user_name,
            ca.assigned_at,
            ca.claimed_at,
            ca.closed_by_id,
            uc.display_name AS closed_by_name,
            ca.closed_at,
            ca.close_reason,
            ca.cached_title,
            ca.last_activity_ms,
            ca.updated_at,
            css.last_message_time AS sync_last_time,
            css.last_message_ms AS sync_last_ms,
            CASE WHEN ca.cached_title = '' THEN (
              SELECT cm.sender_display_name
              FROM cached_messages cm
              WHERE cm.device_id = ca.device_id
                AND cm.chat_jid = ca.chat_jid
                AND cm.is_from_me = 0
                AND cm.sender_display_name <> ''
                ${scopeJoin}
              ORDER BY cm.timestamp_ms DESC, cm.seq DESC
              LIMIT 1
            ) ELSE NULL END AS cached_sender_name,
            CASE WHEN ca.last_activity_ms <= 0 THEN (
              SELECT MAX(cm.timestamp_ms)
              FROM cached_messages cm
              WHERE cm.device_id = ca.device_id
                AND cm.chat_jid = ca.chat_jid
                ${scopeJoin}
            ) ELSE NULL END AS cached_max_ms
     FROM chat_assignments ca
     LEFT JOIN users ua ON ua.id = ca.assigned_user_id
     LEFT JOIN users uc ON uc.id = ca.closed_by_id
     LEFT JOIN chat_sync_state css ON css.device_id = ca.device_id AND css.chat_jid = ca.chat_jid ${syncScopeJoin}
     WHERE ca.status = ?
       AND ${deviceWhere}
       AND LOWER(ca.chat_jid) <> 'status@broadcast'
       AND LOWER(ca.chat_jid) NOT LIKE '%@newsletter'
       AND LOWER(ca.chat_jid) NOT LIKE '%@g.us'${ownerClause}
     ORDER BY MAX(ca.last_activity_ms, COALESCE(css.last_message_ms, 0)) DESC, ca.updated_at DESC${limitClause}`,
    ...args,
  );

  const entries = rows
    .filter(
      (row) =>
        !isStatusBroadcastJid(row.chat_jid) &&
        !isNewsletterJid(row.chat_jid) &&
        !isGroupJid(row.chat_jid),
    )
    .map(mapLifecycleListRow);
  // A scoped sync join can match both the exact and the transitional sync
  // row for one assignment — collapse to one entry per scoped chat,
  // keeping the newest activity.
  const deduped = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const key = scopedChatKey(entry.connection_id, entry.device_id, entry.jid);
    const prev = deduped.get(key);
    if (!prev || entry.last_activity_ms > prev.last_activity_ms) deduped.set(key, entry);
  }
  return Array.from(deduped.values()).sort((a, b) => b.last_activity_ms - a.last_activity_ms);
}

/**
 * P2-11: record a non-transition action (note, schedule, revoke, message
 * edit, customer rating) as a lifecycle event so it renders as a system
 * line in the chat timeline. Called server-side at the moment the action
 * executes — never from the UI.
 *
 * Returns null (and records nothing) for chats that have no lifecycle
 * timeline at all — groups, newsletters, status broadcasts — so those
 * actions never produce noise lines. Never throws: a failed audit insert
 * must not fail the action itself (same fail-open rule as schedule
 * ownership recording); the failure is logged for the operator to see.
 */
export function recordChatActionEvent(params: {
  deviceId: string;
  chatJid: string;
  connectionId?: string;
  eventType: ChatLifecycleEventType;
  actorUserId: number | null;
  actorName: string;
  targetUserId?: number | null;
  targetName?: string;
  note?: string;
}): ChatLifecycleEvent | null {
  const deviceId = params.deviceId.trim();
  const chatJid = params.chatJid.trim();
  if (
    !deviceId ||
    !chatJid ||
    isStatusBroadcastJid(chatJid) ||
    isNewsletterJid(chatJid) ||
    isGroupJid(chatJid)
  ) {
    return null;
  }
  try {
    return insertChatLifecycleEventRow({
      deviceId,
      chatJid,
      connectionId: params.connectionId ?? '',
      eventType: params.eventType,
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      targetUserId: params.targetUserId ?? null,
      targetName: params.targetName ?? '',
      note: params.note ?? '',
    });
  } catch (err) {
    console.error('[lifecycle] failed to record action event', params.eventType, err);
    return null;
  }
}

export function listChatLifecycleEventRows(
  deviceId: string,
  chatJid: string,
  limit = 100,
  connectionId = '',
): ChatLifecycleEvent[] {
  const safeLimit = Math.min(Math.max(limit, 1), 300);
  const rows = queryAll<LifecycleEventRow>(
    `SELECT ${LIFECYCLE_EVENT_COLUMNS} FROM chat_lifecycle_events
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
     ORDER BY id DESC
     LIMIT ?`,
    connectionId,
    deviceId,
    chatJid,
    safeLimit,
  );

  return rows.reverse().map((row) => ({
    id: row.id,
    device_id: row.device_id,
    chat_jid: row.chat_jid,
    event_type: row.event_type,
    actor_user_id: row.actor_user_id,
    actor_name: row.actor_name,
    target_user_id: row.target_user_id,
    target_name: row.target_name,
    note: row.note,
    created_at: row.created_at,
    created_at_ms: Number(row.created_at_ms) || parseTimestampMs(row.created_at),
  }));
}

export function getOpenChatCountsByUser(): Map<number, number> {
  const rows = queryAll<{assigned_user_id: number; open_count: number}>(
    `SELECT assigned_user_id, COUNT(*) AS open_count
     FROM chat_assignments
     WHERE status = 'open' AND assigned_user_id IS NOT NULL
     GROUP BY assigned_user_id`,
  );
  const countsByUser = new Map<number, number>();
  for (const row of rows) {
    countsByUser.set(row.assigned_user_id, Number(row.open_count) || 0);
  }
  return countsByUser;
}
