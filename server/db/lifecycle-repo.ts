import {isGroupJid, isNewsletterJid, isStatusBroadcastJid} from '../../shared/whatsapp-identity.ts';
import {scopedChatKey} from '../../shared/gateway-identity.ts';
import {db, parseTimestampMs, queryAll, queryOne, withImmediateTransaction} from './connection.ts';
import {
  isScopedChatRefList,
  normalizeScopedDeviceRefs,
  scopedChatTripleParams,
  scopedDevicePairParams,
  type ScopedChatRef,
  type ScopedDeviceRef,
} from './scoped-read.ts';

export type ChatLifecycleStatus = 'pending' | 'open' | 'closed';

export type ChatLifecycleEventType =
  | 'claimed'
  | 'auto_claimed'
  | 'assigned'
  | 'transferred'
  | 'released'
  | 'closed'
  | 'reopened'
  | 'reopened_by_customer'
  // P2-11: every operator/customer action gets a system line, not just the
  // eight lifecycle transitions above. Recorded server-side at the action
  // (never from the UI): notes, schedules, revoke, message edits, ratings.
  | 'note_added'
  | 'note_edited'
  | 'note_deleted'
  | 'schedule_created'
  | 'schedule_paused'
  | 'schedule_resumed'
  | 'schedule_cancelled'
  | 'message_revoked'
  | 'message_edited'
  | 'rating_submitted';

export interface ChatAssignmentInfo {
  /** Phase 5: the connection this assignment row belongs to ('' = transitional/unscoped). */
  connection_id?: string;
  device_id: string;
  chat_jid: string;
  status: ChatLifecycleStatus;
  assigned_user_id: number | null;
  assigned_user_name: string | null;
  assigned_at: string | null;
  claimed_at: string | null;
  closed_by_id: number | null;
  closed_by_name: string | null;
  closed_at: string | null;
  close_reason: string;
  cached_title: string;
  last_activity_ms: number;
  updated_at: number;
}

export interface ChatLifecycleEvent {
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

export interface DbLifecycleChatEntry {
  jid: string;
  name: string;
  last_message_time: string;
  last_activity_ms: number;
  device_id: string;
  /** Phase 5: the connection this entry belongs to ('' = transitional/unscoped). */
  connection_id: string;
  assignment: ChatAssignmentInfo;
}

interface AssignmentJoinRow {
  connection_id?: string;
  device_id: string;
  chat_jid: string;
  status: ChatLifecycleStatus;
  assigned_user_id: number | null;
  assigned_user_name: string | null;
  assigned_at: string | null;
  claimed_at: string | null;
  closed_by_id: number | null;
  closed_by_name: string | null;
  closed_at: string | null;
  close_reason: string;
  cached_title: string;
  last_activity_ms: number;
  updated_at: number;
}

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

const ASSIGNMENT_SELECT_SQL = `
  SELECT ca.connection_id,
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
         ca.updated_at
  FROM chat_assignments ca
  LEFT JOIN users ua ON ua.id = ca.assigned_user_id
  LEFT JOIN users uc ON uc.id = ca.closed_by_id
`;

export function defaultChatAssignment(deviceId: string, chatJid: string): ChatAssignmentInfo {
  return {
    connection_id: '',
    device_id: deviceId,
    chat_jid: chatJid,
    status: 'pending',
    assigned_user_id: null,
    assigned_user_name: null,
    assigned_at: null,
    claimed_at: null,
    closed_by_id: null,
    closed_by_name: null,
    closed_at: null,
    close_reason: '',
    cached_title: '',
    last_activity_ms: 0,
    updated_at: 0,
  };
}

function hydrateAssignmentRow(row: AssignmentJoinRow): ChatAssignmentInfo {
  const effectiveStatus: ChatLifecycleStatus =
    row.status === 'open' && row.assigned_user_id === null ? 'pending' : row.status;
  return {
    connection_id: row.connection_id ?? '',
    device_id: row.device_id,
    chat_jid: row.chat_jid,
    status: effectiveStatus,
    assigned_user_id: effectiveStatus === 'open' ? row.assigned_user_id : null,
    assigned_user_name: effectiveStatus === 'open' ? (row.assigned_user_name ?? null) : null,
    assigned_at: effectiveStatus === 'open' ? row.assigned_at : null,
    claimed_at: effectiveStatus === 'open' ? row.claimed_at : null,
    closed_by_id: effectiveStatus === 'closed' ? row.closed_by_id : null,
    closed_by_name: effectiveStatus === 'closed' ? (row.closed_by_name ?? null) : null,
    closed_at: effectiveStatus === 'closed' ? row.closed_at : null,
    close_reason: effectiveStatus === 'closed' ? row.close_reason || '' : '',
    cached_title: row.cached_title || '',
    last_activity_ms: Number(row.last_activity_ms) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

export function readChatAssignmentRow(deviceId: string, chatJid: string, connectionId = ''): ChatAssignmentInfo | null {
  const row = queryOne<AssignmentJoinRow>(
    `${ASSIGNMENT_SELECT_SQL} WHERE ca.connection_id = ? AND ca.device_id = ? AND ca.chat_jid = ?`,
    connectionId,
    deviceId,
    chatJid,
  );
  return row ? hydrateAssignmentRow(row) : null;
}

/**
 * Stage 6 (F2): read an assignment by its exact connection first,
 * falling back to the transitional '' row (pre-migration rows). Writers
 * use the FOUND row's connection, never the requested one, so a path
 * never forks a second row for the same chat.
 */
export function readChatAssignmentRowWithFallback(
  deviceId: string,
  chatJid: string,
  connectionId = '',
): ChatAssignmentInfo | null {
  if (connectionId) {
    const exact = readChatAssignmentRow(deviceId, chatJid, connectionId);
    if (exact) return exact;
  }
  return readChatAssignmentRow(deviceId, chatJid, '');
}

/**
 * Task 3.6 (D10) — batched `readChatAssignmentRowWithFallback`: one
 * query for many chats, with the SAME unconditional exact-then-''
 * fallback the single-chat version applies. (Unlike
 * `getChatLifecycleMap`, the '' fallback here is not restricted to the
 * first enabled connection — a '' row is legacy state that can shadow
 * any connection.) Keys are the REQUESTED scoped triples.
 */
export function readChatAssignmentRowsWithFallback(
  chats: Array<{connection_id?: string; device_id: string; chat_jid: string}>,
): Map<string, ChatAssignmentInfo> {
  const out = new Map<string, ChatAssignmentInfo>();
  if (chats.length === 0) return out;
  const seen = new Set<string>();
  const groups: string[] = [];
  const params: Array<string> = [];
  for (const chat of chats) {
    const conn = chat.connection_id ?? '';
    for (const tripleConn of [conn, '']) {
      const key = scopedChatKey(tripleConn, chat.device_id, chat.chat_jid);
      if (seen.has(key)) continue;
      seen.add(key);
      groups.push('(?, ?, ?)');
      params.push(tripleConn, chat.device_id, chat.chat_jid);
    }
  }
  const rows = queryAll<AssignmentJoinRow>(
    `${ASSIGNMENT_SELECT_SQL} WHERE (ca.connection_id, ca.device_id, ca.chat_jid) IN (${groups.join(', ')})`,
    ...params,
  );
  for (const row of rows) {
    if (!row.connection_id) continue;
    const key = scopedChatKey(row.connection_id, row.device_id, row.chat_jid);
    if (!out.has(key)) out.set(key, hydrateAssignmentRow(row));
  }
  for (const row of rows) {
    if (row.connection_id) continue;
    for (const chat of chats) {
      if (chat.device_id !== row.device_id || chat.chat_jid !== row.chat_jid) continue;
      const key = scopedChatKey(chat.connection_id ?? '', chat.device_id, chat.chat_jid);
      if (!out.has(key)) out.set(key, hydrateAssignmentRow(row));
    }
  }
  return out;
}

export interface ClosedChatReopenCandidate {
  connection_id: string;
  device_id: string;
  chat_jid: string;
  newest_customer_ms: number;
}

/**
 * Bounded tab-independent reopen scan (gap 1): closed chats never reach
 * `pagedChats` for agents — paginateUnifiedChats excludes them from every
 * non-closed tab — so find them directly. One query over closed assignments
 * joined with the newest cached non-from-me message, keeping only rows whose
 * message is newer than the closed_at floor. Callers still run the
 * rating-aware helper per row; the scan only finds candidates.
 */
/**
 * Phase 5 (multi-gateway): accepts bare device ids (legacy — candidates
 * carry connection_id '' and the message join stays bare) or scoped
 * (connection, device) pairs. In scoped mode the assignment scan matches
 * the exact pairs plus the transitional ('', device) pairs, and the
 * message join accepts the assignment's connection or '' — a '' message
 * is unscoped and may belong to any connection carrying that chat, while
 * an exact-connection message never leaks across connections.
 */
export function listClosedChatsWithNewerCachedCustomerMessage(
  deviceIds: string[] | ScopedDeviceRef[],
  limit = 50,
): ClosedChatReopenCandidate[] {
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return [];
  const safeLimit = Math.max(1, Math.min(limit, 100));
  if (!scoped) {
    const cleanIds = pairs.map((p) => p.deviceId);
    const placeholders = cleanIds.map(() => '?').join(', ');
    return queryAll<ClosedChatReopenCandidate>(
      `SELECT '' AS connection_id, a.device_id, a.chat_jid, MAX(m.timestamp_ms) AS newest_customer_ms
       FROM chat_assignments a
       JOIN cached_messages m
         ON m.device_id = a.device_id AND m.chat_jid = a.chat_jid AND m.is_from_me = 0
       WHERE a.status = 'closed'
         AND a.device_id IN (${placeholders})
         AND m.timestamp_ms >= CAST(strftime('%s', a.closed_at) AS INTEGER) * 1000
       GROUP BY a.device_id, a.chat_jid
       ORDER BY newest_customer_ms DESC
       LIMIT ?`,
      ...cleanIds,
      safeLimit,
    );
  }
  const triple = scopedDevicePairParams(pairs);
  if (!triple) return [];
  return queryAll<ClosedChatReopenCandidate>(
    `SELECT a.connection_id, a.device_id, a.chat_jid, MAX(m.timestamp_ms) AS newest_customer_ms
     FROM chat_assignments a
     JOIN cached_messages m
       ON m.device_id = a.device_id AND m.chat_jid = a.chat_jid AND m.is_from_me = 0
       -- Stage 6 (F1): an unscoped '' assignment matches messages from any
       -- scope (and a scoped one still matches '' messages); without the
       -- third arm a close written before its connection was known never
       -- sees a message cached under the real connection.
       AND (m.connection_id = a.connection_id OR m.connection_id = '' OR a.connection_id = '')
     WHERE a.status = 'closed'
       AND (a.connection_id, a.device_id) IN (${triple.placeholders})
       AND m.timestamp_ms >= CAST(strftime('%s', a.closed_at) AS INTEGER) * 1000
     GROUP BY a.connection_id, a.device_id, a.chat_jid
     ORDER BY newest_customer_ms DESC
     LIMIT ?`,
    ...triple.params,
    safeLimit,
  );
}

export function resolveKnownChatActivityMs(
  deviceId: string,
  chatJid: string,
  fallbackMs: number,
  connectionId = '',
): number {
  const cachedRow = queryOne<{max_ms: number}>(
    'SELECT COALESCE(MAX(timestamp_ms), 0) AS max_ms FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
    connectionId,
    deviceId,
    chatJid,
  );
  const syncRow = queryOne<{last_message_ms: number}>(
    'SELECT last_message_ms FROM chat_sync_state WHERE connection_id = ? AND device_id = ? AND chat_jid = ?',
    connectionId,
    deviceId,
    chatJid,
  );
  return Math.max(
    fallbackMs,
    Number(cachedRow?.max_ms) || 0,
    Number(syncRow?.last_message_ms) || 0,
  );
}

export function upsertChatAssignmentRow(params: {
  deviceId: string;
  chatJid: string;
  connectionId?: string;
  status: ChatLifecycleStatus;
  assignedUserId: number | null;
  assignedAt: string | null;
  claimedAt: string | null;
  closedById: number | null;
  closedAt: string | null;
  closeReason: string;
  cachedTitle: string;
  lastActivityMs: number;
  updatedAt: number;
}): ChatAssignmentInfo {
  db.prepare(`
    INSERT INTO chat_assignments (
      connection_id, device_id, chat_jid, status,
      assigned_user_id, assigned_at, claimed_at,
      closed_by_id, closed_at, close_reason,
      cached_title, last_activity_ms, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
      status = excluded.status,
      assigned_user_id = excluded.assigned_user_id,
      assigned_at = excluded.assigned_at,
      claimed_at = excluded.claimed_at,
      closed_by_id = excluded.closed_by_id,
      closed_at = excluded.closed_at,
      close_reason = excluded.close_reason,
      cached_title = CASE
        WHEN excluded.cached_title <> '' THEN excluded.cached_title
        ELSE chat_assignments.cached_title
      END,
      last_activity_ms = MAX(chat_assignments.last_activity_ms, excluded.last_activity_ms),
      updated_at = excluded.updated_at
  `).run(
    params.connectionId ?? '',
    params.deviceId,
    params.chatJid,
    params.status,
    params.assignedUserId,
    params.assignedAt,
    params.claimedAt,
    params.closedById,
    params.closedAt,
    params.closeReason,
    params.cachedTitle,
    params.lastActivityMs,
    params.updatedAt,
  );
  return readChatAssignmentRow(params.deviceId, params.chatJid, params.connectionId ?? '') ??
    defaultChatAssignment(params.deviceId, params.chatJid);
}

export function updateChatAssignmentActivityAndTitle(
  deviceId: string,
  chatJid: string,
  activityMs: number,
  cachedTitle: string,
  connectionId = '',
): void {
  db.prepare(
    `UPDATE chat_assignments
     SET last_activity_ms = MAX(last_activity_ms, ?),
         cached_title = CASE WHEN cached_title = '' THEN ? ELSE cached_title END
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ?`,
  ).run(activityMs, cachedTitle.trim(), connectionId, deviceId, chatJid);
}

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
 * Phase 5 (multi-gateway): chat keys may carry `connection_id`. Without it
 * the legacy bare behaviour is unchanged. With it the query matches the
 * exact triples plus the transitional ('', device, chat) triples (see
 * scoped-read.ts) and map keys are `connection::device::chat`: an
 * exact-connection row wins, a '' row fills requested keys that have no
 * exact row.
 */
export function getChatLifecycleMap(
  chats: ScopedChatRef[],
): Map<string, ChatAssignmentInfo> {
  const out = new Map<string, ChatAssignmentInfo>();
  if (chats.length === 0) return out;

  if (isScopedChatRefList(chats)) {
    const triple = scopedChatTripleParams(chats);
    if (!triple) return out;
    const requestedKeys = new Set(
      chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
    );
    const rows = queryAll<AssignmentJoinRow>(
      `${ASSIGNMENT_SELECT_SQL} WHERE (ca.connection_id, ca.device_id, ca.chat_jid) IN (${triple.placeholders})`,
      ...triple.params,
    );
    for (const row of rows) {
      if (!row.connection_id) continue;
      const key = scopedChatKey(row.connection_id, row.device_id, row.chat_jid);
      if (requestedKeys.has(key)) out.set(key, hydrateAssignmentRow(row));
    }
    for (const row of rows) {
      if (row.connection_id) continue;
      for (const chat of chats) {
        if (chat.device_id !== row.device_id || chat.chat_jid !== row.chat_jid) continue;
        const key = scopedChatKey(chat.connection_id ?? '', chat.device_id, chat.chat_jid);
        if (requestedKeys.has(key) && !out.has(key)) out.set(key, hydrateAssignmentRow(row));
      }
    }
    return out;
  }

  const deviceIds = Array.from(new Set(chats.map((c) => c.device_id).filter(Boolean)));
  if (deviceIds.length === 0) return out;

  // Bare callers pass no connection: rows are still keyed by their OWN
  // scoped triple (row.connection_id ?? ''), so a scoped lookup for the
  // transitional '' scope — the live scope every writer stamps today —
  // finds them, and a second connection's row stays a separate entry
  // instead of overwriting the first (the old bare-key behaviour).
  const requestedKeys = new Set(
    chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
  );
  const placeholders = deviceIds.map(() => '?').join(', ');
  const rows = queryAll<AssignmentJoinRow>(
    `${ASSIGNMENT_SELECT_SQL} WHERE ca.device_id IN (${placeholders})`,
    ...deviceIds,
  );

  for (const row of rows) {
    const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
    if (requestedKeys.has(key)) {
      out.set(key, hydrateAssignmentRow(row));
    }
  }
  return out;
}

export function listAssignmentsForDevices(
  deviceIds: string[] | ScopedDeviceRef[],
): Map<string, ChatAssignmentInfo> {
  const out = new Map<string, ChatAssignmentInfo>();
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return out;

  if (scoped) {
    const triple = scopedDevicePairParams(pairs);
    if (!triple) return out;
    const rows = queryAll<AssignmentJoinRow>(
      `${ASSIGNMENT_SELECT_SQL} WHERE (ca.connection_id, ca.device_id) IN (${triple.placeholders})`,
      ...triple.params,
    );
    for (const row of rows) {
      if (!row.connection_id) continue;
      out.set(
        scopedChatKey(row.connection_id, row.device_id, row.chat_jid),
        hydrateAssignmentRow(row),
      );
    }
    for (const row of rows) {
      if (row.connection_id) continue;
      for (const pair of pairs) {
        if (pair.deviceId !== row.device_id) continue;
        const key = scopedChatKey(pair.connectionId, row.device_id, row.chat_jid);
        if (!out.has(key)) out.set(key, hydrateAssignmentRow(row));
      }
    }
    return out;
  }

  const cleanIds = pairs.map((p) => p.deviceId);
  const placeholders = cleanIds.map(() => '?').join(', ');
  const rows = queryAll<AssignmentJoinRow>(
    `${ASSIGNMENT_SELECT_SQL} WHERE ca.device_id IN (${placeholders})`,
    ...cleanIds,
  );

  // Bare device ids: rows are keyed by their OWN scoped triple (see
  // getChatLifecycleMap above) — never by the bare pair.
  for (const row of rows) {
    out.set(
      scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid),
      hydrateAssignmentRow(row),
    );
  }
  return out;
}

export function getAssignmentStatsForDevices(
  deviceIds: string[] | ScopedDeviceRef[],
  meOwnerUserId: number | null,
  closedOwnerUserId?: number | null,
): {allOpen: number; closed: number; meOpen: number} {
  const {scoped, pairs} = normalizeScopedDeviceRefs(deviceIds);
  if (pairs.length === 0) return {allOpen: 0, closed: 0, meOpen: 0};

  // Phase 5 (multi-gateway): in scoped mode each row is counted once —
  // the exact pairs plus the transitional ('', device) pairs — so totals
  // match the legacy bare-device counts when the pairs cover every
  // connection of each device, and stay correct for a per-connection
  // subset (a bare-device filter would over-count the other connection).
  let where: string;
  let params: string[];
  if (scoped) {
    const triple = scopedDevicePairParams(pairs);
    if (!triple) return {allOpen: 0, closed: 0, meOpen: 0};
    where = `(connection_id, device_id) IN (${triple.placeholders})`;
    params = triple.params;
  } else {
    const cleanIds = pairs.map((p) => p.deviceId);
    where = `device_id IN (${cleanIds.map(() => '?').join(', ')})`;
    params = cleanIds;
  }
  const rows = queryAll<{
    status: ChatLifecycleStatus;
    assigned_user_id: number | null;
    closed_by_id: number | null;
    total: number;
  }>(
    `SELECT status, assigned_user_id, closed_by_id, COUNT(*) AS total
     FROM chat_assignments
     WHERE ${where}
       AND LOWER(chat_jid) <> 'status@broadcast'
       AND LOWER(chat_jid) NOT LIKE '%@newsletter'
       AND LOWER(chat_jid) NOT LIKE '%@g.us'
     GROUP BY status, assigned_user_id, closed_by_id`,
    ...params,
  );

  let allOpen = 0;
  let closed = 0;
  let meOpen = 0;
  for (const row of rows) {
    const count = Number(row.total) || 0;
    if (row.status === 'closed') {
      // Closed rows always have assigned_user_id NULL — closed_by_id is the
      // only owner column. null/undefined owner counts every closed row
      // (supervisor / legacy callers); a number counts only that closer's.
      if (
        closedOwnerUserId === null ||
        closedOwnerUserId === undefined ||
        row.closed_by_id === closedOwnerUserId
      ) {
        closed += count;
      }
    } else if (row.status === 'open' && row.assigned_user_id !== null) {
      allOpen += count;
      if (meOwnerUserId === null || row.assigned_user_id === meOwnerUserId) {
        meOpen += count;
      }
    }
  }
  return {allOpen, closed, meOpen};
}

export function batchUpdateAssignmentMetadata(
  updates: Array<{device_id: string; chat_jid: string; title: string; activityMs: number; connectionId?: string}>,
): void {
  if (updates.length === 0) return;
  withImmediateTransaction(() => {
    const stmt = db.prepare(`
      UPDATE chat_assignments
      SET cached_title = CASE WHEN cached_title = '' AND ? <> '' THEN ? ELSE cached_title END,
          last_activity_ms = MAX(last_activity_ms, ?)
      WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
    `);
    for (const row of updates) {
      stmt.run(row.title, row.title, row.activityMs, row.connectionId ?? '', row.device_id, row.chat_jid);
    }
  });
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
export function listDbChatsByLifecycleStatus(params: {
  deviceIds: string[] | ScopedDeviceRef[];
  status: 'closed' | 'open';
  ownerUserId?: number | null;
  limit?: number;
  offset?: number;
}): DbLifecycleChatEntry[] {
  const {scoped, pairs} = normalizeScopedDeviceRefs(params.deviceIds);
  if (pairs.length === 0) return [];

  let deviceWhere: string;
  const args: Array<string | number> = [params.status];
  if (scoped) {
    const triple = scopedDevicePairParams(pairs);
    if (!triple) return [];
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
    .map((row) => {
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
    });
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
