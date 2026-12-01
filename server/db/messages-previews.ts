/**
 * Last-message previews for a page of chats.
 *
 * Split from `server/db/messages-read-repo.ts` (phase 5, task 5.4 / A4):
 * one responsibility per module; `messages-read-repo.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import {type SQLInputValue} from 'node:sqlite';
import {queryAll} from './connection.ts';
import {scopedChatKey} from '../../shared/gateway-identity.ts';
import {isScopedChatRefList, scopedChatTripleParams, type ScopedChatRef} from './scoped-read.ts';

export interface LastMessagePreview {
  text: string;
  media_type: string;
}

/**
 * Last-message preview for a page of chats (P2-2), from the local
 * `cached_messages` cache — ONE batched statement for the whole page, never
 * one query per chat (no N+1). The latest row per (device, chat) wins
 * (timestamp_ms, then insertion seq); revoked rows are skipped so a revoked
 * message's text never leaks into the list, and rows with neither text nor
 * media are skipped so the preview never lands on a blank row.
 *
 * Split (phase 5, task 5.4): the scoped and bare branches are named
 * helpers below; this function only dispatches on the key shape.
 */
export function getLastMessagePreviews(
  chats: ScopedChatRef[],
): Map<string, LastMessagePreview> {
  if (chats.length === 0) return new Map<string, LastMessagePreview>();
  return isScopedChatRefList(chats) ? previewScoped(chats) : previewBare(chats);
}

// Phase 5 (multi-gateway): scoped keys match the exact triples plus the
// transitional ('', device, chat) triples (see scoped-read.ts). The two
// scopes are disjoint row sets, so the preview is the latest row across
// both scopes (timestamp_ms, then seq) for each requested scoped key.
function previewScoped(chats: ScopedChatRef[]): Map<string, LastMessagePreview> {
  const result = new Map<string, LastMessagePreview>();
  const triple = scopedChatTripleParams(chats);
  if (!triple) return result;
  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    content: string;
    media_type: string;
    timestamp_ms: number;
  }>(
    `SELECT connection_id, device_id, chat_jid, content, media_type, timestamp_ms
     FROM (
       SELECT connection_id, device_id, chat_jid, content, media_type, timestamp_ms,
              ROW_NUMBER() OVER (
                PARTITION BY connection_id, device_id, chat_jid
                ORDER BY timestamp_ms DESC, seq DESC
              ) AS rn
       FROM cached_messages
       WHERE is_revoked = 0
         AND (content <> '' OR media_type <> '')
         AND (connection_id, device_id, chat_jid) IN (${triple.placeholders})
     )
     WHERE rn = 1 -- last-message-preview`,
    ...triple.params,
  );
  const best = new Map<string, {text: string; media_type: string; timestamp_ms: number}>();
  const consider = (
    key: string,
    row: {content: string; media_type: string; timestamp_ms: number},
  ): void => {
    const prev = best.get(key);
    const ts = Number(row.timestamp_ms) || 0;
    if (!prev || ts > prev.timestamp_ms) {
      best.set(key, {text: (row.content ?? '').trim(), media_type: row.media_type ?? '', timestamp_ms: ts});
    }
  };
  for (const row of rows) {
    if (row.connection_id) {
      consider(scopedChatKey(row.connection_id, row.device_id, row.chat_jid), row);
      continue;
    }
    for (const chat of chats) {
      if (chat.device_id === row.device_id && chat.chat_jid === row.chat_jid) {
        consider(scopedChatKey(chat.connection_id ?? '', chat.device_id, chat.chat_jid), row);
      }
    }
  }
  for (const [key, value] of best) {
    result.set(key, {text: value.text, media_type: value.media_type});
  }
  return result;
}

function previewBare(chats: ScopedChatRef[]): Map<string, LastMessagePreview> {
  const result = new Map<string, LastMessagePreview>();
  const uniqueDeviceIds = Array.from(new Set(chats.map((c) => c.device_id).filter(Boolean)));
  const uniqueChatJids = Array.from(new Set(chats.map((c) => c.chat_jid).filter(Boolean)));
  if (uniqueDeviceIds.length === 0 || uniqueChatJids.length === 0) return result;

  const devicePlaceholders = uniqueDeviceIds.map(() => '?').join(', ');
  const useJidFilter = uniqueChatJids.length <= 500;
  const jidClause = useJidFilter
    ? `AND chat_jid IN (${uniqueChatJids.map(() => '?').join(', ')})`
    : '';
  const params: SQLInputValue[] = [
    ...uniqueDeviceIds,
    ...(useJidFilter ? uniqueChatJids : []),
  ];

  const rows = queryAll<{
    connection_id: string;
    device_id: string;
    chat_jid: string;
    content: string;
    media_type: string;
  }>(
    `SELECT connection_id, device_id, chat_jid, content, media_type
     FROM (
       SELECT connection_id, device_id, chat_jid, content, media_type,
              ROW_NUMBER() OVER (
                PARTITION BY connection_id, device_id, chat_jid
                ORDER BY timestamp_ms DESC, seq DESC
              ) AS rn
       FROM cached_messages
       WHERE is_revoked = 0
         AND (content <> '' OR media_type <> '')
         AND device_id IN (${devicePlaceholders}) ${jidClause}
     )
     WHERE rn = 1 -- last-message-preview`,
    ...params,
  );
  // Bare callers pass no connection: rows are still keyed by their OWN
  // scoped triple (see lifecycle-repo.getChatLifecycleMap) — never by the
  // bare pair — so one preview per connection survives instead of the
  // latest across connections overwriting the rest.
  const requestedKeys = new Set(
    chats.map((c) => scopedChatKey(c.connection_id ?? '', c.device_id, c.chat_jid)),
  );
  for (const row of rows) {
    const key = scopedChatKey(row.connection_id ?? '', row.device_id, row.chat_jid);
    if (!requestedKeys.has(key)) continue;
    result.set(key, {text: (row.content ?? '').trim(), media_type: row.media_type ?? ''});
  }
  return result;
}
