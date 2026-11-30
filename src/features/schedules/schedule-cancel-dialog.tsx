import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import type {ScheduledSend} from '@/api/types';
import {
  getSchedulePreviewText,
  getScheduleRecipient,
} from '@/features/schedules/schedule-utils';
import {formatDate} from '@/lib/format';
import {useI18n} from '@/lib/i18n';

// Phase 6.2: cancel-confirm dialog moved verbatim from src/pages/scheduled.tsx.
// The page keeps the cancel mutation; this dialog only confirms it.
export function ScheduleCancelDialog({
  target,
  isPending,
  onClose,
  onConfirm,
}: {
  target: ScheduledSend | null;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (target: ScheduledSend) => void;
}) {
  const {lang, t} = useI18n();

  // Cancel-confirm details with safe fallbacks — never "undefined".
  // P1-2: same display fallbacks as the table rows.
  const cancelRecipient = target ? getScheduleRecipient(target) : '—';
  const cancelContent = target ? getSchedulePreviewText(target) : '—';
  const cancelWhenRaw = target ? target.next_run_at || target.scheduled_at : '';

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t.scheduled.cancelConfirmTitle}
      description={target ? t.scheduled.cancelConfirmDesc(cancelRecipient) : ''}
    >
      {target && (
        <dl className="space-y-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs">
          <div className="flex items-start gap-2">
            <dt className="shrink-0 font-medium text-muted-foreground">
              {t.scheduled.recipientLabel}
            </dt>
            <dd className="min-w-0 break-words font-mono text-foreground" dir="ltr">
              {cancelRecipient}
            </dd>
          </div>
          <div className="flex items-start gap-2">
            <dt className="shrink-0 font-medium text-muted-foreground">
              {t.scheduled.scheduledAtLabel}
            </dt>
            <dd className="min-w-0 text-foreground tabular-nums">
              {cancelWhenRaw ? formatDate(cancelWhenRaw, lang) : '—'}
            </dd>
          </div>
          <div className="flex items-start gap-2">
            <dt className="shrink-0 font-medium text-muted-foreground">
              {t.scheduled.messageLabel}
            </dt>
            <dd className="min-w-0 break-words text-foreground">{cancelContent}</dd>
          </div>
        </dl>
      )}
      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t.cancel}
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={isPending || !target}
          onClick={() => {
            if (!target) return;
            onConfirm(target);
          }}
        >
          {t.scheduled.confirmCancelBtn}
        </Button>
      </div>
    </Dialog>
  );
}
