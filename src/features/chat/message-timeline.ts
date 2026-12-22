import type {ChatLifecycleEvent, MessageInfo, ScheduledSend} from '@/api/types';
import {groupAlbumItems} from '@/features/chat/album-grouping';
import type {ScheduledTimelineEntry} from '@/features/chat/scheduled-timeline';

export type TimelineItem =
  | {kind: 'message'; key: string; timestamp: string; timestampMs: number; message: MessageInfo}
  | {
      kind: 'album';
      key: string;
      timestamp: string;
      timestampMs: number;
      messages: MessageInfo[];
      revokedMessages: MessageInfo[];
    }
  | {kind: 'lifecycle'; key: string; timestamp: string; timestampMs: number; event: ChatLifecycleEvent}
  | {kind: 'scheduled'; key: string; timestamp: string; timestampMs: number; item: ScheduledSend};

/**
 * Merges messages, lifecycle events and scheduled sends into one
 * time-ordered timeline. Moved verbatim out of message-view.tsx; the
 * sort (time, then message-first, then key) is unchanged.
 */
export function buildTimelineItems(
  messages: MessageInfo[],
  lifecycleEvents: ChatLifecycleEvent[],
  scheduledEntries: ScheduledTimelineEntry[],
): TimelineItem[] {
  const items: TimelineItem[] = messages.map((msg) => ({
    kind: 'message',
    key: `msg:${msg.id}`,
    timestamp: msg.timestamp,
    timestampMs: Date.parse(msg.timestamp) || 0,
    message: msg,
  }));
  for (const event of lifecycleEvents) {
    items.push({
      kind: 'lifecycle',
      key: `life:${event.id}`,
      timestamp: event.created_at,
      timestampMs: event.created_at_ms || Date.parse(event.created_at) || 0,
      event,
    });
  }
  for (const entry of scheduledEntries) {
    items.push({
      kind: 'scheduled',
      key: entry.key,
      timestamp: entry.timestamp,
      timestampMs: entry.timestampMs,
      item: entry.item,
    });
  }
  items.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
    if (a.kind !== b.kind) return a.kind === 'message' ? -1 : 1;
    return a.key.localeCompare(b.key);
  });
  // Album grouping runs last, on the sorted timeline (see
  // album-grouping.ts for the rules).
  return groupAlbumItems(items);
}
