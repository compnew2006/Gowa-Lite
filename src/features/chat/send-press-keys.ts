/**
 * F-NEW-1 — press keys retained per draft.
 *
 * One idempotency key per send PRESS, minted at the press — but a
 * MANUAL repress of the same draft after a timeout must reuse the
 * ORIGINAL key, or the server sees a new key and calls the gateway a
 * second time (the R1 scenario that still sent twice).
 *
 * The store is module-level on purpose: the forward dialog closes on
 * an `unknown` result and the chat actions hook unmounts on chat
 * switch, so a per-hook ref would lose the key exactly when the user
 * needs it (re-opening the forward dialog, or retyping the same text
 * after the draft was cleared). A later identical draft — same
 * connection, device, chat, and content identity — reuses the key;
 * a different draft mints a new one.
 *
 * Lifecycle: `releasePressKey` runs only on a CONFIRMED send
 * (status `sent`). An `unknown` or failed press KEEPS its key: the
 * server replays `unknown` (never resends) and re-attempts `failed`
 * under the same key. Releasing on success is what keeps a genuinely
 * new send of the same text a new send — otherwise the server would
 * replay the old `message_id` and the second message would never go
 * out.
 *
 * Entries are one UUID per distinct unsent draft and are deleted on
 * confirmed send, so the map stays small; no eviction is needed.
 */

const pressKeys = new Map<string, string>();

function scopeOf(parts: unknown[]): string {
  return JSON.stringify(parts);
}

/** Identity of a text draft: connection + device + chat + text + reply. */
export function textPressScope(
  connectionId: string,
  deviceId: string,
  chatJid: string,
  text: string,
  replyMessageId?: string,
  skipAgentSignature?: boolean,
): string {
  return scopeOf([
    'text', connectionId, deviceId, chatJid, text, replyMessageId ?? null,
    skipAgentSignature ? 'skip-signature' : null,
  ]);
}

/** Identity of a media draft: the file's stable fields + caption. */
export function mediaPressScope(
  connectionId: string,
  deviceId: string,
  chatJid: string,
  file: {name: string; size: number; lastModified: number},
  caption?: string,
  skipAgentSignature?: boolean,
  asNote?: boolean,
): string {
  return scopeOf([
    'media', connectionId, deviceId, chatJid, file.name, file.size, file.lastModified,
    // A video note is a different send from the same file as a
    // plain video — and it never carries the caption.
    asNote ? '' : caption ?? '', skipAgentSignature ? 'skip-signature' : null,
    asNote ? 'video-note' : null,
  ]);
}

/** Identity of a forward draft: source message + target. */
export function forwardPressScope(
  sourceDeviceId: string,
  sourceChatJid: string,
  messageId: string,
  targetDeviceId: string,
  targetJid: string,
): string {
  return scopeOf(['forward', sourceDeviceId, sourceChatJid, messageId, targetDeviceId, targetJid]);
}

/** The press key for this draft: the retained original, or a fresh UUID. */
export function getPressKey(scope: string): string {
  const existing = pressKeys.get(scope);
  if (existing) return existing;
  const key = crypto.randomUUID();
  pressKeys.set(scope, key);
  return key;
}

/** Drop the retained key after a confirmed send, so the same draft sent again is a new send. */
export function releasePressKey(scope: string): void {
  pressKeys.delete(scope);
}
