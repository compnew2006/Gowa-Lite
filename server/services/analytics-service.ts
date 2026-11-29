import {
  countClosedChatsToday,
  countMessagesToday,
  countOpenChats,
  countWaitingChats,
  listAssignedChatCountsByUser,
  listClosedChatCountsByActor,
  listUsers,
} from '../db.ts';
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

export function getAnalyticsOverview(nowMs: number = Date.now()): AnalyticsOverview {
  const {day, startMs, endMs} = getRiyadhDayBounds(nowMs);
  return {
    day,
    openChats: countOpenChats(),
    waitingChats: countWaitingChats(),
    closedToday: countClosedChatsToday(startMs, endMs),
    messagesReceivedToday: countMessagesToday(false, startMs, endMs),
    messagesSentToday: countMessagesToday(true, startMs, endMs),
  };
}

export function getAnalyticsAgents(nowMs: number = Date.now()): AgentAnalyticsRow[] {
  const {startMs, endMs} = getRiyadhDayBounds(nowMs);
  const assignedRows = listAssignedChatCountsByUser();
  const closedRows = listClosedChatCountsByActor(startMs, endMs);
  const assignedByUser = new Map(assignedRows.map((row) => [row.assigned_user_id, row.n]));
  const closedByUser = new Map(closedRows.map((row) => [row.actor_user_id, row.n]));
  return listUsers()
    .filter((user) => user.role !== 'admin' && user.is_active)
    .map((user) => ({
      userId: user.id,
      username: user.username,
      displayName: user.display_name,
      assignedNow: assignedByUser.get(user.id) ?? 0,
      closedToday: closedByUser.get(user.id) ?? 0,
    }))
    .sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, 'ar') ||
        a.username.localeCompare(b.username),
    );
}
