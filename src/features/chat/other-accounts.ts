import type {UnifiedChat} from '@/api/types';
import {scopedDeviceKey} from '../../../shared/gateway-identity.ts';
import {isNewsletterJid, isStatusBroadcastJid} from '../../../shared/whatsapp-identity.ts';

export interface OtherAccountRef {
  device_id: string;
  device_display_name: string;
  // Stage 6 (multi-gateway): the same device id on two connections is two
  // refs — the switcher needs the pair, not the bare id.
  connection_id?: string;
}

export function normalizeSharedChatJid(jid: string): string {
  const clean = jid.trim().toLowerCase();
  if (!clean || isStatusBroadcastJid(clean) || isNewsletterJid(clean)) {
    return '';
  }
  if (clean.endsWith('@c.us')) {
    return `${clean.slice(0, -5)}@s.whatsapp.net`;
  }
  return clean;
}

export function buildJidAccountsMap(
  chats: ReadonlyArray<
    Pick<UnifiedChat, 'device_id' | 'device_display_name' | 'jid'> & {connection_id?: string}
  >,
): Map<string, OtherAccountRef[]> {
  const map = new Map<string, Map<string, OtherAccountRef>>();
  for (const chat of chats) {
    const normalizedJid = normalizeSharedChatJid(chat.jid);
    if (!normalizedJid || !chat.device_id) continue;
    let byDevice = map.get(normalizedJid);
    if (!byDevice) {
      byDevice = new Map<string, OtherAccountRef>();
      map.set(normalizedJid, byDevice);
    }
    const key = scopedDeviceKey(chat.connection_id ?? '', chat.device_id);
    if (!byDevice.has(key)) {
      // Only include connection_id when the chat carries one — a key
      // present-but-undefined breaks deepStrictEqual callers that build
      // the expected ref without it (phase4 CHAT-OVERLAP-01).
      byDevice.set(key, {
        device_id: chat.device_id,
        device_display_name: chat.device_display_name || chat.device_id,
        ...(chat.connection_id ? {connection_id: chat.connection_id} : {}),
      });
    }
  }

  const out = new Map<string, OtherAccountRef[]>();
  for (const [jid, byDevice] of map.entries()) {
    if (byDevice.size < 2) continue;
    const list = Array.from(byDevice.values()).sort((a, b) =>
      a.device_display_name.localeCompare(b.device_display_name),
    );
    out.set(jid, list);
  }
  return out;
}

export function getOtherAccountsForChat(
  jidAccountsMap: Map<string, OtherAccountRef[]>,
  deviceId: string,
  jid: string,
  connectionId?: string,
): OtherAccountRef[] {
  const normalizedJid = normalizeSharedChatJid(jid);
  if (!normalizedJid) return [];
  const all = jidAccountsMap.get(normalizedJid);
  if (!all || all.length < 2) return [];
  // Exclude the current pair, not just the bare device id — the same
  // device on another connection IS another account to switch to.
  return all.filter(
    (acc) =>
      acc.device_id !== deviceId || (acc.connection_id ?? '') !== (connectionId ?? ''),
  );
}
