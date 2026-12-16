/**
 * Chat-delete operation key: one identity per delete attempt,
 * retained in sessionStorage until the server reply arrives.
 * A lost response retry reuses the same Idempotency-Key so the
 * server re-declares the outcome instead of blindly re-deleting
 * on WhatsApp. Released only after a received reply.
 */
export interface KeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function deleteOpStorageKey(deviceId: string, chatJid: string): string {
  return `chat-delete-op:${deviceId}:${chatJid}`;
}

export function getDeleteOpKey(
  storage: KeyStorage,
  deviceId: string,
  chatJid: string,
  mint: () => string = () => crypto.randomUUID(),
): string {
  const storageKey = deleteOpStorageKey(deviceId, chatJid);
  try {
    const existing = storage.getItem(storageKey);
    if (existing) return existing;
    const key = mint();
    storage.setItem(storageKey, key);
    return key;
  } catch {
    return mint();
  }
}

export function releaseDeleteOpKey(
  storage: KeyStorage,
  deviceId: string,
  chatJid: string,
): void {
  try {
    storage.removeItem(deleteOpStorageKey(deviceId, chatJid));
  } catch {
    // Reply received; a stale key only re-declares, never re-deletes.
  }
}
