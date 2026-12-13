import type {LanguagePreference, UnifiedChatTab} from '@/api/types';
import {formatNumber} from '@/lib/format';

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
  if (!chat.last_message_time) return false;
  const millis = new Date(chat.last_message_time).getTime();
  return !Number.isNaN(millis) && millis > 0;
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
