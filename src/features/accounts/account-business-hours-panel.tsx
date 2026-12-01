import {useEffect, useMemo, useState, type FormEvent} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Clock, Loader2, Plus, Save, Trash2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {getBusinessHours, saveBusinessHours} from '@/api/client';
import type {BusinessHourWindowInput} from '@/api/contracts/workflow';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {Switch} from '@/components/ui/switch';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {cn} from '@/lib/utils';
import {
  isValidBusinessWindow,
  parseHHMM,
  windowsOverlap,
} from '../../../shared/business-hours.ts';

// Week order in the day picker: the Arabic week starts on Saturday.
const DAY_PICKER_ORDER = [6, 0, 1, 2, 3, 4, 5];

const COMMON_OFFSETS_MIN = [-300, -180, -60, 0, 60, 120, 180, 210, 240, 270, 330];

function formatOffsetLabel(offsetMin: number): string {
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `UTC${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

interface WindowDraft extends BusinessHourWindowInput {
  key: string;
}

let windowKeySeq = 0;
function nextWindowKey(): string {
  windowKeySeq += 1;
  return `window-${windowKeySeq}`;
}

function toDraft(window: BusinessHourWindowInput): WindowDraft {
  return {...window, days: [...window.days], key: nextWindowKey()};
}

export function AccountBusinessHoursPanel({
  deviceId,
  // Review fix (2.7 residue): the settings belong to the (connection,
  // device) pair — the workspace passes the device's connection_id.
  connectionId,
  canWrite,
}: {
  deviceId: string;
  connectionId?: string;
  canWrite: boolean;
}) {
  const {t} = useI18n();
  const navigate = useNavigate();
  const copy = t.accounts.businessHours;
  const queryClient = useQueryClient();
  const queryKey = ['account-business-hours', connectionId ?? TRANSITIONAL_CONNECTION_ID, deviceId] as const;

  const query = useQuery({
    queryKey,
    queryFn: () => getBusinessHours(deviceId, connectionId),
    staleTime: 0,
  });

  const [enabled, setEnabled] = useState(false);
  const [utcOffsetMin, setUtcOffsetMin] = useState(180);
  const [windows, setWindows] = useState<WindowDraft[]>([]);
  const [variants, setVariants] = useState<string[]>(['']);
  const [minDelay, setMinDelay] = useState(2);
  const [maxDelay, setMaxDelay] = useState(5);

  useEffect(() => {
    if (!query.data) return;
    setEnabled(query.data.enabled);
    setUtcOffsetMin(query.data.utc_offset_min);
    setWindows(query.data.windows.map((w) => toDraft(w)));
    setVariants(query.data.away_messages);
    setMinDelay(query.data.min_delay_min);
    setMaxDelay(query.data.max_delay_min);
  }, [query.data]);

  const offsetOptions = useMemo(() => {
    const extra = new Set<number>(COMMON_OFFSETS_MIN);
    extra.add(utcOffsetMin);
    return Array.from(extra).sort((a, b) => a - b);
  }, [utcOffsetMin]);

  const saveMutation = useMutation({
    mutationFn: () =>
      saveBusinessHours(
        deviceId,
        {
          enabled,
          utc_offset_min: utcOffsetMin,
          away_messages: variants.map((v) => v.trim()),
          min_delay_min: minDelay,
          max_delay_min: maxDelay,
          windows: windows.map(({days, start_time, end_time}) => ({days, start_time, end_time})),
        },
        connectionId,
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      toastWithView(copy.savedToast, {
        label: t.scheduled.viewAction,
        to: '/accounts',
        navigate,
      });
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const data = query.data;

  const invalidWindow = useMemo(
    () => windows.some((w) => parseHHMM(w.start_time) === null || !isValidBusinessWindow(w)),
    [windows],
  );
  const overlappingWindows = useMemo(() => {
    for (let i = 0; i < windows.length; i++) {
      for (let j = i + 1; j < windows.length; j++) {
        if (windowsOverlap(windows[i], windows[j])) return true;
      }
    }
    return false;
  }, [windows]);
  const emptyVariant = variants.some((v) => !v.trim());
  const badDelay =
    !Number.isInteger(minDelay) ||
    !Number.isInteger(maxDelay) ||
    minDelay < 0 ||
    maxDelay > 60 ||
    minDelay > maxDelay;
  const validationError = invalidWindow
    ? copy.invalidTimeError
    : overlappingWindows
      ? copy.overlapError
      : null;

  const payloadJson = useMemo(
    () =>
      JSON.stringify({
        enabled,
        utc_offset_min: utcOffsetMin,
        away_messages: variants.map((v) => v.trim()),
        min_delay_min: minDelay,
        max_delay_min: maxDelay,
        windows: windows.map(({days, start_time, end_time}) => ({
          days: [...days].sort((a, b) => a - b),
          start_time,
          end_time,
        })),
      }),
    [enabled, utcOffsetMin, variants, minDelay, maxDelay, windows],
  );
  const savedJson = useMemo(() => {
    if (!data) return '';
    return JSON.stringify({
      enabled: data.enabled,
      utc_offset_min: data.utc_offset_min,
      away_messages: data.away_messages,
      min_delay_min: data.min_delay_min,
      max_delay_min: data.max_delay_min,
      windows: data.windows.map(({days, start_time, end_time}) => ({
        days: [...days].sort((a, b) => a - b),
        start_time,
        end_time,
      })),
    });
  }, [data]);
  const isDirty = Boolean(data) && payloadJson !== savedJson;
  const canSave =
    canWrite && isDirty && !validationError && !emptyVariant && !badDelay && !saveMutation.isPending;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    saveMutation.mutate();
  };

  const toggleDay = (windowKey: string, day: number) => {
    setWindows((prev) =>
      prev.map((w) => {
        if (w.key !== windowKey) return w;
        const nextDays = w.days.includes(day)
          ? w.days.filter((d) => d !== day)
          : [...w.days, day];
        return {...w, days: nextDays};
      }),
    );
  };

  const updateWindow = (windowKey: string, patch: Partial<BusinessHourWindowInput>) => {
    setWindows((prev) => prev.map((w) => (w.key === windowKey ? {...w, ...patch} : w)));
  };

  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Clock className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{copy.title}</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{copy.description}</p>
        </div>
      </div>

      {query.isPending ? (
        <Skeleton className="mt-4 h-40 w-full" />
      ) : !data ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">
            {copy.loadError}
          </p>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t.refresh}
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background/60 px-4 py-3">
            <div className="min-w-0">
              <Label htmlFor="business-hours-enabled" className="text-sm font-medium text-foreground">
                {copy.enable}
              </Label>
              <p className="mt-0.5 text-xs text-muted-foreground">{copy.enableDesc}</p>
            </div>
            <Switch
              id="business-hours-enabled"
              checked={enabled}
              disabled={!canWrite || saveMutation.isPending}
              onCheckedChange={setEnabled}
              ariaLabel={copy.enable}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="business-hours-offset">{copy.offsetLabel}</Label>
            <select
              id="business-hours-offset"
              dir="ltr"
              value={utcOffsetMin}
              disabled={!canWrite || saveMutation.isPending}
              onChange={(e) => setUtcOffsetMin(Number(e.target.value))}
              className="flex h-10 w-full max-w-xs rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {offsetOptions.map((offset) => (
                <option key={offset} value={offset}>
                  {formatOffsetLabel(offset)}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground">{copy.offsetHint}</p>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-medium text-foreground">{copy.windowsTitle}</h4>
              {canWrite && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saveMutation.isPending}
                  onClick={() =>
                    setWindows((prev) => [
                      ...prev,
                      toDraft({days: [6, 0, 1, 2, 3, 4], start_time: '08:00', end_time: '15:00'}),
                    ])
                  }
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{copy.addWindow}</span>
                </Button>
              )}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.windowsHint}</p>

            {windows.length === 0 && (
              <p className="rounded-lg border border-border bg-background/60 px-3.5 py-2.5 text-xs text-muted-foreground">
                {copy.noWindowsHint}
              </p>
            )}

            {windows.map((window, index) => (
              <div
                key={window.key}
                className="space-y-3 rounded-lg border border-border bg-background/60 p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground tabular-nums">
                    {index + 1}
                  </span>
                  {canWrite && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={saveMutation.isPending}
                      onClick={() => setWindows((prev) => prev.filter((w) => w.key !== window.key))}
                      aria-label={copy.removeWindow}
                      title={copy.removeWindow}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>

                <fieldset>
                  <legend className="mb-1.5 text-xs font-medium text-foreground">
                    {copy.daysLabel}
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {DAY_PICKER_ORDER.map((day) => {
                      const active = window.days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={active}
                          disabled={!canWrite || saveMutation.isPending}
                          onClick={() => toggleDay(window.key, day)}
                          className={cn(
                            'h-8 cursor-pointer rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed',
                            active
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
                          )}
                        >
                          {copy.weekdays[day]}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`business-hours-start-${window.key}`}>{copy.startLabel}</Label>
                    <Input
                      id={`business-hours-start-${window.key}`}
                      dir="ltr"
                      inputMode="numeric"
                      placeholder={copy.timePlaceholder}
                      value={window.start_time}
                      disabled={!canWrite || saveMutation.isPending}
                      onChange={(e) => updateWindow(window.key, {start_time: e.target.value})}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`business-hours-end-${window.key}`}>{copy.endLabel}</Label>
                    <Input
                      id={`business-hours-end-${window.key}`}
                      dir="ltr"
                      inputMode="numeric"
                      placeholder={copy.timePlaceholder}
                      value={window.end_time}
                      disabled={!canWrite || saveMutation.isPending}
                      onChange={(e) => updateWindow(window.key, {end_time: e.target.value})}
                      className="tabular-nums"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground">{copy.endMidnightHint}</p>
              </div>
            ))}

            {validationError && (
              <p role="alert" className="text-xs text-destructive">
                {validationError}
              </p>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-medium text-foreground">{copy.variantsTitle}</h4>
              {canWrite && variants.length < 4 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saveMutation.isPending}
                  onClick={() => setVariants((prev) => [...prev, ''])}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{copy.addVariant}</span>
                </Button>
              )}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.variantsHint}</p>

            {variants.map((variant, index) => (
              <div key={index} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`business-hours-variant-${index}`}>
                    {copy.variantLabel(index + 1)}
                  </Label>
                  {canWrite && variants.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={saveMutation.isPending}
                      onClick={() => setVariants((prev) => prev.filter((_, i) => i !== index))}
                      aria-label={copy.removeVariant}
                      title={copy.removeVariant}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <textarea
                  id={`business-hours-variant-${index}`}
                  value={variant}
                  disabled={!canWrite || saveMutation.isPending}
                  onChange={(e) =>
                    setVariants((prev) => prev.map((v, i) => (i === index ? e.target.value : v)))
                  }
                  placeholder={copy.variantPlaceholder}
                  rows={3}
                  className="flex min-h-[72px] w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
            ))}
          </div>

          <div className="space-y-1.5">
            <h4 className="text-sm font-medium text-foreground">{copy.delayTitle}</h4>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.delayHint}</p>
            <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
              <Label htmlFor="business-hours-delay-min">{copy.delayFrom}</Label>
              <Input
                id="business-hours-delay-min"
                dir="ltr"
                type="number"
                min={0}
                max={60}
                value={minDelay}
                disabled={!canWrite || saveMutation.isPending}
                onChange={(e) => setMinDelay(Number(e.target.value))}
                className="w-20 tabular-nums"
              />
              <Label htmlFor="business-hours-delay-max">{copy.delayTo}</Label>
              <Input
                id="business-hours-delay-max"
                dir="ltr"
                type="number"
                min={0}
                max={60}
                value={maxDelay}
                disabled={!canWrite || saveMutation.isPending}
                onChange={(e) => setMaxDelay(Number(e.target.value))}
                className="w-20 tabular-nums"
              />
              <span className="text-xs text-muted-foreground">{copy.delayMinutes}</span>
            </div>
            {badDelay && (
              <p role="alert" className="text-xs text-destructive">
                {copy.delayError}
              </p>
            )}
          </div>

          {canWrite && (
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={!canSave}>
                {saveMutation.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="size-3.5" aria-hidden="true" />
                )}
                <span>{copy.saveButton}</span>
              </Button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
