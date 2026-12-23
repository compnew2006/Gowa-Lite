import {History, Loader2, Lock, RotateCcw} from 'lucide-react';
import type {ChatAssignmentSummary, ChatRedactionReason} from '@/api/types';
import {Button} from '@/components/ui/button';
import type {EmptyHistoryStatus} from '@/features/chat/empty-history';
import {useI18n} from '@/lib/i18n';

/**
 * The redacted-content lock card of MessageView. Moved verbatim out of
 * message-view.tsx; same classes, same copy, same actions.
 */
export function MessageRedactedState({
  redactionReason,
  effectiveLifecycle,
  canCloseChats,
  canAssignChats,
  isLifecyclePending,
  onReopen,
}: {
  redactionReason?: ChatRedactionReason;
  effectiveLifecycle?: ChatAssignmentSummary;
  canCloseChats: boolean;
  canAssignChats: boolean;
  isLifecyclePending: boolean;
  onReopen: () => void;
}) {
  const {t} = useI18n();
  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden px-4 py-8">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 mx-auto flex max-w-4xl flex-col justify-center gap-3 px-6 py-6 opacity-70 blur-md select-none"
      >
        <div className="flex justify-start">
          <div className="h-12 w-56 rounded-2xl rounded-ts-xs border border-border/50 bg-bubble-in shadow-2xs" />
        </div>
        <div className="flex justify-end">
          <div className="h-10 w-44 rounded-2xl rounded-te-xs border border-border/50 bg-bubble-out shadow-2xs" />
        </div>
        <div className="flex justify-start">
          <div className="h-16 w-72 rounded-2xl rounded-ts-xs border border-border/50 bg-bubble-in shadow-2xs" />
        </div>
        <div className="flex justify-end">
          <div className="h-11 w-60 rounded-2xl rounded-te-xs border border-border/50 bg-bubble-out shadow-2xs" />
        </div>
      </div>

      <div className="surface-pop relative z-10 w-full max-w-md rounded-2xl border border-border bg-card/95 p-6 text-center shadow-pop">
        <div className="mx-auto mb-3.5 flex size-11 items-center justify-center rounded-full bg-secondary text-foreground">
          <Lock className="size-5" />
        </div>
        <h3 className="text-sm font-semibold text-foreground">
          {redactionReason === 'closed'
            ? t.chats.redactedClosedTitle
            : redactionReason === 'assigned_other'
              ? t.chats.redactedOtherTitle
              : t.chats.redactedPendingTitle}
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          {redactionReason === 'closed'
            ? t.chats.redactedClosedDesc
            : redactionReason === 'assigned_other'
              ? t.chats.redactedOtherDesc(effectiveLifecycle?.assigned_user_name || '')
              : t.chats.redactedPendingDesc}
        </p>

        {/* P1-6: no claim button in the lock card — claiming stays in the
            header (and the composer lock banner). A pending chat the
            user may claim shows no action here. */}
        {redactionReason === 'pending' && canAssignChats ? null : (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {redactionReason === 'closed' && canCloseChats ? (
              <Button
                type="button"
                size="sm"
                disabled={isLifecyclePending}
                onClick={onReopen}
                className="whitespace-nowrap shrink-0"
              >
                {isLifecyclePending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RotateCcw className="size-4" />
                )}
                <span>{t.chats.reopenAction}</span>
              </Button>
            ) : (
              <p className="text-[11px] font-medium text-muted-foreground">
                {t.chats.redactedPermissionNeeded}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The empty-timeline state of MessageView (fetching-history spinner or
 * the no-messages-yet card with the fetch-from-phone action). Moved
 * verbatim out of message-view.tsx; same classes, same copy.
 */
export function MessageEmptyState({
  emptyHistoryStatus,
  emptyHistoryError,
  normalizedSearch,
  mediaOnly,
  isDeviceReady,
  historyPending,
  onFetchHistory,
}: {
  emptyHistoryStatus: EmptyHistoryStatus;
  emptyHistoryError: string;
  normalizedSearch: string;
  mediaOnly: boolean;
  isDeviceReady: boolean;
  historyPending: boolean;
  onFetchHistory: () => void;
}) {
  const {t} = useI18n();
  return (
    emptyHistoryStatus === 'loading' || historyPending ? (
      <div className="empty-rise flex flex-col items-center justify-center gap-2.5 p-10 text-center text-sm text-muted-foreground">
        <Loader2 className="size-5 animate-spin text-primary" />
        <p className="font-medium text-foreground/90">{t.chats.fetchingHistoryFromPhone}</p>
        <p className="max-w-md text-xs leading-relaxed">{t.chats.noMessagesHint}</p>
      </div>
    ) : (
      <div className="empty-rise flex flex-col items-center justify-center gap-2.5 p-10 text-center text-sm text-muted-foreground">
        <p className="font-medium text-foreground/90">{t.chats.noMessagesYet}</p>
        {emptyHistoryStatus === 'empty' && !normalizedSearch && !mediaOnly && (
          <p className="rounded-lg border border-border/80 bg-card/85 px-3 py-1.5 text-xs font-medium text-foreground/85">
            {t.chats.noHistoryOnPhone}
          </p>
        )}
        {emptyHistoryStatus === 'error' && emptyHistoryError && (
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
            {emptyHistoryError}
          </p>
        )}
        <p className="max-w-md text-xs leading-relaxed">{t.chats.noMessagesHint}</p>
        {!normalizedSearch && !mediaOnly && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isDeviceReady || historyPending}
            onClick={onFetchHistory}
            className="mt-1"
          >
            <History className="size-3.5" />
            <span>{t.chats.fetchOlderFromPhone}</span>
          </Button>
        )}
      </div>
    )
  );
}
