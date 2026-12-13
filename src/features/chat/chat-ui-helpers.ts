import type {LanguagePreference, UnifiedChatTab} from '@/api/types';
import {formatNumber, parseChatTimestamp} from '@/lib/format';

export function formatSecondaryChatPhone(displayName: string, phone: string): string | null {
  const cleanPhone = phone.trim();
  if (!cleanPhone) return null;
  if (cleanPhone === displayName.trim()) return null;
  // Same number in a different format (+20 … vs 2010…) is still a
  // duplicate line, not new information (chats-list audit §4.3).
  const digits = (value: string) => value.replace(/\D/g, '').replace(/^00/, '');
  const phoneDigits = digits(cleanPhone);
  if (phoneDigits && phoneDigits === digits(displayName)) return null;
  return cleanPhone;
}

export function shouldShowChatRowTimestamp(chat: {
  last_message_time: string | null | undefined;
  has_messages?: boolean;
}): boolean {
  if (chat.has_messages === false) return false;
  // Padded/nanosecond gateway times parse here too (Instinct PR #101):
  // a raw `new Date(...)` read them as Invalid and hid the row date.
  return parseChatTimestamp(chat.last_message_time) !== null;
}

/**
 * Virtualizer row-height estimate (chats-list audit P2-7). The row is
 * a fixed line design — name, optional preview, optional secondary
 * phone, optional lifecycle/marker line, optional other-account
 * line, 16px vertical padding, 44px avatar floor — so the estimate
 * is computed from exactly the lines the row will render. The old
 * flat 72px undershot the common 80px row (98px with a secondary
 * phone), so every unmeasured row re-measured taller while
 * scrolling / after load-more and the list visibly jumped.
 * Line heights are font-size × the inherited 1.5 line-height,
 * rounded: name 22, preview 19+2 margin, phone/other 17+2,
 * marker line 17+4 (20+4 with the h-5 unread badge).
 */
export function estimateChatRowHeight(lines: {
  hasPreview: boolean;
  hasSecondaryPhone: boolean;
  hasMarkerLine: boolean;
  hasUnreadBadge: boolean;
  hasOtherAccountsLine: boolean;
}): number {
  let content = 21.75; // name line (14.5px × 1.5)
  if (lines.hasPreview) content += 20.75; // 12.5px line + 2px margin
  if (lines.hasSecondaryPhone) content += 18.5; // 11px line + 2px margin
  if (lines.hasMarkerLine) content += lines.hasUnreadBadge ? 24 : 21.25;
  if (lines.hasOtherAccountsLine) content += 18.5;
  return Math.round(Math.max(44, content) + 16);
}

/**
 * Which archived chats the server should return (chats-list audit
 * P2-7). Decision: exclude server-side, not show-with-marker in the
 * plain inbox — archiving must keep the inbox clear (WhatsApp
 * folder behaviour), and the server total/tab counts then match
 * the visible rows instead of promising chats the client hid.
 * The folder asks for archived only; search and the
 * favourites/unread/list filters keep surfacing archived chats
 * (their pre-P2-7 client behaviour), now with an archive marker
 * on the row so they are never mistaken for inbox chats.
 */
export type ArchivedListMode = 'exclude' | 'only' | 'include';

export function resolveArchivedListMode(filters: {
  archivedOnly: boolean;
  search: string;
  favouritesOnly: boolean;
  unreadOnly: boolean;
  selectedListId: number | null;
}): ArchivedListMode {
  if (filters.archivedOnly) return 'only';
  if (
    filters.search.trim() ||
    filters.favouritesOnly ||
    filters.unreadOnly ||
    filters.selectedListId !== null
  ) {
    return 'include';
  }
  return 'exclude';
}

export function shouldShowAccountFilter(
  accountsCount: number,
  selectedDeviceIdsCount: number,
): boolean {
  return accountsCount > 1 || selectedDeviceIdsCount > 0;
}

export function shouldShowRowAccountName(accountsCount: number): boolean {
  return accountsCount > 1;
}

export function shouldShowRowLifecycle(
  activeTab: UnifiedChatTab | undefined,
  status: string,
): boolean {
  if (activeTab === 'pending' && status === 'pending') return false;
  if (activeTab === 'closed' && status === 'closed') return false;
  return true;
}

export function shouldShowNavUnreadBadge(
  isOnChatsRoute: boolean,
  totalUnread: number,
): boolean {
  return !isOnChatsRoute && totalUnread > 0;
}

export function formatNavUnreadCount(totalUnread: number, lang?: LanguagePreference): string {
  if (!Number.isFinite(totalUnread) || totalUnread <= 0) return '0';
  return formatNumber(Math.floor(totalUnread), lang);
}
