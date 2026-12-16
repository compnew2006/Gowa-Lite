import {http, results} from '@/lib/http';
import type {ImageUploadPayload} from '@/api/contracts/chats';
import type {
  AccountContact,
  AvatarResponse,
  BusinessProfileResponse,
  CheckResponse,
  PrivacyResponse,
  UserInfoResponse,
} from '@/api/contracts/profile';

const enc = encodeURIComponent;

// Account Profile & Lookups (Admin, per-device)
export async function getAccountPrivacy(
  deviceId: string,
  // Review fix (2.7 residue): the same device id on two connections has
  // two privacies — name the connection or the server fails closed.
  connectionId?: string,
): Promise<PrivacyResponse> {
  const res = await results<PrivacyResponse | null>(
    http.get(`/devices/${enc(deviceId)}/user/privacy`, {
      params: {connection_id: connectionId || undefined},
    }),
  );
  return res ?? {};
}

export async function listAccountContacts(
  deviceId: string,
  // Task 2.7 (U13): the same device id on two connections lists the
  // wrong gateway's contacts when the connection is not named.
  connectionId?: string,
): Promise<AccountContact[]> {
  const res = await results<AccountContact[] | null>(
    http.get(`/devices/${enc(deviceId)}/user/contacts`, {
      params: {connection_id: connectionId || undefined},
    }),
  );
  return res ?? [];
}

export async function changeAccountPushName(
  deviceId: string,
  pushName: string,
  // Review fix (2.7 residue): see getAccountPrivacy above.
  connectionId?: string,
): Promise<void> {
  await http.post(`/devices/${enc(deviceId)}/user/pushname`, {
    push_name: pushName,
    ...(connectionId ? {connection_id: connectionId} : {}),
  });
}

export async function changeAccountAbout(
  deviceId: string,
  about: string,
  connectionId?: string,
): Promise<void> {
  await http.post(`/devices/${enc(deviceId)}/user/about`, {
    about,
    ...(connectionId ? {connection_id: connectionId} : {}),
  });
}

export async function changeAccountAvatar(
  deviceId: string,
  upload: ImageUploadPayload,
  // Review fix (2.7 residue): see getAccountPrivacy above.
  connectionId?: string,
): Promise<void> {
  await http.post(`/devices/${enc(deviceId)}/user/avatar`, {
    ...upload,
    ...(connectionId ? {connection_id: connectionId} : {}),
  });
}

export function lookupUserAvatar(
  deviceId: string,
  phone: string,
  isPreview = false,
  isCommunity = false,
  // Review fix (2.7 residue): see getAccountPrivacy above.
  connectionId?: string,
): Promise<AvatarResponse> {
  return results(
    http.get(`/devices/${enc(deviceId)}/user/avatar`, {
      params: {
        phone,
        is_preview: isPreview ? 'true' : undefined,
        is_community: isCommunity ? 'true' : undefined,
        connection_id: connectionId || undefined,
      },
    }),
  );
}

export function lookupUserInfo(deviceId: string, phone: string): Promise<UserInfoResponse> {
  return results(http.get(`/devices/${enc(deviceId)}/user/info`, {params: {phone}}));
}

export function lookupUserCheck(deviceId: string, phone: string): Promise<CheckResponse> {
  return results(http.get(`/devices/${enc(deviceId)}/user/check`, {params: {phone}}));
}

export function lookupBusinessProfile(
  deviceId: string,
  phone: string,
): Promise<BusinessProfileResponse> {
  return results(http.get(`/devices/${enc(deviceId)}/user/business-profile`, {params: {phone}}));
}
