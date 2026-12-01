import {
  countClosedChatsToday,
  countMessagesToday,
  countOpenChats,
  countWaitingChats,
  listAssignedChatCountsByUser,
  listClosedChatCountsByActor,
  listUsers,
  type DevicePairFilter,
  type PublicUser,
} from '../db.ts';
import {deviceAccessPairKeys, parseDeviceAccessEntry} from '../rbac.ts';
import {getRiyadhDayBounds} from '../../shared/analytics.ts';

/**
 * Track D1: dashboard numbers, computed on demand from existing data.
 * No cache in v1, no new table, no new data collection.
 *
 * Sources (one clear source per number):
 * - open chats / waiting chats: chat_assignments by status. Waiting means
 *   pending with nobody assigned (a pending chat with an assignee is
 *   claimed, not waiting).
 * - chats closed today: chat_lifecycle_events of type 'closed' inside the
 *   Riyadh day, counted per distinct chat — closing the same chat twice
 *   in one day is one chat closed today. The overview counts every close,
 *   including system closes with no actor; the per-agent table counts
 *   only closes with an actor.
 * - messages received/sent today: cached_messages inside the Riyadh day
 *   by is_from_me. Revoked messages are excluded (they are no longer in
 *   the conversation); messages without a timestamp are never counted.
 * - per-agent "messages sent today" is NOT here: Lite never records which
 *   user sent a message (cached_messages only has sender_jid 'me'), and
 *   attributing sends to the current assignee would present wrong data
 *   as fact. Dropped from v1 by owner-delegated decision (2026-11-29).
 *
 * All SQL lives in `server/db/analytics-repo.ts` (behind `server/db.ts`);
 * this service only composes the repo counts.
 */
export interface AnalyticsOverview {
  /** Riyadh calendar date the numbers cover, YYYY-MM-DD. */
  day: string;
  openChats: number;
  waitingChats: number;
  closedToday: number;
  messagesReceivedToday: number;
  messagesSentToday: number;
}

export interface AgentAnalyticsRow {
  userId: number;
  username: string;
  displayName: string;
  assignedNow: number;
  closedToday: number;
}

export function getAnalyticsOverview(
  nowMs: number = Date.now(),
  // Task 1.6 (S8): the requesting user scopes every count to their
  // allowed (connection, device) pairs. Undefined — or a user with no
  // pairs (unrestricted, e.g. an admin) — returns the totals as today.
  user?: Pick<PublicUser, 'allowed_device_ids' | 'allowed_device_pairs'>,
): AnalyticsOverview {
  const {day, startMs, endMs} = getRiyadhDayBounds(nowMs);
  const pairs = pairsForUser(user);
  return {
    day,
    openChats: countOpenChats(pairs),
    waitingChats: countWaitingChats(pairs),
    closedToday: countClosedChatsToday(startMs, endMs, pairs),
    messagesReceivedToday: countMessagesToday(false, startMs, endMs, pairs),
    messagesSentToday: countMessagesToday(true, startMs, endMs, pairs),
  };
}

export function getAnalyticsAgents(
  nowMs: number = Date.now(),
  // Task 1.6 (S8): the requesting user scopes the counts to their
  // pairs, and a device-restricted user sees only their own row —
  // never teammates' numbers.
  user?: Pick<PublicUser, 'allowed_device_ids' | 'allowed_device_pairs' | 'id'>,
): AgentAnalyticsRow[] {
  const {startMs, endMs} = getRiyadhDayBounds(nowMs);
  const pairs = pairsForUser(user);
  const assignedRows = listAssignedChatCountsByUser(pairs);
  const closedRows = listClosedChatCountsByActor(startMs, endMs, pairs);
  const assignedByUser = new Map(assignedRows.map((row) => [row.assigned_user_id, row.n]));
  const closedByUser = new Map(closedRows.map((row) => [row.actor_user_id, row.n]));
  const rows = listUsers()
    .filter((candidate) => candidate.role !== 'admin' && candidate.is_active)
    .map((candidate) => ({
      userId: candidate.id,
      username: candidate.username,
      displayName: candidate.display_name,
      assignedNow: assignedByUser.get(candidate.id) ?? 0,
      closedToday: closedByUser.get(candidate.id) ?? 0,
    }))
    .sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, 'ar') ||
        a.username.localeCompare(b.username),
    );
  // A device-restricted caller sees only their own row.
  if (pairs) {
    return rows.filter((row) => row.userId === user!.id);
  }
  return rows;
}

/**
 * Task 1.6 (S8) — the caller's allowed pairs as a repo filter, or
 * undefined for unrestricted (empty pairs = totals as today).
 */
function pairsForUser(
  user: Pick<PublicUser, 'allowed_device_ids' | 'allowed_device_pairs'> | undefined,
): DevicePairFilter[] | undefined {
  if (!user) return undefined;
  const keys = deviceAccessPairKeys(user);
  if (keys.length === 0) return undefined;
  return keys.map((key) => parseDeviceAccessEntry(key));
}
