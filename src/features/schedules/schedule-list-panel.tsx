import {useMemo} from 'react';
import {AlertCircle, Ban, CalendarClock, Pause, Pencil, Play, Search} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
import type {ScheduleStatus, ScheduledSend} from '@/api/types';
import {
  getSchedulePreviewText,
  getScheduleRecipient,
  statusToneClass,
} from '@/features/schedules/schedule-utils';
import {formatDate} from '@/lib/format';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

// Phase 6.2: status filters + search/type filters + table + pagination moved
// verbatim from src/pages/scheduled.tsx. The page keeps the queries and the
// action/edit mutations; this panel only renders rows and reports clicks.
export function ScheduleListPanel({
  statusFilter,
  onStatusFilterChange,
  searchInput,
  onSearchInputChange,
  messageTypeFilter,
  onMessageTypeFilterChange,
  isLoading,
  error,
  onRetry,
  rows,
  total,
  offset,
  pageSize,
  onOffsetChange,
  canManageSchedules,
  isActionPending,
  isEditPending,
  onEdit,
  onPause,
  onResume,
  onCancel,
}: {
  statusFilter: 'all' | ScheduleStatus;
  onStatusFilterChange: (key: 'all' | ScheduleStatus) => void;
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  messageTypeFilter: string;
  onMessageTypeFilterChange: (value: string) => void;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  rows: ScheduledSend[];
  total: number;
  offset: number;
  pageSize: number;
  onOffsetChange: (offset: number) => void;
  canManageSchedules: boolean;
  isActionPending: boolean;
  isEditPending: boolean;
  onEdit: (item: ScheduledSend) => void;
  onPause: (item: ScheduledSend) => void;
  onResume: (item: ScheduledSend) => void;
  onCancel: (item: ScheduledSend) => void;
}) {
  const {lang, t} = useI18n();

  const statusLabels = useMemo<Record<ScheduleStatus, string>>(
    () => ({
      active: t.scheduled.statusActive,
      running: t.scheduled.statusRunning,
      paused: t.scheduled.statusPaused,
      completed: t.scheduled.statusCompleted,
      failed: t.scheduled.statusFailed,
      cancelled: t.scheduled.statusCancelled,
    }),
    [t],
  );

  const recurrenceLabels: Record<string, string> = {
    once: t.scheduled.recurrenceOnce,
    daily: t.scheduled.recurrenceDaily,
    weekly: t.scheduled.recurrenceWeekly,
    monthly: t.scheduled.recurrenceMonthly,
  };

  const fromIdx = total === 0 ? 0 : offset + 1;
  const toIdx = Math.min(offset + rows.length, total);

  const statusFilters: Array<{key: 'all' | ScheduleStatus; label: string}> = [
    {key: 'all', label: t.scheduled.statusAll},
    {key: 'active', label: t.scheduled.statusActive},
    {key: 'running', label: t.scheduled.statusRunning},
    {key: 'paused', label: t.scheduled.statusPaused},
    {key: 'completed', label: t.scheduled.statusCompleted},
    {key: 'failed', label: t.scheduled.statusFailed},
    {key: 'cancelled', label: t.scheduled.statusCancelled},
  ];

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3"
        data-testid="schedule-status-filters"
        // P1-22: active = waiting for its time, running = sending now.
        // Confirmed against the gateway worker (ClaimNextScheduledSend
        // flips a due active job to running while it is delivered).
        title={t.scheduled.statusFilterHint}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {statusFilters.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onStatusFilterChange(item.key)}
              title={
                item.key === 'active'
                  ? t.scheduled.statusActiveHint
                  : item.key === 'running'
                    ? t.scheduled.statusRunningHint
                    : undefined
              }
              className={cn(
                'h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition-colors',
                statusFilter === item.key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => onSearchInputChange(e.target.value)}
              placeholder={t.scheduled.searchPlaceholder}
              className="h-9 w-56 ps-8 text-xs"
            />
          </div>

          <select
            value={messageTypeFilter}
            onChange={(e) => onMessageTypeFilterChange(e.target.value)}
            aria-label={t.scheduled.colType}
            className="h-9 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <option value="all">{t.scheduled.typeAll}</option>
            <option value="text">{t.scheduled.typeText}</option>
            <option value="image">{t.scheduled.typeImage}</option>
            <option value="video">{t.scheduled.typeVideo}</option>
            <option value="document">{t.scheduled.typeDocument}</option>
            <option value="audio">{t.scheduled.typeAudio}</option>
          </select>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2 rounded-xl border border-border bg-card p-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : error ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          <div className="flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" />
            <span>{toApiError(error).message}</span>
          </div>
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t.retry}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center">
          <CalendarClock className="mx-auto size-8 text-muted-foreground" />
          <p className="mt-2 text-sm text-muted-foreground">{t.scheduled.empty}</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colRecipient}</th>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colType}</th>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colContent}</th>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colRecurrence}</th>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colNextRun}</th>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colProgress}</th>
                  <th className="px-4 py-3 font-medium">{t.scheduled.colStatus}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.scheduled.colActions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((item) => {
                  const canPause = item.status === 'active';
                  const canResume = item.status === 'paused';
                  const canCancel = item.status === 'active' || item.status === 'paused';
                  const nextRunRaw = item.next_run_at || item.scheduled_at;
                  // P1-2: content reads content/message/summary/caption/
                  // filename; recipient falls back through phone/to.
                  const previewText = getSchedulePreviewText(item);
                  // Per-row ownership gate: the server annotates each item
                  // with can_manage (owner or supervisor). Fall back to
                  // the list-wide permission only when unannotated.
                  const canManageRow = item.can_manage ?? canManageSchedules;
                  const manageDisabledTitle = !canManageSchedules
                    ? t.scheduled.manageRequiresSupervisor
                    : !canManageRow
                      ? t.scheduled.createdByAnotherAgent
                      : undefined;

                  return (
                    <tr key={item.id} className="hover:bg-muted/20">
                      <td className="px-4 py-3 font-mono text-xs text-foreground" dir="ltr">
                        {getScheduleRecipient(item)}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {item.message_type}
                      </td>
                      <td className="max-w-xs px-4 py-3">
                        <p className="truncate text-xs text-foreground" title={previewText}>
                          {previewText}
                        </p>
                        {item.last_error && (
                          <p
                            className="mt-0.5 truncate text-[11px] text-destructive"
                            title={item.last_error}
                          >
                            {item.last_error}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground">
                        {recurrenceLabels[item.recurrence] || item.recurrence}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {nextRunRaw ? formatDate(nextRunRaw, lang) : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {item.occurrence_limit
                          ? `${item.occurrence_count}/${item.occurrence_limit}`
                          : item.occurrence_count}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                        <span className={statusToneClass(item.status)}>
                          {statusLabels[item.status] || item.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-end">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {(canPause || canResume) && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={
                                !canManageRow ||
                                isActionPending ||
                                isEditPending
                              }
                              onClick={() => onEdit(item)}
                              title={manageDisabledTitle ?? t.scheduled.editSchedule}
                            >
                              <Pencil className="size-3.5" />
                              <span>{t.scheduled.editSchedule}</span>
                            </Button>
                          )}
                          {canPause && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!canManageRow || isActionPending}
                              onClick={() => onPause(item)}
                              title={manageDisabledTitle ?? t.scheduled.pause}
                            >
                              <Pause className="size-3.5" />
                              <span>{t.scheduled.pause}</span>
                            </Button>
                          )}
                          {canResume && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!canManageRow || isActionPending}
                              onClick={() => onResume(item)}
                              title={manageDisabledTitle ?? t.scheduled.resume}
                            >
                              <Play className="size-3.5" />
                              <span>{t.scheduled.resume}</span>
                            </Button>
                          )}
                          {canCancel && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                              disabled={!canManageRow || isActionPending}
                              onClick={() => onCancel(item)}
                              title={manageDisabledTitle ?? t.scheduled.cancelSchedule}
                            >
                              <Ban className="size-3.5" />
                              <span>{t.scheduled.cancelSchedule}</span>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {total > pageSize && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t.scheduled.paginationInfo(fromIdx, toIdx, total)}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => onOffsetChange(Math.max(offset - pageSize, 0))}
                >
                  {t.scheduled.prevPage}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset + pageSize >= total}
                  onClick={() => onOffsetChange(offset + pageSize)}
                >
                  {t.scheduled.nextPage}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
