/**
 * P2-10 (decision 20): deep links for toast «view» actions — a deep link
 * where the item has an id, a plain page link where it does not.
 *
 * - Chats open via /chats?device=<id>&jid=<jid> (chats.tsx applies the
 *   params and opens the chat); groups via /groups?device=<id>&jid=<jid>
 *   (groups.tsx selects the group).
 * - A group JID handed to the chats page is redirected to /groups by the
 *   chats page itself, so call sites that may hold either kind of JID
 *   (forward target, row-menu chat, notes) use buildConversationDeepLink.
 * - Schedules keep their own builder in scheduled-link.ts (filtered on
 *   the recipient phone); accounts, settings, users and roles have no
 *   per-item deep link, so their toasts link to the plain page.
 *
 * Task 2.9 (U12): the optional `connectionId` is carried as
 * `connection=` — without it the chats page opens the chat on the first
 * matching gateway, which is the wrong one when the same device id
 * exists on two gateways.
 */
export function buildChatDeepLink(
  deviceId: string | null | undefined,
  jid: string | null | undefined,
  connectionId?: string | null | undefined,
): string {
  if (!deviceId && !jid) return '/chats';
  const params = new URLSearchParams();
  if (deviceId) params.set('device', deviceId);
  if (jid) params.set('jid', jid);
  if (connectionId) params.set('connection', connectionId);
  return `/chats?${params.toString()}`;
}

export function buildGroupDeepLink(
  deviceId: string | null | undefined,
  jid: string | null | undefined,
  connectionId?: string | null | undefined,
): string {
  if (!deviceId && !jid) return '/groups';
  const params = new URLSearchParams();
  if (deviceId) params.set('device', deviceId);
  if (jid) params.set('jid', jid);
  if (connectionId) params.set('connection', connectionId);
  return `/groups?${params.toString()}`;
}

export function buildConversationDeepLink(
  deviceId: string | null | undefined,
  jid: string | null | undefined,
  connectionId?: string | null | undefined,
): string {
  if (jid && jid.toLowerCase().endsWith('@g.us')) {
    return buildGroupDeepLink(deviceId, jid, connectionId);
  }
  return buildChatDeepLink(deviceId, jid, connectionId);
}

export interface DeepLinkedGroupTarget {
  jid: string;
  deviceId?: string | null | undefined;
  connectionId?: string | null | undefined;
}

/**
 * Review fix (2.9 vs U12) — pick the directory item a deep link points
 * at. The JID alone is not an identity when the same device id exists
 * on two gateways, so the tagged connection wins, then the tagged
 * device, and an untagged (or unknown-tag) link falls back to the first
 * JID match — the old behaviour, kept for back-compat.
 */
export function findDeepLinkedGroup<T extends {jid: string; device_id: string; connection_id: string}>(
  items: readonly T[],
  target: DeepLinkedGroupTarget,
): T | null {
  const jid = target.jid.trim().toLowerCase();
  const matches = items.filter((item) => item.jid.trim().toLowerCase() === jid);
  if (matches.length === 0) return null;
  if (target.connectionId) {
    const byConnection = matches.find((item) => item.connection_id === target.connectionId);
    if (byConnection) return byConnection;
  }
  if (target.deviceId) {
    const byDevice = matches.find((item) => item.device_id === target.deviceId);
    if (byDevice) return byDevice;
  }
  return matches[0] ?? null;
}
