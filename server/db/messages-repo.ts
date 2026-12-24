import {getChatDeviceState, getDeletedChat} from './chat-states-repo.ts';
import {db, parseTimestampMs, queryAll, queryOne, withImmediateTransaction} from './connection.ts';

// =========================================================================
// Cached Messages, Revocation Preservation & Per-User Isolated Unread Counts
// =========================================================================
export interface CachedReactionLike {
  emoji: string;
  sender_jid: string;
  sender_display_name?: string;
  is_from_me: boolean;
  timestamp: string;
}

export const REMOTE_REACTION_GRACE_MS = 30_000;

interface StoredReactionChange {
  message_id: string;
  emoji: string;
  sender_jid: string;
  sender_display_name: string | null;
  is_from_me: number;
  timestamp_ms: number;
}

function reactionActor(reaction: {sender_jid: string; is_from_me: boolean | number}): string {
  if (reaction.is_from_me) return 'me';
  return reaction.sender_jid.toLowerCase().replace(/:\d+(?=@)/, '').replace(/@c\.us$/, '@s.whatsapp.net');
}

export function storeMessageReaction(
  deviceId: string,
  chatJid: string,
  messageId: string,
  reaction: CachedReactionLike,
  connectionId = '',
): boolean {
  const actor = reactionActor(reaction);
  const timestampMs = parseTimestampMs(reaction.timestamp);
  const cachedReactions = getCachedMessage(deviceId, chatJid, messageId, connectionId)?.reactions;
  if (cachedReactions?.some((cached) =>
    reactionActor(cached) === actor && parseTimestampMs(cached.timestamp) > timestampMs,
  )) return false;

  const update = db.prepare(
    `INSERT INTO message_reaction_changes
       (connection_id, device_id, chat_jid, message_id, actor, emoji, sender_jid,
        sender_display_name, is_from_me, timestamp_ms, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (connection_id, device_id, chat_jid, message_id, actor) DO UPDATE SET
       emoji = excluded.emoji, sender_jid = excluded.sender_jid,
       sender_display_name = excluded.sender_display_name, is_from_me = excluded.is_from_me,
       timestamp_ms = excluded.timestamp_ms, received_at = excluded.received_at
     WHERE excluded.timestamp_ms > message_reaction_changes.timestamp_ms
        OR (excluded.timestamp_ms = message_reaction_changes.timestamp_ms
            AND excluded.emoji <> message_reaction_changes.emoji)`,
  ).run(
    connectionId, deviceId, chatJid, messageId, actor, reaction.emoji, reaction.sender_jid,
    reaction.sender_display_name ?? null, Number(reaction.is_from_me),
    timestampMs, Date.now(),
  );
  return Number(update.changes) > 0;
}

function mergeMessageReactions(
  snapshot: CachedReactionLike[] | undefined,
  changes: StoredReactionChange[],
): CachedReactionLike[] {
  const reactions = new Map((snapshot ?? []).filter((reaction) => reaction.emoji)
    .map((reaction) => [reactionActor(reaction), reaction]));
  for (const change of changes) {
    const actor = reactionActor(change);
    const upstream = reactions.get(actor);
    if (upstream && parseTimestampMs(upstream.timestamp) > change.timestamp_ms) continue;
    if (!change.emoji) {
      reactions.delete(actor);
      continue;
    }
    reactions.set(actor, {
      emoji: change.emoji,
      sender_jid: change.sender_jid,
      sender_display_name: change.sender_display_name ?? upstream?.sender_display_name,
      is_from_me: Boolean(change.is_from_me),
      timestamp: new Date(change.timestamp_ms).toISOString(),
    });
  }
  return [...reactions.values()];
}

export interface CachedMessagePayload {
  id: string;
  chat_jid: string;
  sender_jid: string;
  sender_display_name?: string;
  content: string;
  timestamp: string;
  is_from_me: boolean;
  media_type: string;
  reactions?: CachedReactionLike[];
  context_metadata?: string;
  filename: string;
  url: string;
  file_length: number;
  is_revoked?: boolean;
  revoked_at?: string;
  revoked_by?: string;
  // P2-7: set only by a real MESSAGE_EDITED event (the gateway sends no
  // edit history). Absent/false on every message that was never edited.
  is_edited?: boolean;
  edited_at?: string;
}

interface CachedMessageRow {
  device_id: string;
  chat_jid: string;
  id: string;
  seq: number;
  sender_jid: string;
  sender_display_name: string;
  content: string;
  timestamp: string;
  timestamp_ms: number;
  is_from_me: number;
  media_type: string;
  reactions_json: string;
  context_metadata: string;
  filename: string;
  url: string;
  file_length: number;
  is_revoked: number;
  revoked_at: string | null;
  revoked_by: string | null;
  is_edited: number;
  edited_at: string | null;
  is_unread_candidate: number;
  cached_at: number;
  updated_at: number;
}

/**
 * Task 3.9 (D12): the next global message sequence. MUST be called
 * inside an immediate transaction (see upsertCachedMessages): the
 * write lock is then already held, so a second writer blocks on
 * BEGIN IMMEDIATE until this transaction commits and cannot compute
 * the same MAX. Called before the lock, two writers could both read
 * the same MAX and insert the same seq.
 *
 * Honest scope: that race cannot happen in the current single-process
 * deployment — every writer is synchronous, so no second writer can
 * interleave between the MAX and the INSERT. The UNIQUE(seq) index is
 * defense in depth for a second process or an async rewrite.
 */
function nextMessageSeq(): number {
  const row = queryOne<{max_seq: number | null}>('SELECT MAX(seq) AS max_seq FROM cached_messages');
  return (row?.max_seq ?? 0) + 1;
}

function rowToMessagePayload(row: CachedMessageRow): CachedMessagePayload {
  let reactions: CachedReactionLike[] | undefined;
  try {
    const parsed = JSON.parse(row.reactions_json) as CachedReactionLike[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      reactions = parsed;
    }
  } catch {
    reactions = undefined;
  }
  return {
    id: row.id,
    chat_jid: row.chat_jid,
    sender_jid: row.sender_jid,
    sender_display_name: row.sender_display_name || undefined,
    content: row.content,
    timestamp: row.timestamp,
    is_from_me: row.is_from_me === 1,
    media_type: row.media_type,
    reactions,
    context_metadata: row.context_metadata || undefined,
    filename: row.filename,
    url: row.url,
    file_length: row.file_length,
    is_revoked: row.is_revoked === 1 ? true : undefined,
    revoked_at: row.revoked_at || undefined,
    revoked_by: row.revoked_by || undefined,
    is_edited: row.is_edited === 1 ? true : undefined,
    edited_at: row.edited_at || undefined,
  };
}

const CACHED_MESSAGE_COLUMNS = `
  device_id, chat_jid, id, seq,
  sender_jid, sender_display_name, content, timestamp, timestamp_ms,
  is_from_me, media_type, reactions_json, context_metadata,
  filename, url, file_length,
  is_revoked, revoked_at, revoked_by,
  is_edited, edited_at,
  is_unread_candidate, cached_at, updated_at
`;

export function getCachedMessage(
  deviceId: string,
  chatJid: string,
  messageId: string,
  connectionId = '',
): CachedMessagePayload | null {
  if (!deviceId || !chatJid || !messageId) return null;
  const row = queryOne<CachedMessageRow>(
    `SELECT ${CACHED_MESSAGE_COLUMNS} FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND id = ?`,
    connectionId,
    deviceId,
    chatJid,
    messageId,
  );
  return row ? rowToMessagePayload(row) : null;
}

/**
 * Does this (connection, device, chat) already have a conversation on
 * record? "Existing" for the chats:create gate means EITHER a cached
 * message row (revoked rows count — the conversation happened) OR a
 * chat_sync_state row with a real last-message timestamp (history was
 * synced even if the message cache was later pruned). A deleted chat
 * has both purged, so re-opening it counts as starting a new chat.
 * Limits: identity is the exact JID — a person known only under an
 * @lid JID is "new" when addressed by phone JID (and vice versa), and
 * a chat that exists on WhatsApp/the gateway but was never synced
 * into this database is also "new" here.
 */
export function hasExistingChatHistory(
  connectionId: string,
  deviceId: string,
  chatJid: string,
): boolean {
  if (!deviceId || !chatJid) return false;
  const row = queryOne<{found: number}>(
    `SELECT EXISTS(
       SELECT 1 FROM cached_messages
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
     ) OR EXISTS(
       SELECT 1 FROM chat_sync_state
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
         AND last_message_ms > 0
     ) AS found`,
    connectionId,
    deviceId,
    chatJid,
    connectionId,
    deviceId,
    chatJid,
  );
  return row?.found === 1;
}

export function upsertCachedMessages(
  deviceId: string,
  chatJid: string,
  messages: CachedMessagePayload[],
  options?: {
    markUnreadCandidate?: boolean;
    minUnreadTimestampMs?: number;
    connectionId?: string;
  },
): void {
  if (!deviceId || !chatJid || messages.length === 0) return;
  const connectionId = options?.connectionId ?? '';
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const selectStmt = db.prepare(
    `SELECT ${CACHED_MESSAGE_COLUMNS} FROM cached_messages WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND id = ?`,
  );
  const upsertStmt = db.prepare(`
    INSERT INTO cached_messages (
      connection_id, device_id, chat_jid, id, seq,
      sender_jid, sender_display_name, content, timestamp, timestamp_ms,
      is_from_me, media_type, reactions_json, context_metadata,
      filename, url, file_length,
      is_revoked, revoked_at, revoked_by,
      is_edited, edited_at,
      is_unread_candidate, cached_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection_id, device_id, chat_jid, id) DO UPDATE SET
      sender_jid = excluded.sender_jid,
      sender_display_name = excluded.sender_display_name,
      content = excluded.content,
      timestamp = excluded.timestamp,
      timestamp_ms = excluded.timestamp_ms,
      is_from_me = excluded.is_from_me,
      media_type = excluded.media_type,
      reactions_json = excluded.reactions_json,
      context_metadata = excluded.context_metadata,
      filename = excluded.filename,
      url = excluded.url,
      file_length = excluded.file_length,
      is_revoked = excluded.is_revoked,
      revoked_at = excluded.revoked_at,
      revoked_by = excluded.revoked_by,
      is_edited = excluded.is_edited,
      edited_at = excluded.edited_at,
      is_unread_candidate = excluded.is_unread_candidate,
      updated_at = excluded.updated_at
  `);

  let persistedAny = false;
  // Task 3.7 (D8): an immediate transaction (re-entrant — nested use
  // becomes a SAVEPOINT) so this composes inside the send / inbound
  // atomic blocks instead of owning a deferred BEGIN.
  withImmediateTransaction(() => {
    // Task 3.9 (D12): the MAX is computed here, after the write lock
    // is acquired — see nextMessageSeq().
    let seqCursor = nextMessageSeq();
    for (const msg of messages) {
      if (!msg.id) continue;
      persistedAny = true;
      const existing = selectStmt.get(connectionId, deviceId, chatJid, msg.id) as CachedMessageRow | undefined;

      const ts = msg.timestamp || existing?.timestamp || nowIso;
      const tsMs = parseTimestampMs(ts) || existing?.timestamp_ms || nowMs;
      const incomingMediaType = msg.media_type === 'revoked' ? '' : msg.media_type || '';
      const incomingRevoked =
        Boolean(msg.is_revoked) || msg.media_type === 'revoked';

      const existingHasPayload = Boolean(
        existing &&
          (existing.content.trim() ||
            existing.media_type.trim() ||
            existing.url.trim() ||
            existing.filename.trim()),
      );
      const incomingHasPayload = Boolean(
        msg.content?.trim() || incomingMediaType.trim() || msg.url?.trim() || msg.filename?.trim(),
      );

      // If a previously populated message suddenly returns completely empty from GOWA,
      // treat it as revoked while preserving original content/media.
      const disappearedContentRevoked = Boolean(existing && existingHasPayload && !incomingHasPayload);
      const finalIsRevoked =
        existing?.is_revoked === 1 || incomingRevoked || disappearedContentRevoked ? 1 : 0;

      const finalContent =
        msg.content?.trim() ? msg.content : existing?.content ?? msg.content ?? '';
      const finalMediaType =
        incomingMediaType.trim() ? incomingMediaType : existing?.media_type ?? '';
      const finalFilename = msg.filename?.trim() ? msg.filename : existing?.filename ?? '';
      const finalUrl = msg.url?.trim() ? msg.url : existing?.url ?? '';
      const finalFileLength =
        typeof msg.file_length === 'number' && msg.file_length > 0
          ? msg.file_length
          : existing?.file_length ?? 0;
      const finalContextMeta =
        msg.context_metadata?.trim() ? msg.context_metadata : existing?.context_metadata ?? '';
      const finalSenderDisplay =
        msg.sender_display_name?.trim()
          ? msg.sender_display_name
          : existing?.sender_display_name ?? '';
      const finalSenderJid = msg.sender_jid?.trim() ? msg.sender_jid : existing?.sender_jid ?? '';
      const finalReactionsJson =
        msg.reactions !== undefined
          ? JSON.stringify(msg.reactions)
          : existing?.reactions_json ?? '[]';
      const finalRevokedAt = finalIsRevoked
        ? existing?.revoked_at || msg.revoked_at || nowIso
        : null;
      const finalRevokedBy = finalIsRevoked
        ? existing?.revoked_by || msg.revoked_by || null
        : null;
      // P2-7: an edit flag is sticky — a later gateway list that carries no
      // edit info must not clear it, and a replay must not move the time
      // (the edit handler only passes the flag on a real, new edit).
      const finalIsEdited = msg.is_edited ? 1 : existing?.is_edited ?? 0;
      const finalEditedAt = msg.is_edited
        ? msg.edited_at || nowIso
        : existing?.edited_at ?? null;

      const isFromMe = msg.is_from_me ? 1 : existing?.is_from_me ?? 0;
      const qualifiesUnreadByTs =
        options?.minUnreadTimestampMs === undefined || tsMs > options.minUnreadTimestampMs;
      const shouldMarkUnread =
        !isFromMe &&
        !finalIsRevoked &&
        Boolean(options?.markUnreadCandidate) &&
        qualifiesUnreadByTs;
      const finalUnreadCandidate = existing?.is_unread_candidate === 1 || shouldMarkUnread ? 1 : 0;

      const seq = existing?.seq ?? seqCursor++;
      const cachedAt = existing?.cached_at ?? nowMs;

      upsertStmt.run(
        connectionId,
        deviceId,
        chatJid,
        msg.id,
        seq,
        finalSenderJid,
        finalSenderDisplay,
        finalContent,
        ts,
        tsMs,
        isFromMe,
        finalMediaType,
        finalReactionsJson,
        finalContextMeta,
        finalFilename,
        finalUrl,
        finalFileLength,
        finalIsRevoked,
        finalRevokedAt,
        finalRevokedBy,
        finalIsEdited,
        finalEditedAt,
        finalUnreadCandidate,
        cachedAt,
        nowMs,
      );
    }
    if (persistedAny) {
      db.prepare(`
        INSERT INTO chat_sync_state (
          connection_id, device_id, chat_jid, last_message_time, last_message_ms, needs_catchup, catchup_prev_ms, has_messages, updated_at
        )
        VALUES (?, ?, ?, '', 0, 0, 0, 1, ?)
        ON CONFLICT(connection_id, device_id, chat_jid) DO UPDATE SET
          has_messages = 1,
          updated_at = excluded.updated_at
      `).run(connectionId, deviceId, chatJid, nowMs);
    }
  });
}

export function markCachedMessageRevoked(
  deviceId: string,
  messageId: string,
  {chatJid, revokedBy, revokedAt, connectionId = ''}: {chatJid: string; revokedBy?: string; revokedAt?: string; connectionId?: string},
): void {
  if (!deviceId || !chatJid || !messageId) return;
  // Review fix (phase 3): a late revoke for a deleted chat is dropped
  // before the UPDATE — when it hits no row the fallback upsert below
  // would recreate the message as a revoked stub and resurrect the
  // chat. Same rule as the inbound guard: timestamp <= deleted_at_ms.
  //
  // Review fix (phase 3, re-review): the "now" default used to be
  // applied HERE, in the parameter list — before this guard. The
  // self-revoke API path passes no revokedAt at all, so every such
  // revoke was stamped "now" and always passed the guard, and the
  // fallback upsert recreated the deleted chat as a revoked stub. An
  // unparseable timestamp (parseTimestampMs is 0 for it) is treated as
  // late when a tombstone exists; "now" is filled in only after the
  // guard passes, below.
  const tombstone = getDeletedChat(connectionId, deviceId, chatJid);
  if (tombstone && parseTimestampMs(revokedAt) <= tombstone.deleted_at_ms) return;
  const effectiveRevokedAt = revokedAt || new Date().toISOString();
  const updated = db.prepare(
    `UPDATE cached_messages SET is_revoked = 1,
       revoked_at = COALESCE(revoked_at, ?), revoked_by = COALESCE(revoked_by, ?), updated_at = ?
     WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND id = ?`,
  ).run(effectiveRevokedAt, revokedBy || null, Date.now(), connectionId, deviceId, chatJid, messageId);
  if (updated.changes) return;

  upsertCachedMessages(deviceId, chatJid, [{
    id: messageId,
    chat_jid: chatJid,
    sender_jid: revokedBy || '',
    content: '',
    timestamp: effectiveRevokedAt,
    is_from_me: false,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
    is_revoked: true,
    revoked_at: effectiveRevokedAt,
    revoked_by: revokedBy,
  }], {connectionId});
}

export function syncAndMergeChatMessages(
  deviceId: string,
  chatJid: string,
  liveMessages: CachedMessagePayload[],
  opts: {offset: number; limit?: number; search?: string; mediaOnly?: boolean; connectionId?: string},
): {messages: CachedMessagePayload[]; injectedCount: number; rawCount: number} {
  const connectionId = opts.connectionId ?? '';
  const deviceState = getChatDeviceState(deviceId, chatJid, connectionId);
  const clearedBeforeMs = deviceState?.cleared_before_ms ?? 0;
  const effectiveLiveMessages =
    clearedBeforeMs > 0
      ? liveMessages.filter((m) => parseTimestampMs(m.timestamp) > clearedBeforeMs)
      : liveMessages;

  upsertCachedMessages(deviceId, chatJid, effectiveLiveMessages, {connectionId});

  const pageLimit = opts.limit ?? 40;
  const hasMoreOlderLivePages = liveMessages.length >= pageLimit;
  const liveIds = new Set(effectiveLiveMessages.map((m) => m.id));
  const timestamps = effectiveLiveMessages
    .map((m) => parseTimestampMs(m.timestamp))
    .filter((t) => t > 0);
  const minLiveTs = timestamps.length > 0 ? Math.min(...timestamps) : 0;
  const maxLiveTs = timestamps.length > 0 ? Math.max(...timestamps) : 0;

  // On the top page (offset === 0, unfiltered), any previously cached message that should
  // have appeared in this window (or anywhere when all live messages fit on page 0)
  // that disappeared from GOWA's response was deleted/revoked on WhatsApp.
  if (
    opts.offset === 0 &&
    !opts.search &&
    !opts.mediaOnly &&
    (minLiveTs > 0 || !hasMoreOlderLivePages)
  ) {
    const recentCached =
      hasMoreOlderLivePages && minLiveTs > 0
        ? queryAll<{id: string; is_revoked: number}>(
            `SELECT id, is_revoked FROM cached_messages
             WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND timestamp_ms >= ? AND timestamp_ms > ?`,
            connectionId,
            deviceId,
            chatJid,
            minLiveTs,
            clearedBeforeMs,
          )
        : queryAll<{id: string; is_revoked: number}>(
            `SELECT id, is_revoked FROM cached_messages
             WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND timestamp_ms > ?`,
            connectionId,
            deviceId,
            chatJid,
            clearedBeforeMs,
          );

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const markMissingStmt = db.prepare(
      `UPDATE cached_messages
       SET is_revoked = 1,
           revoked_at = COALESCE(revoked_at, ?),
           updated_at = ?
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND id = ? AND is_revoked = 0`,
    );
    for (const row of recentCached) {
      if (!liveIds.has(row.id) && row.is_revoked === 0) {
        markMissingStmt.run(nowIso, nowMs, connectionId, deviceId, chatJid, row.id);
      }
    }
  }

  // Enrich live messages with preserved cached data & is_revoked flag
  const cachedById = new Map<string, CachedMessageRow>();
  const reactionChangesById = new Map<string, StoredReactionChange[]>();
  if (effectiveLiveMessages.length > 0) {
    const ids = JSON.stringify([...liveIds]);
    const cachedPage = queryAll<CachedMessageRow>(
      `SELECT ${CACHED_MESSAGE_COLUMNS} FROM cached_messages
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND timestamp_ms > ?
         AND id IN (SELECT value FROM json_each(?))`,
      connectionId,
      deviceId,
      chatJid,
      clearedBeforeMs,
      ids,
    );
    for (const row of cachedPage) cachedById.set(row.id, row);
    const changes = queryAll<StoredReactionChange>(
      `SELECT message_id, emoji, sender_jid, sender_display_name, is_from_me, timestamp_ms
       FROM message_reaction_changes
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ?
         AND message_id IN (SELECT value FROM json_each(?))
         AND (is_from_me = 1 OR received_at >= ?)`,
      connectionId, deviceId, chatJid, ids, Date.now() - REMOTE_REACTION_GRACE_MS,
    );
    for (const change of changes) {
      const existing = reactionChangesById.get(change.message_id);
      if (existing) existing.push(change);
      else reactionChangesById.set(change.message_id, [change]);
    }
  }

  const merged: CachedMessagePayload[] = effectiveLiveMessages.map((msg) => {
    const cached = cachedById.get(msg.id);
    if (!cached) return msg;
    const payload = rowToMessagePayload(cached);
    const reactionChanges = reactionChangesById.get(msg.id);
    return {
      ...msg,
      content: payload.content || msg.content,
      media_type: payload.media_type || msg.media_type,
      filename: payload.filename || msg.filename,
      url: payload.url || msg.url,
      file_length: payload.file_length || msg.file_length,
      context_metadata: payload.context_metadata || msg.context_metadata,
      sender_display_name: msg.sender_display_name || payload.sender_display_name,
      reactions: reactionChanges
        ? mergeMessageReactions(msg.reactions ?? payload.reactions, reactionChanges)
        : msg.reactions ?? payload.reactions,
      is_revoked: payload.is_revoked,
      revoked_at: payload.revoked_at,
      revoked_by: payload.revoked_by,
      // P2-7: the gateway never sends edit flags — the cached row is the
      // only source, so an edited message keeps its badge after a refetch.
      is_edited: payload.is_edited ?? msg.is_edited,
      edited_at: payload.edited_at ?? msg.edited_at,
    };
  });

  // Inject locally preserved revoked messages that GOWA omitted from its list
  let injectedCount = 0;
  let missingRevokedRows: CachedMessageRow[] = [];
  if (opts.offset === 0 && !opts.search && !opts.mediaOnly) {
    missingRevokedRows =
      hasMoreOlderLivePages && minLiveTs > 0
        ? queryAll<CachedMessageRow>(
            `SELECT ${CACHED_MESSAGE_COLUMNS} FROM cached_messages
             WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND is_revoked = 1 AND timestamp_ms >= ? AND timestamp_ms > ?`,
            connectionId,
            deviceId,
            chatJid,
            minLiveTs,
            clearedBeforeMs,
          )
        : queryAll<CachedMessageRow>(
            `SELECT ${CACHED_MESSAGE_COLUMNS} FROM cached_messages
             WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND is_revoked = 1 AND timestamp_ms > ?
             ORDER BY timestamp_ms DESC LIMIT 50`,
            connectionId,
            deviceId,
            chatJid,
            clearedBeforeMs,
          );
  } else if (minLiveTs > 0 && maxLiveTs > 0) {
    missingRevokedRows = queryAll<CachedMessageRow>(
      `SELECT ${CACHED_MESSAGE_COLUMNS} FROM cached_messages
       WHERE connection_id = ? AND device_id = ? AND chat_jid = ? AND is_revoked = 1
         AND timestamp_ms >= ? AND timestamp_ms <= ? AND timestamp_ms > ?`,
      connectionId,
      deviceId,
      chatJid,
      minLiveTs,
      maxLiveTs,
      clearedBeforeMs,
    );
  }

  const normalizedSearch = opts.search?.trim().toLowerCase() || '';
  for (const row of missingRevokedRows) {
    if (liveIds.has(row.id)) continue;
    if (opts.mediaOnly && !row.media_type.trim()) continue;
    if (
      normalizedSearch &&
      !row.content.toLowerCase().includes(normalizedSearch) &&
      !row.filename.toLowerCase().includes(normalizedSearch)
    ) {
      continue;
    }
    merged.push(rowToMessagePayload(row));
    injectedCount += 1;
  }

  merged.sort((a, b) => parseTimestampMs(b.timestamp) - parseTimestampMs(a.timestamp));
  return {messages: merged, injectedCount, rawCount: liveMessages.length};
}

// Phase 2 split (2.3): read-state/watermark functions live in
// `./messages-read-repo.ts`; re-exported here so the existing direct
// importers (`server/services/chat-lifecycle.ts`,
// `tests/closed-chat-reopen.test.ts`, `tests/phase5-preview.test.ts`) keep
// working unchanged.
export {
  clearChatCatchup,
  getChatsMessagePresenceMap,
  getGroupUnreadSummaryForUser,
  getLastMessagePreviews,
  getUnreadCountsForUser,
  listCachedCustomerMessagesSince,
  listCachedCustomerMessagesSinceMany,
  listPendingCatchupChats,
  markChatReadForUser,
  markChatUnreadForUser,
  setChatMessagePresence,
  syncChatWatermarks,
  type CachedCustomerMessageRow,
  type CachedCustomerMessagesSinceRow,
  type CachedCustomerMessagesSinceTarget,
  type LastMessagePreview,
  type PendingCatchupChat,
} from './messages-read-repo.ts';
