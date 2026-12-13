import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {CalendarDays, ChevronLeft, ChevronRight} from 'lucide-react';
import {
  formatFullDate,
  formatLocalDay,
  formatMonthName,
  formatWeekdayName,
} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

/**
 * DatePicker — an in-app calendar popup for the platform-admin expiry
 * fields.
 *
 * These fields used a native `<input type="date">`. The native picker is a
 * browser-chrome popup that only opens from the small calendar indicator
 * on the edge of the field: clicking the field itself just focuses it for
 * typing, which reads as "the datepicker never opens" — and in the RTL
 * shell the indicator sits on the far edge of a narrow field, so it is
 * easy to miss. This component replaces it with a calendar popup that
 * opens on a click anywhere in the field.
 *
 * The value is always the API shape: `YYYY-MM-DD` (empty string = no
 * date), so the callers keep their existing `expires_at` handling.
 *
 * The popup is portaled to the body and positioned against the trigger
 * (like Dialog): the admin page scrolls its own content, so an absolutely
 * positioned calendar inside that container would be clipped.
 */

const PANEL_WIDTH = 288; // w-72
const VIEWPORT_MARGIN = 8;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Parse `YYYY-MM-DD` into a local date (no timezone shift). */
export function parseISODate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  // Rejects overflow dates such as 2026-02-31.
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

/** Format a local date as `YYYY-MM-DD`. */
export function toISODate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

export interface DatePickerProps {
  id?: string;
  /** `YYYY-MM-DD`, or an empty string for "no date". */
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

interface PanelPosition {
  top: number;
  left: number;
  above: boolean;
}

export function DatePicker({
  id,
  value,
  onChange,
  ariaLabel,
  placeholder,
  disabled,
  className,
}: DatePickerProps) {
  const {lang, isRtl, t} = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => parseISODate(value), [value]);
  const [view, setView] = useState<Date>(() => startOfMonth(selected ?? new Date()));
  const [position, setPosition] = useState<PanelPosition | null>(null);

  // Keep the visible month in sync with the value whenever the popup is
  // closed (e.g. the tenant list re-renders with a saved expiry).
  useEffect(() => {
    if (!open) setView(startOfMonth(selected ?? new Date()));
  }, [open, selected]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const panelHeight = panel?.offsetHeight ?? 0;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const above = panelHeight > 0 && spaceBelow < panelHeight && spaceAbove > spaceBelow;
    const top = above
      ? Math.max(VIEWPORT_MARGIN, rect.top - panelHeight - VIEWPORT_MARGIN)
      : rect.bottom + VIEWPORT_MARGIN;
    // RTL: align the panel's right edge with the trigger's right edge.
    const rawLeft = isRtl ? rect.right - PANEL_WIDTH : rect.left;
    const left = Math.min(
      Math.max(rawLeft, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, window.innerWidth - PANEL_WIDTH - VIEWPORT_MARGIN),
    );
    setPosition({top, left, above});
  }, [isRtl]);

  // Measure the mounted panel so the popup can flip above the field when
  // there is no room below it.
  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onReflow = () => updatePosition();
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Arabic calendars start on Saturday (Friday/Saturday weekend), English
  // ones on Sunday.
  const weekStart = lang === 'en' ? 0 : 6;
  const weekdayLabels = useMemo(() => {
    // 2024-01-07 is a Sunday; offset it by the first day of the week.
    return Array.from({length: 7}, (_, index) => {
      const date = new Date(2024, 0, 7 + ((weekStart + index) % 7));
      return formatWeekdayName(date, lang);
    });
  }, [lang]);

  const leadingBlanks = useMemo(() => {
    const firstWeekday = new Date(view.getFullYear(), view.getMonth(), 1).getDay();
    return (firstWeekday - weekStart + 7) % 7;
  }, [view, weekStart]);

  const daysInMonth = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
  const todayISO = toISODate(new Date());

  const choose = (date: Date) => {
    onChange(toISODate(date));
    setOpen(false);
    triggerRef.current?.focus();
  };

  const monthLabel = `${formatMonthName(view, lang)} ${view.getFullYear()}`;
  const displayText = selected
    ? formatLocalDay(selected, lang)
    : (placeholder ?? t.datePicker.pickDate);

  const PreviousIcon = isRtl ? ChevronRight : ChevronLeft;
  const NextIcon = isRtl ? ChevronLeft : ChevronRight;

  const panel = open ? (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t.datePicker.title}
      data-testid="date-picker-panel"
      className="fixed z-50 w-72 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg"
      style={{
        top: position?.top ?? -9999,
        left: position?.left ?? -9999,
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setView((current) => addMonths(current, -1))}
          aria-label={t.datePicker.previousMonth}
          data-testid="date-picker-prev-month"
          className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <PreviousIcon className="size-4" />
        </button>
        <span className="text-sm font-semibold text-foreground">{monthLabel}</span>
        <button
          type="button"
          onClick={() => setView((current) => addMonths(current, 1))}
          aria-label={t.datePicker.nextMonth}
          data-testid="date-picker-next-month"
          className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <NextIcon className="size-4" />
        </button>
      </div>

      <div className="mb-1 grid grid-cols-7 gap-1">
        {weekdayLabels.map((label) => (
          <span
            key={label}
            className="text-center text-[11px] font-medium text-muted-foreground"
          >
            {label}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {Array.from({length: leadingBlanks}, (_, index) => (
          <span key={`blank-${index}`} aria-hidden="true" />
        ))}
        {Array.from({length: daysInMonth}, (_, index) => {
          const day = index + 1;
          const date = new Date(view.getFullYear(), view.getMonth(), day);
          const iso = toISODate(date);
          const isSelected = iso === value;
          const isToday = iso === todayISO;
          return (
            <button
              key={iso}
              type="button"
              onClick={() => choose(date)}
              aria-label={formatFullDate(date, lang)}
              aria-pressed={isSelected}
              data-testid="date-picker-day"
              className={cn(
                'flex h-8 cursor-pointer items-center justify-center rounded-lg text-xs tabular-nums text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
                isToday && !isSelected && 'border border-primary text-primary',
                isSelected && 'bg-primary text-primary-foreground hover:bg-primary/90',
              )}
            >
              {day}
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2">
        <button
          type="button"
          onClick={() => choose(new Date())}
          data-testid="date-picker-today"
          className="cursor-pointer rounded-lg px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          {t.datePicker.today}
        </button>
        <button
          type="button"
          onClick={() => {
            onChange('');
            setOpen(false);
            triggerRef.current?.focus();
          }}
          data-testid="date-picker-clear"
          className="cursor-pointer rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {t.datePicker.clear}
        </button>
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-testid="date-picker-trigger"
        onClick={() => setOpen((current) => !current)}
        className={cn(
          'flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
      >
        <span
          dir="ltr"
          className={cn('truncate', !selected && 'text-muted-foreground')}
        >
          {displayText}
        </span>
        <CalendarDays className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {panel && typeof document !== 'undefined'
        ? createPortal(panel, document.body)
        : null}
    </>
  );
}
