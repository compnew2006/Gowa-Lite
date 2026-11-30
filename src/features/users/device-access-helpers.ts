import {parseScopedDeviceKey, scopedDeviceKey} from '../../../shared/gateway-identity.ts';

export type DeviceAccessMode = 'all' | 'specific';

/** The ids a user dialog starts from: the scoped pairs when the server
 * sent them, else the legacy bare wire ids. */
export function preferredDeviceAccessIds(user: {
  allowed_device_pairs?: string[];
  allowed_device_ids?: string[];
}): string[] {
  if (user.allowed_device_pairs && user.allowed_device_pairs.length > 0) {
    return user.allowed_device_pairs;
  }
  return user.allowed_device_ids ?? [];
}

/** Scoped `connection::device` key for an account row. */
export function deviceAccessKey(account: {connection_id?: string; id: string}): string {
  return scopedDeviceKey(account.connection_id ?? '', account.id);
}

/** Split a selected id back into its pair (bare id => ('', id)). */
export function splitDeviceAccessId(id: string): {connectionId: string; deviceId: string} {
  return parseScopedDeviceKey(id) ?? {connectionId: '', deviceId: id};
}

export type DeviceAccessValidationResult =
  | {ok: true; deviceIds: string[]}
  | {ok: false};

export function validateDeviceAccessSelection(
  mode: DeviceAccessMode,
  selectedIds: string[],
): DeviceAccessValidationResult {
  if (mode === 'all') {
    return {ok: true, deviceIds: []};
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of selectedIds) {
    const clean = raw.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }
  if (normalized.length === 0) {
    return {ok: false};
  }
  return {ok: true, deviceIds: normalized};
}

export function mergeManualDeviceId(currentIds: string[], rawDeviceId: string): string[] {
  const clean = rawDeviceId.trim();
  if (!clean) return currentIds;
  if (currentIds.includes(clean)) return currentIds;
  return [...currentIds, clean];
}

export function summarizeAssignedAccounts(
  deviceIds: string[],
  accountNameMap: Map<string, string>,
  allAccountsLabel: string,
  maxVisible = 2,
): string {
  if (!deviceIds || deviceIds.length === 0) {
    return allAccountsLabel;
  }
  // Stage 6 (multi-gateway): ids are scoped keys — resolve them through
  // the map (scoped first, then the bare id for legacy values) so the
  // summary never shows a raw `connection::device` string.
  const labels = deviceIds.map(
    (id) => accountNameMap.get(id) ?? accountNameMap.get(splitDeviceAccessId(id).deviceId) ?? id,
  );
  if (labels.length <= maxVisible) {
    return labels.join(' · ');
  }
  const shown = labels.slice(0, maxVisible).join(' · ');
  return `${shown} (+${labels.length - maxVisible})`;
}
