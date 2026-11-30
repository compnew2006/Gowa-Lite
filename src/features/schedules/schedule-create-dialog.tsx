import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import type {RegistryDevice, ScheduleRecurrence} from '@/api/types';
import {ScheduleRecurrenceFields} from '@/features/schedules/schedule-recurrence-fields';
import {
  ScheduleAccountLine,
  ScheduleConfirmationSummary,
} from '@/features/schedules/schedule-account-line';
import {useI18n} from '@/lib/i18n';

// Phase 6.2: create-schedule dialog moved verbatim from src/pages/scheduled.tsx.
// The page keeps the create mutation (validation + toasts); this dialog only
// owns the form fields and reports submit.
export function ScheduleCreateDialog({
  open,
  onOpenChange,
  device,
  phone,
  onPhoneChange,
  message,
  onMessageChange,
  scheduledAtLocal,
  onScheduledAtChange,
  timezone,
  onTimezoneChange,
  recurrence,
  onRecurrenceChange,
  weekdays,
  onWeekdaysChange,
  dayOfMonth,
  onDayOfMonthChange,
  occurrenceLimit,
  onOccurrenceLimitChange,
  endAtLocal,
  onEndAtChange,
  onFreeTextErrorChange,
  isSaving,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  device: RegistryDevice | null;
  phone: string;
  onPhoneChange: (value: string) => void;
  message: string;
  onMessageChange: (value: string) => void;
  scheduledAtLocal: string;
  onScheduledAtChange: (value: string) => void;
  timezone: string;
  onTimezoneChange: (value: string) => void;
  recurrence: ScheduleRecurrence;
  onRecurrenceChange: (value: ScheduleRecurrence) => void;
  weekdays: number[];
  onWeekdaysChange: (value: number[]) => void;
  dayOfMonth: string;
  onDayOfMonthChange: (value: string) => void;
  occurrenceLimit: string;
  onOccurrenceLimitChange: (value: string) => void;
  endAtLocal: string;
  onEndAtChange: (value: string) => void;
  onFreeTextErrorChange: (error: string | null) => void;
  isSaving: boolean;
  onSubmit: () => void;
}) {
  const {t} = useI18n();

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t.scheduled.createTitle}
      description={t.scheduled.createDesc}
      className="max-w-lg max-h-[90vh] overflow-y-auto"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
        className="space-y-4"
      >
        <ScheduleAccountLine device={device} />

        <div>
          <Label htmlFor="sched-phone">{t.scheduled.recipientLabel}</Label>
          <Input
            id="sched-phone"
            dir="ltr"
            className="mt-1.5"
            value={phone}
            onChange={(e) => onPhoneChange(e.target.value)}
            placeholder={t.scheduled.recipientPlaceholder}
            required
          />
        </div>

        <div>
          <Label htmlFor="sched-message">{t.scheduled.messageLabel}</Label>
          <textarea
            id="sched-message"
            rows={3}
            value={message}
            onChange={(e) => onMessageChange(e.target.value)}
            placeholder={t.scheduled.messagePlaceholder}
            required
            className="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>

        <ScheduleRecurrenceFields
          idPrefix="sched"
          scheduledAtLocal={scheduledAtLocal}
          onScheduledAtChange={onScheduledAtChange}
          timezone={timezone}
          onTimezoneChange={onTimezoneChange}
          recurrence={recurrence}
          onRecurrenceChange={onRecurrenceChange}
          weekdays={weekdays}
          onWeekdaysChange={onWeekdaysChange}
          dayOfMonth={dayOfMonth}
          onDayOfMonthChange={onDayOfMonthChange}
          occurrenceLimit={occurrenceLimit}
          onOccurrenceLimitChange={onOccurrenceLimitChange}
          endAtLocal={endAtLocal}
          onEndAtChange={onEndAtChange}
          onFreeTextErrorChange={onFreeTextErrorChange}
        />

        <ScheduleConfirmationSummary
          recipient={phone}
          device={device}
          scheduledAtLocal={scheduledAtLocal}
          timezone={timezone}
        />

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t.cancel}
          </Button>
          <Button type="submit" disabled={isSaving}>
            {isSaving ? t.loading : t.scheduled.createSubmit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
