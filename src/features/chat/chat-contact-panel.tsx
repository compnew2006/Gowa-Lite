import {StickyNote} from 'lucide-react';
import type {ChatAssignmentInfo, ChatAssignmentSummary, UnifiedChat} from '@/api/types';
import {ContactAvatar} from '@/components/contact-avatar';
import {
  chatDisplayName,
  displayPhoneFromJid,
  formatJidPhone,
  isPhoneLikeDisplayName,
  phoneFromJid,
} from '@/features/chat/display-name';
import {formatDate} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

/**
 * Track B1 (v1, display-only): who the customer is, from data that already
 * exists — no new API, no new table, no new permission (same chats:read
 * access as the chat itself). Tags (B2) and participants/Ghost (later
 * tracks) are deliberately not here.
 */
export function ChatContactPanelBody({
  chat,
  displayName,
  lifecycle,
  currentUserId,
  notesCount,
  canReadNotes = true,
  onOpenNotes,
}: {
  chat: UnifiedChat;
  displayName?: string;
  lifecycle?: ChatAssignmentSummary | ChatAssignmentInfo;
  currentUserId?: number;
  notesCount: number;
  canReadNotes?: boolean;
  onOpenNotes: () => void;
}) {
  const {lang, t} = useI18n();

  const name = displayName || chatDisplayName(chat, t.chats.unknownContact);
  const phone = phoneFromJid(chat.jid);
  const identifier = displayPhoneFromJid(chat.jid) || formatJidPhone(chat.jid);
  const identifierLabel = phone ? t.chats.contactPhoneLabel : t.chats.contactJidLabel;
  // A phone-JID (or number-as-name) chat's title IS the normalized
  // number — repeating it in the labelled phone row shows it twice
  // (wasla PR #103 retest). The identifier appears once: in the title
  // when the title is the number, in its labelled row otherwise
  // (named contact, unnamed @lid/group).
  const titleIsIdentifier =
    name === identifier ||
    (Boolean(phone) &&
      isPhoneLikeDisplayName(name) &&
      name.replace(/\D/g, '') === phone);

  // Same status wording as the chat header, so the panel can never disagree
  // with it.
  const status = lifecycle?.status ?? null;
  const assignedUserId = lifecycle?.assigned_user_id ?? null;
  const isAssignedToMe =
    status === 'open' && currentUserId !== undefined && assignedUserId === currentUserId;
  const statusLabel =
    status === 'closed'
      ? lifecycle?.closed_by_name
        ? t.chats.lifecycleClosedBy(lifecycle.closed_by_name)
        : t.chats.lifecycleClosed
      : status === 'open'
        ? isAssignedToMe
          ? t.chats.lifecycleOpenAssignedYou
          : lifecycle?.assigned_user_name
            ? t.chats.lifecycleOpenAssignedTo(lifecycle.assigned_user_name)
            : t.chats.lifecyclePending
        : status === 'pending'
          ? t.chats.lifecyclePending
          : null;
  const statusTextClass =
    status === 'closed'
      ? 'text-muted-foreground'
      : status === 'open'
        ? 'text-emerald-700 dark:text-emerald-400'
        : 'text-amber-700 dark:text-amber-400';
  const assigneeLabel =
    status === 'open'
      ? isAssignedToMe
        ? t.you
        : (lifecycle?.assigned_user_name ?? t.chats.contactUnassigned)
      : status === 'pending'
        ? t.chats.contactUnassigned
        : null;
  const closedByValue =
    status === 'closed' && lifecycle?.closed_by_name
      ? lifecycle.closed_at
        ? `${lifecycle.closed_by_name} · ${formatDate(lifecycle.closed_at, lang)}`
        : lifecycle.closed_by_name
      : null;

  return (
    <div
      data-testid="chat-contact-panel"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div className="flex flex-col items-center gap-2 border-b border-border px-4 py-5 text-center">
        <ContactAvatar
          deviceId={chat.device_id}
          connectionId={chat.connection_id}
          jid={chat.jid}
          name={name}
          sizeClass="size-16"
          textClass="text-xl"
          eager
        />
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold text-foreground">
            {isPhoneLikeDisplayName(name) ? <bdi dir="ltr">{name}</bdi> : <bdi>{name}</bdi>}
          </h3>
        </div>
      </div>

      <dl className="divide-y divide-border/70 px-4 py-1 text-[13px]">
        {!titleIsIdentifier && (
          <div className="flex items-start justify-between gap-3 py-2.5">
            <dt className="shrink-0 text-muted-foreground">{identifierLabel}</dt>
            <dd dir="ltr" className="min-w-0 truncate font-mono text-foreground tabular-nums">
              {identifier}
            </dd>
          </div>
        )}

        <div className="flex items-start justify-between gap-3 py-2.5">
          <dt className="shrink-0 text-muted-foreground">{t.chats.contactAccountLabel}</dt>
          <dd className="min-w-0 truncate text-end font-medium text-foreground">
            {chat.device_display_name}
          </dd>
        </div>

        {statusLabel && (
          <div className="flex items-start justify-between gap-3 py-2.5">
            <dt className="shrink-0 text-muted-foreground">{t.chats.contactStatusLabel}</dt>
            <dd className={cn('min-w-0 truncate text-end font-medium', statusTextClass)}>
              {statusLabel}
            </dd>
          </div>
        )}

        {assigneeLabel && (
          <div className="flex items-start justify-between gap-3 py-2.5">
            <dt className="shrink-0 text-muted-foreground">{t.chats.contactAssignedLabel}</dt>
            <dd className="min-w-0 truncate text-end font-medium text-foreground">
              {assigneeLabel}
            </dd>
          </div>
        )}

        {closedByValue && (
          <div className="flex items-start justify-between gap-3 py-2.5">
            <dt className="shrink-0 text-muted-foreground">{t.chats.contactClosedByLabel}</dt>
            <dd className="min-w-0 truncate text-end font-medium text-foreground">
              {closedByValue}
            </dd>
          </div>
        )}
      </dl>

      {canReadNotes && (
        <div className="mt-auto shrink-0 border-t border-border px-3 py-2.5">
          <button
            type="button"
            data-testid="contact-notes-link"
            onClick={onOpenNotes}
            className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-primary transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
          >
            <StickyNote className="size-3.5 shrink-0" />
            <span>{t.chats.contactNotesLink}</span>
            {notesCount > 0 && (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                ({notesCount})
              </span>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
