import type {MessageInfo} from '@/api/types';
import {repliedToId} from '@/features/chat/message-reactions';
import type {TimelineItem} from '@/features/chat/message-timeline';

/**
 * Album grouping for the message timeline (pure, no React).
 *
 * A run ("batch") of consecutive timeline items is a candidate when every
 * item is an image message (`media_type === 'image'` only — stickers,
 * videos and documents never group) from the same sender in the same
 * direction, with at most {@link ALBUM_MAX_GAP_MS} between each pair of
 * consecutive items in the run. A caption never prevents grouping: a
 * captioned image joins the album wherever it sits (first, middle,
 * last, or hidden behind the "+N" counter) and its caption renders
 * under the album grid (see {@link albumCaptions}). Any other timeline
 * item (text, lifecycle, scheduled, …) cuts the run.
 *
 * Revoked images from the same sender/direction inside the gap are
 * absorbed into the run: they never enter the album grid or its counter,
 * they are kept in `revokedMessages` and rendered right after the album
 * bubble as ordinary message bubbles, so no deletion notice disappears.
 *
 * A live image carrying reactions, a quote (`replied_to_id`) or an edit
 * marker stands alone and cuts the run — its reactions/quote must stay
 * visible — unless it is the last live image of the batch, in which case
 * it stays inside the album: album actions apply to the last message and
 * its reactions render under the album. The batch is therefore split
 * into segments at such "special" images.
 *
 * A segment becomes an album only with at least two live images;
 * otherwise every message in it stays an ordinary bubble, in order
 * (so one live image plus absorbed revoked images is never an album).
 *
 * The album key is built from the first live image (`album:<firstId>`)
 * so appending new images at the end does not change the key and the
 * virtualizer does not jump. Loading older history can prepend an
 * earlier image to the same album and change the key; that is accepted
 * (the scroll hook anchors on measured rows while paging older).
 */
export const ALBUM_MAX_GAP_MS = 60_000;

type MessageItem = Extract<TimelineItem, {kind: 'message'}>;

function isAlbumCandidate(message: MessageInfo): boolean {
  return message.media_type === 'image';
}

/**
 * Captions of an album's live messages, in message order. Whitespace-only
 * content is not a caption. Every caption is kept — including one on an
 * image hidden behind the "+N" counter — so grouping never drops text
 * the sender wrote; the bubble renders them under the grid and the copy
 * action copies them.
 */
export function albumCaptions(messages: MessageInfo[]): string[] {
  return messages
    .map((message) => message.content?.trim() || '')
    .filter((caption) => caption !== '');
}

/**
 * A live image whose reactions, quote or edit marker must stay visible.
 * Empty-emoji reaction rows are removal residue and never render, so
 * they do not make a message special.
 */
function isSpecialLive(message: MessageInfo): boolean {
  if (message.is_revoked) return false;
  if (message.is_edited) return true;
  if (message.reactions?.some((reaction) => reaction.emoji)) return true;
  return repliedToId(message) !== undefined;
}

function segmentToItems(segment: MessageItem[]): TimelineItem[] {
  const live = segment.filter((item) => !item.message.is_revoked);
  if (live.length < 2) return segment;
  const firstLive = live[0].message;
  const lastLiveItem = live[live.length - 1];
  return [
    {
      kind: 'album',
      key: `album:${firstLive.id}`,
      timestamp: lastLiveItem.timestamp,
      timestampMs: lastLiveItem.timestampMs,
      messages: live.map((item) => item.message),
      revokedMessages: segment
        .filter((item) => item.message.is_revoked)
        .map((item) => item.message),
    },
  ];
}

/**
 * Splits one batch into segments at special live images. A special image
 * forms its own segment (revoked images right after it stay with it, in
 * order), except a special image that is the batch's last live image and
 * follows a segment of plain live images: it joins that segment as the
 * album's last message.
 */
function batchToItems(batch: MessageItem[]): TimelineItem[] {
  let lastLiveIndex = -1;
  batch.forEach((item, index) => {
    if (!item.message.is_revoked) lastLiveIndex = index;
  });

  const segments: MessageItem[][] = [];
  let current: MessageItem[] = [];
  const flush = () => {
    if (current.length > 0) segments.push(current);
    current = [];
  };

  batch.forEach((item, index) => {
    const message = item.message;
    if (message.is_revoked) {
      current.push(item);
      return;
    }
    if (isSpecialLive(message)) {
      const currentLive = current.filter((entry) => !entry.message.is_revoked);
      const canJoinAsLast =
        index === lastLiveIndex &&
        currentLive.length >= 1 &&
        currentLive.every((entry) => !isSpecialLive(entry.message));
      if (canJoinAsLast) {
        current.push(item);
        flush();
      } else {
        flush();
        // Stays open for revoked images that follow it; the next plain
        // live image flushes it first (see below).
        current = [item];
      }
      return;
    }
    if (current.some((entry) => isSpecialLive(entry.message))) flush();
    current.push(item);
  });
  flush();

  return segments.flatMap(segmentToItems);
}

export function groupAlbumItems(items: TimelineItem[]): TimelineItem[] {
  const result: TimelineItem[] = [];
  let batch: MessageItem[] = [];

  const flushBatch = () => {
    if (batch.length > 0) result.push(...batchToItems(batch));
    batch = [];
  };

  for (const item of items) {
    if (item.kind !== 'message' || !isAlbumCandidate(item.message)) {
      flushBatch();
      result.push(item);
      continue;
    }
    const anchor = batch[0]?.message;
    const previous = batch[batch.length - 1];
    const continuesBatch =
      anchor !== undefined &&
      previous !== undefined &&
      item.message.is_from_me === anchor.is_from_me &&
      item.message.sender_jid === anchor.sender_jid &&
      item.timestampMs - previous.timestampMs <= ALBUM_MAX_GAP_MS;
    if (!continuesBatch) flushBatch();
    batch.push(item);
  }
  flushBatch();
  return result;
}
