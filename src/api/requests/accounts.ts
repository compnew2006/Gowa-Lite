import {http, results} from '@/lib/http';
import type {
  AccountSummary,
  AssignableAccountsCatalog,
  DeviceStatus,
  LoginQr,
  PairCode,
  RegistryDevice,
} from '@/api/contracts/accounts';
import type {
  AccountCloseRatings,
  AccountDailyResetSettings,
  BusinessHoursSettings,
  BusinessHourWindowInput,
  DailyResetRunResult,
} from '@/api/contracts/workflow';

const enc = encodeURIComponent;

export function getAccountCloseRatings(
  deviceId: string,
  // Review fix (2.7 residue): the route resolves the pair — a bare
  // request for a duplicated device fails closed (404).
  connectionId?: string,
): Promise<AccountCloseRatings> {
  return results(
    http.get(`/devices/${enc(deviceId)}/close-ratings`, {
      params: {connection_id: connectionId || undefined},
    }),
  );
}

export function saveAccountCloseRatings(
  deviceId: string,
  payload: {enabled?: boolean; prompt_message?: string},
  // Review fix (2.7 residue): see getAccountCloseRatings above.
  connectionId?: string,
): Promise<AccountCloseRatings> {
  return results(
    http.put(`/devices/${enc(deviceId)}/close-ratings`, {
      ...payload,
      ...(connectionId ? {connection_id: connectionId} : {}),
    }),
  );
}

export function getAccountDailyReset(
  deviceId: string,
  // Review fix (2.7 residue): see getAccountCloseRatings above.
  connectionId?: string,
): Promise<AccountDailyResetSettings> {
  return results(
    http.get(`/devices/${enc(deviceId)}/daily-reset`, {
      params: {connection_id: connectionId || undefined},
    }),
  );
}

export function saveAccountDailyReset(
  deviceId: string,
  payload: {enabled: boolean; reset_hour: number; timezone: string},
  // Review fix (2.7 residue): see getAccountCloseRatings above.
  connectionId?: string,
): Promise<AccountDailyResetSettings> {
  return results(
    http.put(`/devices/${enc(deviceId)}/daily-reset`, {
      ...payload,
      ...(connectionId ? {connection_id: connectionId} : {}),
    }),
  );
}

export function runAccountDailyResetNow(
  deviceId: string,
  // Review fix (2.7 residue): see getAccountCloseRatings above.
  connectionId?: string,
): Promise<DailyResetRunResult> {
  return results(
    http.post(`/devices/${enc(deviceId)}/daily-reset/run`, {
      ...(connectionId ? {connection_id: connectionId} : {}),
    }),
  );
}

export function getBusinessHours(
  deviceId: string,
  // Review fix (2.7 residue): the route resolves the pair strictly —
  // a bare request for a duplicated device is 400.
  connectionId?: string,
): Promise<BusinessHoursSettings> {
  return results(
    http.get(`/accounts/${enc(deviceId)}/business-hours`, {
      params: {connection_id: connectionId || undefined},
    }),
  );
}

export function saveBusinessHours(
  deviceId: string,
  payload: {
    enabled: boolean;
    utc_offset_min: number;
    away_messages: string[];
    min_delay_min: number;
    max_delay_min: number;
    windows: BusinessHourWindowInput[];
  },
  // Review fix (2.7 residue): see getBusinessHours above.
  connectionId?: string,
): Promise<BusinessHoursSettings> {
  return results(
    http.put(`/accounts/${enc(deviceId)}/business-hours`, {
      ...payload,
      ...(connectionId ? {connection_id: connectionId} : {}),
    }),
  );
}

export function listUnifiedAccounts(): Promise<AccountSummary[]> {
  return results(http.get('/unified/accounts'));
}

export function listAssignableAccounts(): Promise<AssignableAccountsCatalog> {
  return results(http.get('/users/assignable-accounts'));
}

export function listDevices(): Promise<RegistryDevice[]> {
  return results(http.get('/devices'));
}

export function createDevice(payload: {
  device_id?: string;
  display_name?: string;
  // Stage 6 (multi-gateway): the connection the device is created on.
  // Required server-side when more than one connection is enabled.
  connection_id?: string;
}): Promise<RegistryDevice> {
  return results(http.post('/devices', payload));
}

export function updateDeviceAlias(
  deviceId: string,
  alias: string,
): Promise<{device_id: string; alias: string}> {
  return results(http.patch(`/devices/${enc(deviceId)}/alias`, {alias}));
}

export async function deleteDevice(deviceId: string): Promise<void> {
  await http.delete(`/devices/${enc(deviceId)}`);
}

export function loginDeviceQr(deviceId: string): Promise<LoginQr> {
  return results(http.get(`/devices/${enc(deviceId)}/login`));
}

export function loginDeviceCode(deviceId: string, phone: string): Promise<PairCode> {
  return results(http.post(`/devices/${enc(deviceId)}/login/code`, {phone}));
}

export async function logoutDevice(deviceId: string): Promise<void> {
  await http.post(`/devices/${enc(deviceId)}/logout`);
}

export async function reconnectDevice(deviceId: string): Promise<void> {
  await http.post(`/devices/${enc(deviceId)}/reconnect`);
}

export function getDeviceStatus(deviceId: string): Promise<DeviceStatus> {
  return results(http.get(`/devices/${enc(deviceId)}/status`));
}
