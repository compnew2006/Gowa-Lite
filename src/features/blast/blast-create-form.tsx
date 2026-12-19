import {useMemo, useRef, useState} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {AlertTriangle, ChevronLeft, ChevronRight, Eye, Loader2, Rocket, Upload} from 'lucide-react';
import {toast} from 'sonner';
import {createBlastCampaign, listBlastDevices, previewBlast} from '@/api/client';
import type {BlastCampaign, BlastPreview, BlastStatus} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {
  acceptPreviewResponse,
  attemptFor,
  blastDeviceConnectionLabel,
  blastDeviceKey,
  blastDevicePair,
  blastPageSlice,
  defaultIntervalSeconds,
  estimatedDurationSeconds,
  exclusionSummary,
  isIntervalValid,
  isPreviewCurrent,
  isPreviewStaleError,
  launchFingerprint,
  missingCsvColumns,
  newIdempotencyKey,
  parseBlastDeviceKey,
  previewAfterDraftEdit,
  previewDraftHash,
  previewTokenForCreate,
  templateVariables,
  type BlastAttempt,
  type BlastPreviewState,
} from '@/features/blast/blast-utils';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

const selectClass =
  'h-10 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50';
const textareaClass =
  'w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50';

// Exclusion details page size: the server returns every excluded
// row (within the CSV limits) and the operator pages through all
// of them — never a silent first-hundred cut.
const EXCLUDED_PAGE_SIZE = 50;

/**
 * Create flow: draft → server preview (opt-in/caps/opt-outs are the
 * server's call) → explicit ban-risk acknowledgement → launch.
 * The sender is the (connection_id, device_id) pair throughout.
 * Launch is bound to the previewed pair/template/CSV/interval/
 * schedule by the local draft hash AND the server proof
 * (preview_token + draft_hash,
 * stored with that hash and sent back on create), and to one
 * idempotency key per attempt, so a retry never double-creates
 * and an edited draft can never launch on an old preview.
 */
export function BlastCreateForm({
  tenantId,
  status,
  onCreated,
}: {
  // The tenant the super-admin explicitly selected; every call
  // carries it as tenant_id. The section remounts this form per
  // tenant, so a draft/preview/ack never crosses tenants.
  tenantId: string;
  status: BlastStatus;
  onCreated: (campaign: BlastCampaign) => void;
}) {
  const {t, lang} = useI18n();
  const queryClient = useQueryClient();
  const devicesQuery = useQuery({
    queryKey: ['blast-devices', tenantId],
    queryFn: () => listBlastDevices(tenantId),
  });
  const devices = devicesQuery.data ?? [];
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState('');
  // Sender pair: the same device id on several gateways is several
  // senders — selection, hash, preview and create all carry both.
  const [connectionId, setConnectionId] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [template, setTemplate] = useState('');
  const [csvText, setCsvText] = useState('');
  const [csvFileName, setCsvFileName] = useState('');
  const [interval, setIntervalValue] = useState(() =>
    String(defaultIntervalSeconds(status.min_interval_seconds, status.max_interval_seconds)),
  );
  const [scheduledAtLocal, setScheduledAtLocal] = useState('');
  const [riskAck, setRiskAck] = useState(false);
  const [preview, setPreview] = useState<BlastPreviewState<BlastPreview> | null>(null);
  const [previewInvalidated, setPreviewInvalidated] = useState(false);
  // The server said PREVIEW_STALE: preview + token + ack are gone
  // and only a fresh preview can re-arm launch.
  const [previewServerStale, setPreviewServerStale] = useState(false);
  const [excludedOffset, setExcludedOffset] = useState(0);
  // Hash of the draft as of the latest edit, updated synchronously
  // in the edit handlers (not in an effect), so a preview response
  // arriving after an edit is compared against the edited draft —
  // never against a stale render closure.
  const currentHashRef = useRef(
    previewDraftHash({
      connectionId: '',
      deviceId: '',
      messageTemplate: '',
      csvText: '',
      intervalSeconds: defaultIntervalSeconds(
        status.min_interval_seconds,
        status.max_interval_seconds,
      ),
      scheduledAt: '',
    }),
  );
  const [attempt, setAttempt] = useState<BlastAttempt | null>(null);

  const intervalSeconds = Number(interval);
  const intervalValid = isIntervalValid(
    intervalSeconds,
    status.min_interval_seconds,
    status.max_interval_seconds,
  );
  const variables = useMemo(() => templateVariables(template), [template]);
  const missingColumns = useMemo(() => missingCsvColumns(csvText), [csvText]);
  const draft = {
    name,
    connectionId,
    deviceId,
    messageTemplate: template,
    csvText,
    intervalSeconds,
    scheduledAt: scheduledAtLocal,
  };
  const currentPreviewHash = previewDraftHash(draft);
  const previewFresh = isPreviewCurrent(preview, currentPreviewHash);
  const previewStale = previewInvalidated || (preview !== null && !previewFresh);
  // Preview sends the interval + schedule too (the proof binds
  // them), so both must be valid before previewing.
  const scheduleValid =
    scheduledAtLocal === '' || !Number.isNaN(Date.parse(scheduledAtLocal));
  const canPreview =
    Boolean(deviceId) &&
    template.trim().length > 0 &&
    csvText.trim().length > 0 &&
    intervalValid &&
    scheduleValid;
  const canLaunch =
    canPreview &&
    name.trim().length > 0 &&
    intervalValid &&
    previewFresh &&
    previewTokenForCreate(preview, currentPreviewHash) !== null &&
    (preview?.data.valid_count ?? 0) > 0 &&
    riskAck;

  // PREVIEW_STALE from the server (create or preview): the stored
  // proof no longer matches the draft, so drop preview + token +
  // acknowledgement and force a fresh preview. Never retry the
  // same token.
  const forceFreshPreview = () => {
    setPreview(null);
    setPreviewInvalidated(true);
    setPreviewServerStale(true);
    setRiskAck(false);
    toast.error(t.blast.previewServerStale);
  };

  // The request carries its own snapshot + hash as variables: the
  // response is accepted only if that hash is still the current
  // draft hash when it arrives AND it carries the server proof
  // (preview_token + draft_hash, stored with the local hash). A
  // late response for an edited draft is ignored outright — it is
  // never relabelled as the new draft's preview.
  const previewMutation = useMutation({
    mutationFn: (request: {
      hash: string;
      connectionId: string;
      deviceId: string;
      template: string;
      csvText: string;
      intervalSeconds: number;
      scheduledAtLocal: string;
    }) =>
      previewBlast(tenantId, {
        connection_id: request.connectionId,
        device_id: request.deviceId,
        message_template: request.template,
        csv_text: request.csvText,
        interval_seconds: request.intervalSeconds,
        scheduled_at: request.scheduledAtLocal
          ? new Date(request.scheduledAtLocal).toISOString()
          : null,
      }),
    onSuccess: (data, request) => {
      if (request.hash !== currentHashRef.current) return;
      const accepted = acceptPreviewResponse(currentHashRef.current, request.hash, data);
      if (!accepted) {
        // Current draft, but no server proof: fail-closed, launch
        // stays impossible until a preview returns the proof.
        setPreview(null);
        setPreviewInvalidated(true);
        setRiskAck(false);
        toast.error(t.blast.previewProofMissing);
        return;
      }
      setPreview(accepted);
      setPreviewInvalidated(false);
      setPreviewServerStale(false);
      setExcludedOffset(0);
    },
    onError: (err) => {
      if (isPreviewStaleError(err)) {
        forceFreshPreview();
        return;
      }
      toast.error(toApiError(err).message);
    },
  });

  const requestPreview = () => {
    setPreviewInvalidated(false);
    setPreviewServerStale(false);
    previewMutation.mutate({
      hash: currentPreviewHash,
      connectionId,
      deviceId,
      template,
      csvText,
      intervalSeconds,
      scheduledAtLocal,
    });
  };

  // Any edit to the hashed draft (sender pair/template/CSV/
  // interval/schedule) immediately invalidates the stored preview
  // — server token included — and the risk acknowledgement,
  // including while a preview request is still in flight, whose
  // late response then fails the hash check above.
  const applyDraftEdit = (next: {
    connectionId: string;
    deviceId: string;
    template: string;
    csvText: string;
    intervalSeconds: number;
    scheduledAt: string;
  }) => {
    const nextHash = previewDraftHash({
      connectionId: next.connectionId,
      deviceId: next.deviceId,
      messageTemplate: next.template,
      csvText: next.csvText,
      intervalSeconds: next.intervalSeconds,
      scheduledAt: next.scheduledAt,
    });
    if (nextHash === currentHashRef.current) return;
    currentHashRef.current = nextHash;
    if (preview !== null) setPreviewInvalidated(true);
    setPreview(previewAfterDraftEdit(preview, nextHash));
    if (previewMutation.isPending) setPreviewInvalidated(true);
    setRiskAck(false);
  };

  const createMutation = useMutation({
    // Snapshot variables: the exact draft + preview_token the
    // operator acknowledged, never a later render's state.
    mutationFn: (request: {
      idempotencyKey: string;
      previewToken: string;
      name: string;
      connectionId: string;
      deviceId: string;
      template: string;
      csvText: string;
      scheduledAtLocal: string;
      intervalSeconds: number;
    }) =>
      createBlastCampaign(tenantId, {
        name: request.name,
        connection_id: request.connectionId,
        device_id: request.deviceId,
        preview_token: request.previewToken,
        message_template: request.template,
        csv_text: request.csvText,
        ...(request.scheduledAtLocal
          ? {scheduled_at: new Date(request.scheduledAtLocal).toISOString()}
          : {}),
        interval_seconds: request.intervalSeconds,
        idempotency_key: request.idempotencyKey,
      }),
    onSuccess: (campaign) => {
      toast.success(t.blast.createdToast);
      setAttempt(null);
      setPreview(null);
      setPreviewInvalidated(false);
      setPreviewServerStale(false);
      currentHashRef.current = previewDraftHash({
        connectionId,
        deviceId,
        messageTemplate: '',
        csvText: '',
        intervalSeconds,
        scheduledAt: '',
      });
      setRiskAck(false);
      setName('');
      setTemplate('');
      setCsvText('');
      setCsvFileName('');
      setScheduledAtLocal('');
      void queryClient.invalidateQueries({queryKey: ['blast-campaigns', tenantId]});
      void queryClient.invalidateQueries({queryKey: ['blast-status', tenantId]});
      onCreated(campaign);
    },
    onError: (err) => {
      if (isPreviewStaleError(err)) {
        // Proof rejected: force a fresh preview + acknowledgement.
        // The attempt key is kept — no campaign was created, and
        // the re-previewed same draft retries the same attempt.
        forceFreshPreview();
        return;
      }
      // On other errors the attempt (and its key) is kept:
      // pressing launch again with the same draft retries the
      // SAME attempt.
      toast.error(toApiError(err).message);
    },
  });

  const handleLaunch = () => {
    const previewToken = previewTokenForCreate(preview, currentPreviewHash);
    if (!previewToken) return;
    const nextAttempt = attemptFor(attempt, launchFingerprint(draft), newIdempotencyKey);
    setAttempt(nextAttempt);
    createMutation.mutate({
      idempotencyKey: nextAttempt.idempotencyKey,
      previewToken,
      name: name.trim(),
      connectionId,
      deviceId,
      template,
      csvText,
      scheduledAtLocal,
      intervalSeconds,
    });
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    // Read locally; only the text travels, as csv_text.
    const text = await file.text();
    applyDraftEdit({connectionId, deviceId, template, csvText: text, intervalSeconds, scheduledAt: scheduledAtLocal});
    setCsvText(text);
    setCsvFileName(file.name);
  };

  const durationSeconds = previewFresh
    ? estimatedDurationSeconds(preview.data.valid_count, intervalSeconds)
    : 0;
  const durationText =
    durationSeconds < 60
      ? t.blast.durationUnderMinute
      : t.blast.durationMinutes(Math.ceil(durationSeconds / 60));
  // Every excluded row the server returned, one page at a time.
  const excludedPage = blastPageSlice(
    previewFresh ? preview.data.excluded : [],
    EXCLUDED_PAGE_SIZE,
    excludedOffset,
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="blast-name">{t.blast.name}</Label>
          <Input
            id="blast-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t.blast.namePlaceholder}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="blast-device">{t.blast.device}</Label>
          <select
            id="blast-device"
            className={selectClass}
            value={deviceId ? blastDeviceKey({connectionId, deviceId}) : ''}
            onChange={(e) => {
              const pair = parseBlastDeviceKey(e.target.value) ?? {
                connectionId: '',
                deviceId: '',
              };
              applyDraftEdit({...pair, template, csvText, intervalSeconds, scheduledAt: scheduledAtLocal});
              setConnectionId(pair.connectionId);
              setDeviceId(pair.deviceId);
            }}
          >
            <option value="">{t.blast.devicePlaceholder}</option>
            {devices.map((device) => {
              const pair = blastDevicePair(device);
              const title = device.display_name || device.id;
              const connection = blastDeviceConnectionLabel(device);
              const offline = device.state !== undefined && device.state !== 'logged_in';
              return (
                <option key={blastDeviceKey(pair)} value={blastDeviceKey(pair)}>
                  {title} ({device.phone_number || device.id})
                  {connection ? ` · ${t.blast.deviceConnection(connection)}` : ''}
                  {offline ? ` · ${t.blast.deviceOffline}` : ''}
                </option>
              );
            })}
          </select>
          {!devicesQuery.isLoading && devices.length === 0 && (
            <span className="text-xs text-destructive">{t.blast.noDevices}</span>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="blast-template">{t.blast.template}</Label>
        <textarea
          id="blast-template"
          rows={4}
          value={template}
          onChange={(e) => { applyDraftEdit({connectionId, deviceId, template: e.target.value, csvText, intervalSeconds, scheduledAt: scheduledAtLocal}); setTemplate(e.target.value); }}
          placeholder={t.blast.templatePlaceholder}
          className={textareaClass}
        />
        <span className="text-xs text-muted-foreground">{t.blast.templateHint}</span>
        {variables.length > 0 && (
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {t.blast.variablesLabel}:
            {variables.map((variable) => (
              <code
                key={variable}
                dir="ltr"
                className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground"
              >
                {`{{${variable}}}`}
              </code>
            ))}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
        <p className="text-sm font-semibold text-foreground">{t.blast.csvTitle}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{t.blast.csvColumnsHint}</p>
        <code
          dir="ltr"
          className="overflow-x-auto rounded-lg bg-secondary px-3 py-2 text-start font-mono text-xs text-secondary-foreground"
        >
          {t.blast.csvExample}
        </code>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            aria-label={t.blast.csvUpload}
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
            <Upload className="size-4" />
            <span>{t.blast.csvUpload}</span>
          </Button>
          {csvFileName && (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {t.blast.csvFileChosen(csvFileName)}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="blast-csv">{t.blast.csvPasteLabel}</Label>
          <textarea
            id="blast-csv"
            rows={6}
            dir="ltr"
            value={csvText}
            onChange={(e) => {
              applyDraftEdit({connectionId, deviceId, template, csvText: e.target.value, intervalSeconds, scheduledAt: scheduledAtLocal});
              setCsvText(e.target.value);
              setCsvFileName('');
            }}
            placeholder={t.blast.csvPastePlaceholder}
            className={cn(textareaClass, 'font-mono text-xs')}
          />
        </div>
        {missingColumns.length > 0 && (
          <p role="alert" className="text-xs font-medium text-destructive">
            {t.blast.csvMissingColumns(missingColumns.join(', '))}
          </p>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="blast-interval">{t.blast.interval}</Label>
          <Input
            id="blast-interval"
            type="number"
            min={status.min_interval_seconds}
            max={status.max_interval_seconds}
            step={1}
            dir="ltr"
            value={interval}
            onChange={(e) => {
              applyDraftEdit({
                connectionId,
                deviceId,
                template,
                csvText,
                intervalSeconds: Number(e.target.value),
                scheduledAt: scheduledAtLocal,
              });
              setIntervalValue(e.target.value);
            }}
            aria-invalid={!intervalValid}
          />
          <span
            className={cn(
              'text-xs',
              intervalValid ? 'text-muted-foreground' : 'font-medium text-destructive',
            )}
          >
            {intervalValid
              ? t.blast.intervalHint(status.min_interval_seconds, status.max_interval_seconds)
              : t.blast.intervalInvalid(status.min_interval_seconds, status.max_interval_seconds)}
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="blast-scheduled-at">{t.blast.scheduledAt}</Label>
          <Input
            id="blast-scheduled-at"
            type="datetime-local"
            dir="ltr"
            value={scheduledAtLocal}
            onChange={(e) => {
              applyDraftEdit({
                connectionId,
                deviceId,
                template,
                csvText,
                intervalSeconds,
                scheduledAt: e.target.value,
              });
              setScheduledAtLocal(e.target.value);
            }}
          />
          <span className="text-xs text-muted-foreground">{t.blast.scheduledAtHint}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={!canPreview || previewMutation.isPending}
          onClick={requestPreview}
        >
          {previewMutation.isPending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Eye className="size-4" />
          )}
          <span>{t.blast.previewButton}</span>
        </Button>
        {previewServerStale ? (
          <span role="alert" className="text-xs font-medium text-destructive">
            {t.blast.previewServerStale}
          </span>
        ) : (
          previewStale && (
            <span role="alert" className="text-xs font-medium text-destructive">
              {t.blast.previewStale}
            </span>
          )
        )}
      </div>

      {previewFresh && (
        <section
          aria-label={t.blast.previewTitle}
          className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
        >
          <h3 className="text-sm font-bold text-foreground">{t.blast.previewTitle}</h3>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              {label: t.blast.previewTotal, value: preview.data.total_rows},
              {label: t.blast.previewValid, value: preview.data.valid_count},
              {label: t.blast.previewExcluded, value: preview.data.excluded_count},
            ].map((stat) => (
              <div key={stat.label} className="rounded-lg bg-secondary/60 px-2 py-3">
                <p dir="ltr" className="text-lg font-bold tabular-nums text-foreground">
                  {stat.value}
                </p>
                <p className="text-xs text-muted-foreground">{stat.label}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t.blast.estimatedDuration(durationText)}</p>

          {preview.data.excluded.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-semibold text-foreground">{t.blast.excludedTitle}</p>
              <p className="flex flex-wrap gap-1.5">
                {exclusionSummary(preview.data.excluded).map(({reason, count}) => (
                  <span
                    key={reason}
                    className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
                  >
                    {t.blast.reasons[reason] ?? reason}:{' '}
                    <bdi dir="ltr" className="tabular-nums">
                      {count}
                    </bdi>
                  </span>
                ))}
              </p>
              <div className="max-h-64 overflow-auto rounded-lg border border-border">
                <table className="w-full text-start text-xs">
                  <thead className="sticky top-0 bg-secondary text-secondary-foreground">
                    <tr>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.excludedRow}</th>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.excludedPhone}</th>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.excludedReason}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {excludedPage.rows.map((row, index) => (
                      <tr key={`${row.row}-${row.phone}-${index}`}>
                        <td dir="ltr" className="px-3 py-1.5 text-start tabular-nums">
                          {row.row}
                        </td>
                        <td dir="ltr" className="px-3 py-1.5 text-start tabular-nums">
                          {row.phone}
                        </td>
                        <td className="px-3 py-1.5">
                          {t.blast.reasons[row.reason] ?? row.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(excludedPage.info.hasPrev || excludedPage.info.hasNext) && (
                <div className="flex items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!excludedPage.info.hasPrev}
                    onClick={() =>
                      setExcludedOffset(
                        Math.max(0, excludedPage.offset - EXCLUDED_PAGE_SIZE),
                      )
                    }
                  >
                    {lang === 'ar' ? (
                      <ChevronRight className="size-4" />
                    ) : (
                      <ChevronLeft className="size-4" />
                    )}
                    <span>{t.blast.prevPage}</span>
                  </Button>
                  <span dir="ltr" className="text-xs tabular-nums text-muted-foreground">
                    {t.blast.pageRangeOf(
                      excludedPage.info.from,
                      excludedPage.info.to,
                      excludedPage.info.total,
                    )}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!excludedPage.info.hasNext}
                    onClick={() => setExcludedOffset(excludedPage.offset + EXCLUDED_PAGE_SIZE)}
                  >
                    <span>{t.blast.nextPage}</span>
                    {lang === 'ar' ? (
                      <ChevronLeft className="size-4" />
                    ) : (
                      <ChevronRight className="size-4" />
                    )}
                  </Button>
                </div>
              )}
            </div>
          )}

          {preview.data.sample.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-semibold text-foreground">{t.blast.sampleTitle}</p>
              <ul className="flex flex-col gap-2">
                {preview.data.sample.map((sample, index) => (
                  <li
                    key={`${sample.phone}-${index}`}
                    className="rounded-lg border border-border bg-background px-3 py-2"
                  >
                    <p dir="ltr" className="text-start text-xs font-medium tabular-nums text-muted-foreground">
                      {sample.phone}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">
                      {sample.rendered}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <section
        aria-label={t.blast.riskTitle}
        className="flex flex-col gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4"
      >
        <h3 className="flex items-center gap-2 text-sm font-bold text-destructive">
          <AlertTriangle className="size-4 shrink-0" />
          {t.blast.riskTitle}
        </h3>
        <p className="text-sm leading-relaxed text-foreground">{t.blast.riskBody}</p>
        <p
          dir={lang === 'ar' ? 'ltr' : 'rtl'}
          className="text-xs leading-relaxed text-muted-foreground"
        >
          {t.blast.riskBodyOther}
        </p>
        <label
          className={cn(
            'mt-1 flex items-start gap-2 text-sm font-medium text-foreground',
            previewFresh ? 'cursor-pointer' : 'cursor-not-allowed opacity-60',
          )}
        >
          <input
            type="checkbox"
            checked={riskAck && previewFresh}
            disabled={!previewFresh}
            onChange={(e) => setRiskAck(e.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
          <span>{t.blast.riskAck}</span>
        </label>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!canLaunch || createMutation.isPending} onClick={handleLaunch}>
          {createMutation.isPending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Rocket className="size-4" />
          )}
          <span>{t.blast.launchButton}</span>
        </Button>
        {!previewFresh && (
          <span className="text-xs text-muted-foreground">{t.blast.launchNeedsPreview}</span>
        )}
        {previewFresh && preview.data.valid_count === 0 && (
          <span role="alert" className="text-xs font-medium text-destructive">
            {t.blast.launchNoValid}
          </span>
        )}
      </div>
    </div>
  );
}
