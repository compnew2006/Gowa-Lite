import {useEffect, useState} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Ban, ChevronLeft, ChevronRight, Loader2, Pause, Play} from 'lucide-react';
import {toast} from 'sonner';
import {actionBlastCampaign, getBlastCampaign, listBlastCampaigns} from '@/api/client';
import type {BlastCampaign, BlastCampaignAction} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {
  blastLastPageOffset,
  blastPageInfo,
  campaignActions,
  isCampaignActive,
} from '@/features/blast/blast-utils';
import {formatDate} from '@/lib/format';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

const PAGE_SIZE = 50;
// Light polling only while something is actually sending.
const POLL_MS = 15_000;

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'running':
      return 'bg-primary/10 text-primary';
    case 'paused':
    case 'scheduled':
      return 'bg-secondary text-secondary-foreground';
    case 'completed':
      return 'bg-accent text-accent-foreground';
    case 'cancelled':
    case 'failed':
      return 'bg-destructive/10 text-destructive';
    default:
      return 'bg-secondary text-secondary-foreground';
  }
}

export function BlastCampaignsPanel({
  tenantId,
  selectedId,
  onSelect,
}: {
  // Explicitly selected tenant (super-admin only surface); every
  // call carries it as tenant_id and every query key is scoped by
  // it, so one tenant's campaigns never render under another.
  tenantId: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const {t, lang} = useI18n();
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [listOffset, setListOffset] = useState(0);

  // Paged contract {data, total, limit, offset}: page through the
  // full total instead of silently stopping at a server cap.
  const campaignsQuery = useQuery({
    queryKey: ['blast-campaigns', tenantId, listOffset],
    queryFn: () => listBlastCampaigns(tenantId, PAGE_SIZE, listOffset),
    refetchInterval: (query) =>
      (query.state.data?.data ?? []).some((campaign) => isCampaignActive(campaign.status))
        ? POLL_MS
        : false,
  });
  const campaigns = campaignsQuery.data?.data ?? [];
  const campaignsTotal = campaignsQuery.data?.total ?? 0;
  const listPage = blastPageInfo(campaignsTotal, PAGE_SIZE, listOffset, campaigns.length);
  const selected = campaigns.find((campaign) => campaign.id === selectedId) ?? null;

  // If the total shrank under the current page (cancellations,
  // another operator), step back to the last page with rows
  // instead of showing an empty page that looks like no campaigns.
  useEffect(() => {
    if (campaignsQuery.data && listOffset > 0 && listOffset >= campaignsTotal) {
      setListOffset(blastLastPageOffset(campaignsTotal, PAGE_SIZE));
    }
  }, [campaignsQuery.data, campaignsTotal, listOffset]);

  const detailQuery = useQuery({
    queryKey: ['blast-campaign', tenantId, selectedId, offset],
    queryFn: () => getBlastCampaign(tenantId, selectedId!, PAGE_SIZE, offset),
    enabled: Boolean(selectedId),
    refetchInterval: (query) =>
      query.state.data && isCampaignActive(query.state.data.status) ? POLL_MS : false,
  });

  const actionMutation = useMutation({
    mutationFn: ({id, action}: {id: string; action: BlastCampaignAction}) =>
      actionBlastCampaign(tenantId, id, action),
    onSuccess: () => {
      toast.success(t.blast.actionDoneToast);
      void queryClient.invalidateQueries({queryKey: ['blast-campaigns', tenantId]});
      void queryClient.invalidateQueries({queryKey: ['blast-campaign', tenantId]});
      void queryClient.invalidateQueries({queryKey: ['blast-status', tenantId]});
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const runAction = (campaign: BlastCampaign, action: BlastCampaignAction) => {
    if (action === 'cancel' && !window.confirm(t.blast.cancelConfirm(campaign.name))) return;
    actionMutation.mutate({id: campaign.id, action});
  };

  const actionButton = (campaign: BlastCampaign, action: BlastCampaignAction) => {
    const busy =
      actionMutation.isPending &&
      actionMutation.variables?.id === campaign.id &&
      actionMutation.variables?.action === action;
    const label =
      action === 'pause' ? t.blast.pause : action === 'resume' ? t.blast.resume : t.blast.cancelCampaign;
    const Icon = action === 'pause' ? Pause : action === 'resume' ? Play : Ban;
    return (
      <Button
        key={action}
        variant={action === 'cancel' ? 'ghost' : 'outline'}
        size="sm"
        disabled={actionMutation.isPending}
        onClick={() => runAction(campaign, action)}
        className={action === 'cancel' ? 'text-destructive' : undefined}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Icon className="size-3.5" />}
        <span>{label}</span>
      </Button>
    );
  };

  const countsLine = (campaign: BlastCampaign) => (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      {[
        {label: t.blast.countTotal, value: campaign.counts.total},
        {label: t.blast.countPending, value: campaign.counts.pending},
        {label: t.blast.countSent, value: campaign.counts.sent},
        {label: t.blast.countFailed, value: campaign.counts.failed},
        {label: t.blast.countSkipped, value: campaign.counts.skipped},
      ].map((count) => (
        <span key={count.label}>
          {count.label}:{' '}
          <bdi dir="ltr" className="font-semibold tabular-nums text-foreground">
            {count.value}
          </bdi>
        </span>
      ))}
    </span>
  );

  if (campaignsQuery.isLoading) return <Skeleton className="h-32 w-full" />;
  if (campaignsQuery.error) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <span>{t.blast.campaignsLoadError}</span>
        <Button variant="outline" size="sm" onClick={() => void campaignsQuery.refetch()}>
          {t.retry}
        </Button>
      </div>
    );
  }
  if (campaignsTotal === 0) {
    return (
      <p className="rounded-xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
        {t.blast.campaignsEmpty}
      </p>
    );
  }

  const detail = detailQuery.data;
  const recipients = detail?.recipients ?? [];

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-2">
        {campaigns.map((campaign) => (
          <li
            key={campaign.id}
            className={cn(
              'flex flex-col gap-2 rounded-xl border bg-card px-4 py-3',
              campaign.id === selectedId ? 'border-primary/60' : 'border-border',
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onSelect(campaign.id === selectedId ? null : campaign.id);
                  setOffset(0);
                }}
                aria-expanded={campaign.id === selectedId}
                className="min-w-0 flex-1 cursor-pointer truncate text-start text-sm font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {campaign.name}
              </button>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                  statusBadgeClass(campaign.status),
                )}
              >
                {t.blast.campaignStatus[campaign.status] ?? campaign.status}
              </span>
            </div>
            {countsLine(campaign)}
            <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              <span>
                {t.blast.device}: <bdi dir="ltr">{campaign.device_id}</bdi>
                {campaign.connection_id
                  ? ` · ${t.blast.deviceConnection(campaign.connection_id)}`
                  : ''}
              </span>
              <span>{t.blast.intervalEvery(campaign.interval_seconds)}</span>
              <span>
                {t.blast.createdAt}: {formatDate(campaign.created_at, lang)}
              </span>
              {campaign.scheduled_at && (
                <span>
                  {t.blast.scheduledFor}: {formatDate(campaign.scheduled_at, lang)}
                </span>
              )}
            </p>
            {campaignActions(campaign.status).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {campaignActions(campaign.status).map((action) => actionButton(campaign, action))}
              </div>
            )}
          </li>
        ))}
      </ul>

      {(listPage.hasPrev || listPage.hasNext) && (
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!listPage.hasPrev || campaignsQuery.isFetching}
            onClick={() => setListOffset((value) => Math.max(0, value - PAGE_SIZE))}
          >
            {lang === 'ar' ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
            <span>{t.blast.prevPage}</span>
          </Button>
          <span dir="ltr" className="text-xs tabular-nums text-muted-foreground">
            {t.blast.pageRangeOf(listPage.from, listPage.to, listPage.total)}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!listPage.hasNext || campaignsQuery.isFetching}
            onClick={() => setListOffset((value) => value + PAGE_SIZE)}
          >
            <span>{t.blast.nextPage}</span>
            {lang === 'ar' ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
          </Button>
        </div>
      )}

      {selectedId && (
        <section
          aria-label={`${t.blast.recipientsTitle} — ${detail?.name ?? selected?.name ?? ''}`}
          className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
        >
          <h3 className="truncate text-sm font-bold text-foreground">
            {t.blast.recipientsTitle} — {detail?.name ?? selected?.name ?? ''}
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">{t.blast.sentMeaning}</p>
          {detailQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : detailQuery.error ? (
            <div className="flex flex-wrap items-center gap-3 text-sm text-destructive">
              <span>{t.blast.detailLoadError}</span>
              <Button variant="outline" size="sm" onClick={() => void detailQuery.refetch()}>
                {t.retry}
              </Button>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[28rem] text-start text-xs">
                  <thead className="bg-secondary text-secondary-foreground">
                    <tr>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.colPhone}</th>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.colStatus}</th>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.colSentAt}</th>
                      <th className="px-3 py-2 text-start font-semibold">{t.blast.colError}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {recipients.map((recipient, index) => (
                      <tr key={`${recipient.phone}-${index}`}>
                        <td dir="ltr" className="px-3 py-1.5 text-start tabular-nums">
                          {recipient.phone}
                        </td>
                        <td className="px-3 py-1.5">
                          {t.blast.recipientStatus[recipient.status] ?? recipient.status}
                        </td>
                        <td className="px-3 py-1.5">
                          {recipient.sent_at ? formatDate(recipient.sent_at, lang) : '—'}
                        </td>
                        <td className="max-w-56 truncate px-3 py-1.5" title={recipient.error ?? undefined}>
                          {recipient.error ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0 || detailQuery.isFetching}
                  onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
                >
                  {lang === 'ar' ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
                  <span>{t.blast.prevPage}</span>
                </Button>
                <span dir="ltr" className="text-xs tabular-nums text-muted-foreground">
                  {recipients.length > 0
                    ? t.blast.pageRange(offset + 1, offset + recipients.length)
                    : t.blast.pageRange(0, 0)}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={recipients.length < PAGE_SIZE || detailQuery.isFetching}
                  onClick={() => setOffset((value) => value + PAGE_SIZE)}
                >
                  <span>{t.blast.nextPage}</span>
                  {lang === 'ar' ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
