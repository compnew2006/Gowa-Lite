/**
 * Persistence for the operator's chosen WhatsApp account(s).
 *
 * P1-8: the active-device selector used to reset to the first logged-in
 * device on every navigation, and the chat list filter reset to "all
 * accounts". Both choices are now saved in localStorage and restored only
 * when the device(s) still exist (the active device additionally has to be
 * logged in — see useActiveDevice).
 *
 * All helpers are safe to call without a DOM (SSR / plain node tests):
 * storage access is guarded and any failure degrades to "nothing saved".
 */

import {parseScopedDeviceKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';

export const ACTIVE_DEVICE_STORAGE_KEY = 'gowa-lite:active-device';
export const CHAT_DEVICE_FILTER_STORAGE_KEY = 'gowa-lite:chat-device-filter';

function readStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSavedActiveDeviceId(): string | null {
  const storage = readStorage();
  if (!storage) return null;
  try {
    const saved = storage.getItem(ACTIVE_DEVICE_STORAGE_KEY);
    return saved && saved.trim() ? saved.trim() : null;
  } catch {
    return null;
  }
}

// Stage 6 (multi-gateway): the active device is a (connectionId, deviceId)
// pair, persisted as one scoped `connection::device` key in the existing
// storage key. A bare id saved before stage 6 reads back as ('', id).
export function readSavedActiveDevicePair(): {connectionId: string; deviceId: string} | null {
  const saved = readSavedActiveDeviceId();
  if (!saved) return null;
  return parseScopedDeviceKey(saved) ?? {connectionId: '', deviceId: saved};
}

export function saveActiveDevicePair(connectionId: string, deviceId: string): void {
  saveActiveDeviceId(deviceId ? scopedDeviceKey(connectionId, deviceId) : '');
}

export function saveActiveDeviceId(deviceId: string): void {
  const storage = readStorage();
  if (!storage) return;
  try {
    if (deviceId.trim()) {
      storage.setItem(ACTIVE_DEVICE_STORAGE_KEY, deviceId.trim());
    } else {
      storage.removeItem(ACTIVE_DEVICE_STORAGE_KEY);
    }
  } catch {
    // Storage full / unavailable: the selection just does not persist.
  }
}

export function readSavedChatDeviceIds(): string[] {
  const storage = readStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(CHAT_DEVICE_FILTER_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()));
  } catch {
    return [];
  }
}

export function saveChatDeviceIds(deviceIds: string[]): void {
  const storage = readStorage();
  if (!storage) return;
  try {
    storage.setItem(CHAT_DEVICE_FILTER_STORAGE_KEY, JSON.stringify(deviceIds));
  } catch {
    // Storage full / unavailable: the filter just does not persist.
  }
}

/**
 * Task 2.2 (U3): keep only the ids that still exist among the currently
 * available devices. A scoped `connection::device` key matches exactly
 * that pair; a legacy bare id matches only when it names exactly one
 * available device — an ambiguous bare id is dropped, the operator
 * must pick one connection (the same rule as everywhere else).
 */
export function filterExistingDeviceIds(
  savedIds: string[],
  availableIds: string[],
): string[] {
  const available = new Set(availableIds);
  return savedIds.filter((id) => {
    if (available.has(id)) return true;
    if (parseScopedDeviceKey(id)) return false;
    const matches = availableIds.filter((candidate) => {
      const parsed = parseScopedDeviceKey(candidate);
      return parsed ? parsed.deviceId === id : candidate === id;
    });
    return matches.length === 1;
  });
}

/**
 * Task 2.2 (U3): find the account a (possibly scoped) device key refers
 * to — a scoped key matches only its own connection's account, so two
 * connections sharing one device id never collapse into each other.
 */
export function findAccountByDeviceKey<T extends {id: string; connection_id?: string}>(
  accounts: T[],
  deviceKey: string,
): T | undefined {
  const parsed = parseScopedDeviceKey(deviceKey);
  if (parsed) {
    return accounts.find(
      (a) => a.id === parsed.deviceId && (a.connection_id ?? '') === parsed.connectionId,
    );
  }
  return accounts.find((a) => a.id === deviceKey);
}
