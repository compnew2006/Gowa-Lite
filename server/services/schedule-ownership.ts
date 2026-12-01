import {
  getScheduleOwnership,
  listScheduleOwnersByDevice,
  parseTimestampMs,
  recordScheduleOwnership,
  type ScheduleCreator,
} from '../db.ts';
import {gowaFetch} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import {hasPermission, isAdminSubject, type RbacSubject} from '../rbac.ts';
import {normalizeWhatsAppJid} from '../../shared/whatsapp-identity.ts';

// Storage moved to `server/db/schedule-ownership-repo.ts` (arch-simplify
// phase 2); re-exported here so existing import paths keep working.
export {
  deleteScheduleOwnership,
  getScheduleChatJid,
  getScheduleOwnership,
  recordScheduleOwnership,
  transferScheduleOwnership,
} from '../db.ts';
export type {ScheduleCreator, ScheduleOwner} from '../db.ts';

/**
 * Ownership of gateway schedules (P0-2).
 *
 * Gateway schedule records carry no creator, so Lite records who created each
 * schedule in `schedule_ownership` at creation time. The server is the
 * authority: `canManageSchedule` decides every manage action, and lists are
 * annotated with `can_manage` for the requesting user. Anything without a
 * mapping row (pre-existing or ambiguous schedules) is admin/supervisor-only.
 * Fail closed everywhere: on any doubt, record nothing and deny.
 */

const LIST_MATCH_WINDOW_MS = 60_000;

function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

export function canManageSchedule(
  user: RbacSubject,
  deviceId: string,
  scheduleId: string,
  // Task 0.3 (X1) + review fix 4: the connection scopes the lookup —
  // the same schedule id on two connections has two independent
  // owners. Required (no '' fallback): every caller resolves it.
  connectionId: string,
): boolean {
  // Supervisor/admin view (admin role or chats:view_all, as in chat-lifecycle).
  if (isAdminSubject(user) || hasPermission(user, 'chats', 'view_all')) return true;
  if (!scheduleId) return false;
  const owner = getScheduleOwnership(deviceId, scheduleId, connectionId);
  if (!owner) return false;
  return owner.created_by_user_id === (user as {id?: number}).id;
}

/**
 * Annotate list items with `can_manage` for the requesting user. A user
 * without `schedules:manage` at all can never manage a row, even their own
 * (the route middleware enforces the permission first).
 */
export function annotateSchedulesWithCanManage<T extends {id: string}>(
  user: RbacSubject,
  deviceId: string,
  items: T[],
  // Task 0.3 (X1) + review fix 4: owners are listed for this connection
  // only — without it, a same-id schedule on another connection would
  // steal the owner. Required.
  connectionId: string,
): Array<T & {can_manage: boolean}> {
  const hasManage = hasPermission(user, 'schedules', 'manage');
  if (!hasManage) {
    return items.map((item) => ({...item, can_manage: false}));
  }
  if (items.length === 0) return [];
  const rows = listScheduleOwnersByDevice(deviceId, connectionId);
  const owners = new Map(rows.map((row) => [row.schedule_id, row.created_by_user_id]));
  const userId = (user as {id?: number}).id;
  const supervisor = isAdminSubject(user) || hasPermission(user, 'chats', 'view_all');
  return items.map((item) => ({
    ...item,
    can_manage: supervisor || owners.get(item.id) === userId,
  }));
}

/**
 * Extract the created schedule's id from a gateway `POST /send/message`
 * response (`results` payload, already unwrapped by gowaFetch).
 *
 * The gateway returns the schedule id as `schedule_id` (the official PHP SDK
 * exposes it as `scheduleId`; this repo's reschedule fallback already reads
 * `id` / `schedule_id`). `message_id` is deliberately NOT accepted: a
 * scheduled send has no WhatsApp message id yet, and a pre-generated
 * occurrence message id is not the schedule id.
 */
export function extractCreatedScheduleId(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const record = result as Record<string, unknown>;
  for (const key of ['schedule_id', 'scheduleId', 'id']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

export interface CreatedScheduleMatch {
  phone: string;
  message: string;
  scheduled_at: string;
}

/**
 * Find the just-created schedule by listing the device's schedules and
 * matching phone + scheduled_at + message text created within ~60s.
 * Returns the id only on exactly one unambiguous match; otherwise null.
 */
export async function findCreatedScheduleByListMatch(
  deviceId: string,
  created: CreatedScheduleMatch,
  nowMs = Date.now(),
  // Review fix 2: the connection the create went to — the list scan
  // must query that gateway, not a routing guess.
  connectionId?: string,
): Promise<string | null> {
  const phoneDigits = digitsOf(created.phone);
  const scheduledMs = parseTimestampMs(created.scheduled_at);
  const message = created.message.trim();
  if (!phoneDigits || !scheduledMs || !message) return null;
  let list: {data?: Array<Record<string, unknown>>} | undefined;
  try {
    list = await gowaFetch<{data?: Array<Record<string, unknown>>}>('/send/schedules', {
      deviceId,
      connectionId: connectionId ?? resolveRoutingConnectionId(deviceId),
      query: {search: phoneDigits, limit: 100, offset: 0},
    });
  } catch {
    return null;
  }
  const candidates = (list?.data ?? []).filter((item) => {
    const recipient = String(item.recipient || '');
    if (digitsOf(recipient) !== phoneDigits && recipient !== created.phone) return false;
    const itemScheduledMs = parseTimestampMs(
      String(item.scheduled_at || item.next_run_at || ''),
    );
    if (itemScheduledMs !== scheduledMs) return false;
    if (String(item.content || '').trim() !== message) return false;
    const createdMs = parseTimestampMs(String(item.created_at || ''));
    if (!createdMs || createdMs > nowMs + 5_000) return false;
    if (nowMs - createdMs > LIST_MATCH_WINDOW_MS) return false;
    return true;
  });
  if (candidates.length !== 1) return null;
  const id = candidates[0]?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/**
 * Resolve the created schedule's id: prefer the create response, fall back to
 * unambiguous list matching. Returns null when it cannot be determined.
 */
export async function resolveCreatedScheduleId(
  deviceId: string,
  created: CreatedScheduleMatch,
  createResult: unknown,
  // Review fix 2: the connection the create went to (from
  // recordCreatedScheduleOwnership, which already carries it).
  connectionId?: string,
  nowMs = Date.now(),
): Promise<string | null> {
  const fromResponse = extractCreatedScheduleId(createResult);
  if (fromResponse) return fromResponse;
  return findCreatedScheduleByListMatch(deviceId, created, nowMs, connectionId);
}

/**
 * Record ownership for a just-created schedule. Never throws: if the id
 * cannot be determined reliably, nothing is recorded and the schedule stays
 * admin-only (fail closed). Creation itself must never fail because of this.
 */
export async function recordCreatedScheduleOwnership(
  deviceId: string,
  created: CreatedScheduleMatch,
  createResult: unknown,
  user: ScheduleCreator,
  // Task 0.3 (X1) + review fix 4: the connection the gateway call went
  // to — the ownership row is stamped with it, never ''. Required.
  connectionId: string,
): Promise<string | null> {
  try {
    const scheduleId = await resolveCreatedScheduleId(deviceId, created, createResult, connectionId);
    if (!scheduleId) return null;
    // P2-11: keep the recipient chat so later pause/resume/cancel can
    // record a system line in that chat's timeline.
    recordScheduleOwnership(
      deviceId,
      scheduleId,
      user,
      normalizeWhatsAppJid(created.phone),
      connectionId,
    );
    return scheduleId;
  } catch (err) {
    console.error('[schedule-ownership] failed to record ownership', err);
    return null;
  }
}

/**
 * Annotate a gateway schedule-list payload (`{data, pagination}` or a bare
 * array) with per-item `can_manage`, preserving the rest of the shape.
 */
export function annotateScheduleListResults(
  user: RbacSubject,
  deviceId: string,
  data: unknown,
  // Task 0.3 (X1) + review fix 4: passed through to the per-connection
  // owner lookup. Required.
  connectionId: string,
): unknown {
  const annotateItems = (items: Array<Record<string, unknown>>) =>
    annotateSchedulesWithCanManage(
      user,
      deviceId,
      items.map((item) => ({...item, id: String(item.id || '')})),
      connectionId,
    );
  if (Array.isArray(data)) {
    return annotateItems(data as Array<Record<string, unknown>>);
  }
  if (data && typeof data === 'object' && Array.isArray((data as {data?: unknown}).data)) {
    const record = data as {data: Array<Record<string, unknown>>};
    return {...record, data: annotateItems(record.data)};
  }
  return data;
}
