import {memo, useMemo, type CSSProperties} from 'react';
import {
  Archive,
  ArrowLeftRight,
  Ban,
  BellOff,
  Check,
  ChevronDown,
  Heart,
  Pin,
} from 'lucide-react';
import type {UnifiedChat, UnifiedChatTab} from '@/api/types';
import {ContactAvatar} from '@/components/contact-avatar';
import {shortAccountWidgetLabel} from '@/features/accounts/account-display';
import {ConnectionBadge} from '@/features/accounts/connection-badge';
import {ChatPreviewLine} from '@/features/chat/chat-preview-line';
import {
  formatSecondaryChatPhone,
  shouldShowChatRowTimestamp,
  shouldShowRowLifecycle,
} from '@/features/chat/chat-ui-helpers';
import {
  chatDisplayName,
  displayPhoneFromJid,
  isPhoneLikeDisplayName,
} from '@/features/chat/display-name';
import type {OtherAccountRef} from '@/features/chat/other-accounts';
import {chatUniqueKey} from '@/features/chat/selected-chat';
import {resolveChatPreview} from '@/lib/chat-preview';
import {formatNumber, formatShortTime} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

interface ChatListRowProps {
  chat: UnifiedChat;
  isSelected: boolean;
  isMenuOpen: boolean;
  bulkMode: boolean;
  isBulkSelected: boolean;
  currentUserId?: number;
  activeTab?: UnifiedChatTab;
  showAccountName: boolean;
  otherAccounts: OtherAccountRef[];
  onToggleBulkItem: (key: string) => void;
  onSelect: (chat: UnifiedChat) => void;
  onOpenMenu: (chat: UnifiedChat, anchor: {x: number; y: number}) => void;
  // Virtualization: the row is absolutely positioned by the virtualizer.
  // rowTop is a primitive so memo() still skips unchanged rows; the style
  // object is built inside with useMemo instead of being passed in.
  rowTop?: number;
  rowIndex?: number;
  rowRef?: (node: HTMLLIElement | null) => void;
}

export const EMPTY_OTHER_ACCOUNTS: OtherAccountRef[] = [];

export const ChatListRow = memo(function ChatListRow({
  chat,
  isSelected,
  isMenuOpen,
  bulkMode,
  isBulkSelected,
  currentUserId,
  activeTab,
  showAccountName,
  otherAccounts,
  onToggleBulkItem,
  onSelect,
  onOpenMenu,
  rowTop,
  rowIndex,
  rowRef,
}: ChatListRowProps) {
  const {isRtl, lang, t} = useI18n();
  const rowStyle = useMemo<CSSProperties | undefined>(
    () =>
      rowTop === undefined
        ? undefined
        : {
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            transform: `translateY(${rowTop}px)`,
          },
    [rowTop],
  );
  const key = chatUniqueKey(chat);
  // LID-safe: an @lid chat with no plausible name shows the localized
  // unnamed label, never its linked-identity id as a phone (audit §4.2).
  const name = chatDisplayName(chat, t.chats.unknownContact);
  const secondaryPhone = formatSecondaryChatPhone(name, displayPhoneFromJid(chat.jid));
  const unreadCount = Math.max(0, chat.unread_count ?? 0);
  const hasUnread = unreadCount > 0;
  const isPinned = Boolean(chat.is_pinned);
  const isBlocked = Boolean(chat.is_blocked);
  // P2-7 row markers: favourite/archived were only visible in the
  // row menu/filter, never on the row itself.
  const isFavourite = Boolean(chat.is_favourite);
  const isArchived = Boolean(chat.archived);
  const isMuted = Boolean(
    chat.muted_until_ms && (chat.muted_until_ms === -1 || chat.muted_until_ms > Date.now()),
  );
  const timeLabel = shouldShowChatRowTimestamp(chat)
    ? formatShortTime(chat.last_message_time, lang)
    : '';

  const lifecycle = chat.lifecycle;
  const lcStatus = lifecycle?.status ?? 'pending';
  const showLifecycle = shouldShowRowLifecycle(activeTab, lcStatus);
  const isMine =
    lcStatus === 'open' && currentUserId !== undefined && lifecycle?.assigned_user_id === currentUserId;
  const lifecycleLabel =
    lcStatus === 'closed'
      ? t.chats.lifecycleClosed
      : lcStatus === 'open'
        ? isMine
          ? t.chats.lifecycleOpenAssignedYou
          : lifecycle?.assigned_user_name || t.chats.lifecyclePending
        : t.chats.lifecyclePending;
  const lifecycleColor =
    lcStatus === 'closed'
      ? 'text-muted-foreground'
      : lcStatus === 'open'
        ? 'text-emerald-700 dark:text-emerald-400'
        : 'text-amber-700 dark:text-amber-400';

  return (
    <li ref={rowRef} data-index={rowIndex} style={rowStyle} className="chat-list-row">
      <div
        onContextMenu={(event) => {
          if (bulkMode) return;
          event.preventDefault();
          onOpenMenu(chat, {x: event.clientX, y: event.clientY});
        }}
        className={cn(
          'group relative flex w-full items-center gap-2 rounded-xl px-2.5 py-2 motion-control',
          isSelected || isMenuOpen ? 'row-selected bg-secondary' : 'hover:bg-secondary/60',
          bulkMode && isBulkSelected && 'bg-primary/10',
        )}
      >
        {bulkMode && (
          <button
            type="button"
            role="checkbox"
            aria-checked={isBulkSelected}
            aria-label={name}
            onClick={() => onToggleBulkItem(key)}
            className={cn(
              'flex size-5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              isBulkSelected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-input bg-card text-transparent hover:border-primary/60',
            )}
          >
            <Check className="size-3.5 stroke-[2.5]" />
          </button>
        )}

        <button
          type="button"
          onClick={() => (bulkMode ? onToggleBulkItem(key) : onSelect(chat))}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-start focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ContactAvatar
            deviceId={chat.device_id}
            connectionId={chat.connection_id}
            jid={chat.jid}
            name={name}
            sizeClass="size-11"
          />

          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={cn(
                  'truncate text-[14.5px] text-foreground',
                  hasUnread ? 'font-semibold' : 'font-medium',
                )}
              >
                {isPhoneLikeDisplayName(name) ? (
                  <bdi dir="ltr">{name}</bdi>
                ) : (
                  <bdi>{name}</bdi>
                )}
              </span>
              {timeLabel && (
                <span
                  className={cn(
                    'shrink-0 text-[11px] tabular-nums',
                    hasUnread ? 'font-semibold text-live' : 'text-muted-foreground',
                  )}
                >
                  <bdi>{timeLabel}</bdi>
                </span>
              )}
            </div>

            <ChatPreviewLine
              preview={resolveChatPreview(chat, t.chats.mediaLabels)}
              deletedLabel={t.chats.deletedMarker}
            />

            {secondaryPhone && (
              <p
                dir="ltr"
                className="mt-0.5 truncate text-start font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                {secondaryPhone}
              </p>
            )}

            {(showAccountName ||
              showLifecycle ||
              hasUnread ||
              isPinned ||
              isMuted ||
              isBlocked ||
              isFavourite ||
              isArchived) && (
              // flex-wrap: with the permanent touch chevron the crowded
              // row (account + connection + status + 5 markers + unread)
              // no longer fits one line at 390px, so the markers wrap to
              // a second line instead of clipping «Pending»/account.
              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-muted-foreground">
                {showAccountName && (
                  <span
                    title={t.chats.accountLabel(chat.device_display_name)}
                    className="min-w-0 max-w-[50%] shrink-0 truncate font-medium text-foreground/80"
                  >
                    {shortAccountWidgetLabel(chat.device_display_name)}
                  </span>
                )}
                {showAccountName && <ConnectionBadge connectionName={chat.connection_name} />}
                {showAccountName && showLifecycle && (
                  <span aria-hidden="true" className="shrink-0 text-border">·</span>
                )}
                {showLifecycle && (
                  <span className={cn('max-w-full shrink-0 truncate font-medium', lifecycleColor)}>
                    {lifecycleLabel}
                  </span>
                )}

                <span className="ms-auto flex shrink-0 items-center gap-1.5">
                  {isFavourite && (
                    <span title={t.chats.favouriteBadge} aria-label={t.chats.favouriteBadge}>
                      <Heart className="size-3.5 fill-current text-rose-500" />
                    </span>
                  )}
                  {isArchived && (
                    <span title={t.chats.archivedBadge} aria-label={t.chats.archivedBadge}>
                      <Archive className="size-3.5 text-muted-foreground" />
                    </span>
                  )}
                  {isBlocked && (
                    <span title={t.chats.blockedBadge} aria-label={t.chats.blockedBadge}>
                      <Ban className="size-3.5 text-destructive/80" />
                    </span>
                  )}
                  {isMuted && (
                    <span title={t.chats.mutedBadge} aria-label={t.chats.mutedBadge}>
                      <BellOff className="size-3.5 text-muted-foreground" />
                    </span>
                  )}
                  {isPinned && (
                    <span title={t.chats.pinnedBadge} aria-label={t.chats.pinnedBadge}>
                      <Pin className="size-3.5 text-muted-foreground" />
                    </span>
                  )}
                  {hasUnread && (
                    <span
                      aria-label={t.chats.unreadLabel(unreadCount)}
                      title={t.chats.unreadLabel(unreadCount)}
                      className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-live px-1.5 text-[11px] font-semibold text-white tabular-nums"
                    >
                      {formatNumber(unreadCount, lang)}
                    </span>
                  )}
                </span>
              </div>
            )}

            {otherAccounts.length > 0 && (
              <p
                title={t.chats.alsoOnOtherAccount(
                  otherAccounts
                    .map((a) => shortAccountWidgetLabel(a.device_display_name))
                    .join('، '),
                )}
                className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400"
              >
                <ArrowLeftRight className="size-3 shrink-0" />
                <span className="min-w-0">
                  {t.chats.alsoOnOtherAccount(
                    otherAccounts
                      .map((a) => shortAccountWidgetLabel(a.device_display_name))
                      .join('، '),
                  )}
                </span>
              </p>
            )}
          </div>
        </button>

        {!bulkMode && (
          <button
            type="button"
            aria-label={t.chats.chatActionsMenu}
            title={t.chats.chatActionsMenu}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu(chat, {
                x: isRtl ? rect.left : rect.right,
                y: rect.bottom + 4,
              });
            }}
            className={cn(
              'flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full text-muted-foreground transition-all hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
              isMenuOpen
                ? 'size-6 opacity-100'
                : 'w-0 opacity-0 group-hover:w-6 group-hover:h-6 group-hover:opacity-100 group-focus-within:w-6 group-focus-within:h-6 group-focus-within:opacity-100 focus-visible:w-6 focus-visible:h-6 focus-visible:opacity-100 pointer-coarse:w-6 pointer-coarse:h-6 pointer-coarse:opacity-100',
            )}
          >
            <ChevronDown className="size-4 shrink-0" />
          </button>
        )}
      </div>
    </li>
  );
});
