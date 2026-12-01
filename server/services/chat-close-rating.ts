import {normalizeArabicDigits} from '../../shared/whatsapp-identity.ts';
import {scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {
  claimQueuedRating,
  deleteSetting,
  expireChatCloseRatings,
  failRatingPrompt,
  getAccountRatingRows,
  getFirstEnabledConnectionId,
  getUserRatingRows,
  hasPendingChatCloseRating,
  hasRecordedRatingReply,
  insertQueuedRating,
  listQueuedRatingEvents,
  listRatingConnectionIds,
  listGowaConnections,
  listUsersCloseRatingSummaries,
  markRatingPromptSent,
  migrateLegacySettingToPairs,
  recordPendingRating,
  getAccountAliases,
  getSetting,
  getUserById,
  isChatBlocked,
  queryAll,
  setSetting,
  upsertCachedMessages,
} from '../db.ts';
import {GowaError, gowaFetch} from '../gowa-client.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import {recordChatActionEvent} from '../db/lifecycle-repo.ts';

const RATING_WINDOW_MS = 48 * 60 * 60 * 1000;
export const DEFAULT_RATING_PROMPT =
  'شكرًا لتواصلك معنا. قيّم الخدمة بإرسال رقم من 1 إلى 5 (5 = ممتاز).\nThanks for contacting us. Rate our service from 1 to 5 (5 = excellent).';

// Review re-check 1 — close-rating settings live under the
// (connection, device) pair, like business hours: the key is
// `close_rating_enabled:<connection>::<device>`. A bare legacy key
// (`close_rating_enabled:<device>`, no connection) is the pre-migration
// shape only — reads/writes below never create one.
function ratingSettingKey(deviceId: string, connectionId = ''): string {
  return connectionId
    ? `close_rating_enabled:${scopedDeviceKey(connectionId, deviceId)}`
    : `close_rating_enabled:${deviceId}`;
}

function ratingPromptKey(deviceId: string, connectionId = ''): string {
  return connectionId
    ? `close_rating_prompt:${scopedDeviceKey(connectionId, deviceId)}`
    : `close_rating_prompt:${deviceId}`;
}

/**
 * Review re-check 1 — owners of a device's legacy settings: the
 * connections owning this device's rating rows, plus the pair being
 * accessed, else the first enabled connection. The legacy value was
 * device-wide, so every owner pair inherits it on migration — then the
 * pairs diverge independently.
 */
function ratingSettingOwners(deviceId: string, connectionId = ''): string[] {
  const owners = new Set<string>(listRatingConnectionIds(deviceId));
  if (connectionId) owners.add(connectionId);
  if (owners.size === 0) {
    const first = getFirstEnabledConnectionId();
    if (first) owners.add(first);
  }
  return [...owners];
}

/** Copy a legacy device-scoped value to its owner pairs (no-op when absent). */
function migrateLegacyRatingSettings(deviceId: string, connectionId = ''): void {
  const owners = ratingSettingOwners(deviceId, connectionId);
  migrateLegacySettingToPairs(
    ratingSettingKey(deviceId),
    (owner) => ratingSettingKey(deviceId, owner),
    owners,
  );
  migrateLegacySettingToPairs(
    ratingPromptKey(deviceId),
    (owner) => ratingPromptKey(deviceId, owner),
    owners,
  );
}

/**
 * Review re-check 1 — eager migration for every legacy device-scoped
 * rating key in the settings table (run at server boot, after the
 * connection backfill). A device's value lands on its owner pairs;
 * devices with no rows land on the first enabled connection.
 */
export function migrateLegacyCloseRatingSettings(): void {
  const rows = queryAll<{key: string}>(
    `SELECT key FROM settings WHERE key LIKE 'close_rating_enabled:%' OR key LIKE 'close_rating_prompt:%'`,
  );
  const devices = new Set<string>();
  for (const {key} of rows) {
    const deviceId = key.replace(/^close_rating_(enabled|prompt):/, '');
    if (deviceId && !deviceId.includes('::')) devices.add(deviceId);
  }
  for (const deviceId of devices) migrateLegacyRatingSettings(deviceId);
}

function isCloseRatingEnabled(deviceId: string, connectionId = ''): boolean {
  migrateLegacyRatingSettings(deviceId, connectionId);
  // Transitional '' scope (unbound close: the device was unknown
  // locally, so the close route could not stamp a connection): the pair
  // the settings route would have resolved to — the single enabled
  // connection, if exactly one exists (the spec S2 exception). With
  // two or more enabled connections '' reads the legacy key, which the
  // migration above already consumed, so it fails closed to disabled.
  const effective = connectionId || singleEnabledConnectionId();
  return getSetting(ratingSettingKey(deviceId, effective)) === 'true';
}

/** The single enabled connection, or '' when there is not exactly one. */
function singleEnabledConnectionId(): string {
  const enabled = listGowaConnections().filter((c) => c.enabled);
  return enabled.length === 1 ? enabled[0].id : '';
}

export function getRatingPrompt(
  deviceId: string,
  connectionId = '',
): {prompt: string; isCustom: boolean} {
  migrateLegacyRatingSettings(deviceId, connectionId);
  const effective = connectionId || singleEnabledConnectionId();
  const stored = (getSetting(ratingPromptKey(deviceId, effective)) ?? '').trim();
  if (stored && stored !== DEFAULT_RATING_PROMPT) {
    return {prompt: stored, isCustom: true};
  }
  return {prompt: DEFAULT_RATING_PROMPT, isCustom: false};
}

export function getAccountCloseRatings(deviceId: string, connectionId = '') {
  migrateLegacyRatingSettings(deviceId, connectionId);
  const {summary, recent, byUser} = getAccountRatingRows(deviceId, connectionId);

  const {prompt, isCustom} = getRatingPrompt(deviceId, connectionId);

  return {
    enabled: isCloseRatingEnabled(deviceId, connectionId),
    webhook_configured: Boolean(process.env.GOWA_WEBHOOK_SECRET?.trim()),
    prompt_message: prompt,
    default_prompt: DEFAULT_RATING_PROMPT,
    is_custom_prompt: isCustom,
    ...summary,
    by_user: byUser,
    recent,
  };
}

export function updateAccountCloseRatingSettings(
  deviceId: string,
  patch: {enabled?: boolean; prompt_message?: string},
  connectionId = '',
) {
  migrateLegacyRatingSettings(deviceId, connectionId);
  if (patch.enabled !== undefined) {
    setSetting(ratingSettingKey(deviceId, connectionId), String(patch.enabled));
  }
  if (patch.prompt_message !== undefined) {
    const clean = patch.prompt_message.trim();
    if (!clean || clean === DEFAULT_RATING_PROMPT) {
      deleteSetting(ratingPromptKey(deviceId, connectionId));
    } else {
      setSetting(ratingPromptKey(deviceId, connectionId), clean);
    }
  }
  return getAccountCloseRatings(deviceId, connectionId);
}

export function setAccountCloseRatingEnabled(deviceId: string, enabled: boolean, connectionId = '') {
  return updateAccountCloseRatingSettings(deviceId, {enabled}, connectionId);
}

export {listUsersCloseRatingSummaries};

export function getUserCloseRatings(userId: number) {
  const user = getUserById(userId);
  if (!user) {
    throw new GowaError(404, 'NOT_FOUND', 'المستخدم غير موجود');
  }
  const aliases = getAccountAliases();
  const {summary, recentRows, byAccountRows} = getUserRatingRows(userId);

  return {
    user_id: user.id,
    display_name: user.display_name,
    count: summary.count,
    average: summary.average,
    by_account: byAccountRows.map((row) => ({
      ...row,
      device_name: aliases[row.device_id] || row.device_id,
    })),
    recent: recentRows.map((row) => ({
      ...row,
      device_name: aliases[row.device_id] || row.device_id,
    })),
  };
}

export {expireChatCloseRatings};

export function queueChatCloseRating(
  deviceId: string,
  chatJid: string,
  closedEventId: number,
  nowMs: number,
  attribution?: {
    ratedUserId?: number | null;
    ratedUserName?: string;
    closedByUserId?: number | null;
  },
  // Stage 6 (F3): the connection the closed chat lives on — the queued
  // rating, its expiry and the block check are all scoped to it.
  connectionId = '',
): void {
  if (!/@(s\.whatsapp\.net|lid)$/.test(chatJid) ||
      !isCloseRatingEnabled(deviceId, connectionId) ||
      isChatBlocked(deviceId, chatJid, connectionId)) return;

  expireChatCloseRatings(deviceId, chatJid, connectionId);
  insertQueuedRating(deviceId, chatJid, closedEventId, nowMs + RATING_WINDOW_MS, attribution, connectionId);
}

export async function sendChatCloseRatingPrompt(closedEventId: number): Promise<'sent' | 'failed' | undefined> {
  const target = claimQueuedRating(closedEventId, Date.now());
  if (!target) return;
  const {connection_id: connectionId, device_id: deviceId, chat_jid: chatJid} = target;
  if (!isCloseRatingEnabled(deviceId, connectionId) || isChatBlocked(deviceId, chatJid, connectionId)) {
    expireChatCloseRatings(deviceId, chatJid, connectionId);
    return;
  }
  const {prompt} = getRatingPrompt(deviceId, connectionId);
  const sentAt = Date.now();
  let messageId: string;

  try {
    const sent = await gowaFetch<{message_id: string}>('/send/message', {
      method: 'POST',
      deviceId,
      connectionId: resolveRoutingConnectionId(deviceId, connectionId),
      timeoutMs: 5_000,
      body: {phone: chatJid, message: prompt},
    });
    if (!sent?.message_id) throw new Error('Missing gateway message ID');
    messageId = sent.message_id;
  } catch {
    failRatingPrompt(closedEventId);
    return 'failed';
  }
  markRatingPromptSent(closedEventId, messageId, sentAt, Date.now() + RATING_WINDOW_MS);

  upsertCachedMessages(deviceId, chatJid, [{
    id: messageId,
    chat_jid: chatJid,
    sender_jid: 'me',
    content: prompt,
    timestamp: new Date(sentAt).toISOString(),
    is_from_me: true,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
  }], {connectionId});
  return 'sent';
}

export async function resumeQueuedChatCloseRatings(): Promise<void> {
  const rows = listQueuedRatingEvents(Date.now());
  for (const {closed_event_id: eventId} of rows) await sendChatCloseRatingPrompt(eventId);
}

export {hasPendingChatCloseRating};

interface RatingMessage {
  id: string;
  text: string;
  mediaType: string;
  timestampMs: number;
  replyToId?: string;
  contextMetadata?: string;
}

function quotedMessageId(message: RatingMessage): string | undefined {
  if (message.replyToId || !message.contextMetadata) return message.replyToId;
  try {
    const context = JSON.parse(message.contextMetadata) as {replied_to_id?: unknown} | null;
    return typeof context?.replied_to_id === 'string' ? context.replied_to_id : undefined;
  } catch {
    return undefined;
  }
}

export function captureChatCloseRating(
  deviceId: string,
  chatJid: string,
  message: RatingMessage,
  actorName?: string,
  // Stage 6 (F1/F3): the connection the message arrived on. The pending
  // rating, the recorded reply and the block check are all scoped to it;
  // '' is the pre-migration scope only.
  connectionId = '',
): 'recorded' | 'duplicate' | undefined {
  if (!message.id || message.mediaType) return;
  const number = /^([1-5])(?:\s*\/\s*5)?$/u.exec(normalizeArabicDigits(message.text.trim()))?.[1];
  if (!number) return;
  const score = Number(number);

  if (hasRecordedRatingReply(deviceId, chatJid, message.id, connectionId)) return 'duplicate';

  if (!message.timestampMs || isChatBlocked(deviceId, chatJid, connectionId)) return;
  const now = Date.now();
  const quote = quotedMessageId(message) ?? null;
  const recorded = recordPendingRating({
    score, messageId: message.id, deviceId, chatJid, now, timestampMs: message.timestampMs, quote,
    connectionId,
  });
  if (!recorded) return undefined;
  // P2-11: the submitted rating shows as a system line in the chat
  // timeline. The score travels in the event note; the line text renders
  // it as "5/5" and the note sub-line stays hidden for this type.
  recordChatActionEvent({
    deviceId,
    chatJid,
    connectionId,
    eventType: 'rating_submitted',
    actorUserId: null,
    actorName: (actorName ?? '').trim(),
    note: String(score),
  });
  return 'recorded';
}

export function buildCloseRatingUpdatedEvent(deviceId: string, connectionId = '') {
  return {
    code: 'CHAT_CLOSE_RATING_UPDATED',
    message: 'updated',
    device_id: deviceId,
    ...(connectionId ? {connection_id: connectionId} : {}),
    result: {device_id: deviceId},
  };
}
