import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Lock, Megaphone} from 'lucide-react';
import {getBlastStatus} from '@/api/client';
import {useDevicesQuery} from '@/components/device-selector-bar';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {BlastCampaignsPanel} from '@/features/blast/blast-campaigns-panel';
import {BlastCreateForm} from '@/features/blast/blast-create-form';
import {BlastOptOutsPanel} from '@/features/blast/blast-opt-outs-panel';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

type BlastTab = 'campaigns' | 'new' | 'opt-outs';

/**
 * Restricted Blast page (blast:read gate in App.tsx). When the plan
 * has Blast disabled this is an honest locked state — no create
 * buttons that would only fail server-side.
 */
export default function BlastPage() {
  const {t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const canWrite = hasUserPermission(user, 'blast:write');
  const canManage = hasUserPermission(user, 'blast:manage');
  const [tab, setTab] = useState<BlastTab>('campaigns');
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ['blast-status'],
    queryFn: getBlastStatus,
  });
  const devicesQuery = useDevicesQuery();
  const deviceTitle = (deviceId: string) => {
    const device = (devicesQuery.data ?? []).find((d) => d.id === deviceId);
    return device
      ? device.resolved_name || device.alias || device.display_name || device.id
      : deviceId;
  };

  const status = statusQuery.data;
  const tabs: Array<{id: BlastTab; label: string}> = [
    {id: 'campaigns', label: t.blast.tabCampaigns},
    ...(canWrite ? [{id: 'new' as const, label: t.blast.tabNew}] : []),
    {id: 'opt-outs', label: t.blast.tabOptOuts},
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Megaphone className="size-5" />
        </div>
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-foreground">{t.blast.title}</h1>
          <p className="text-xs text-muted-foreground">{t.blast.subtitle}</p>
        </div>
      </div>

      {statusQuery.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : statusQuery.error || !status ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{t.blast.loadError}</span>
          <Button variant="outline" size="sm" onClick={() => void statusQuery.refetch()}>
            {t.retry}
          </Button>
        </div>
      ) : status.gate_locked === true ? (
        <section
          aria-label={t.blast.gateLockedTitle}
          className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card px-5 py-6"
        >
          <span className="flex size-11 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
            <Lock className="size-5" />
          </span>
          <h2 className="text-base font-bold text-foreground">{t.blast.gateLockedTitle}</h2>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {t.blast.gateLockedBody}
          </p>
        </section>
      ) : !status.enabled ? (
        <section
          aria-label={t.blast.disabledTitle}
          className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card px-5 py-6"
        >
          <span className="flex size-11 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
            <Lock className="size-5" />
          </span>
          <h2 className="text-base font-bold text-foreground">{t.blast.disabledTitle}</h2>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {t.blast.disabledBody}
          </p>
        </section>
      ) : (
        <>
          <section
            aria-label={t.blast.capsTitle}
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
          >
            <h2 className="text-sm font-bold text-foreground">{t.blast.capsTitle}</h2>
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="rounded-lg bg-secondary/60 px-3 py-3">
                <p className="text-lg font-bold tabular-nums text-foreground">
                  {t.blast.usageOf(status.usage_today.tenant, status.caps.daily_tenant)}
                </p>
                <p className="text-xs text-muted-foreground">{t.blast.capDailyTenant}</p>
              </div>
              <div className="rounded-lg bg-secondary/60 px-3 py-3">
                <p className="text-lg font-bold tabular-nums text-foreground">
                  {status.caps.daily_per_device}
                </p>
                <p className="text-xs text-muted-foreground">{t.blast.capDailyPerDevice}</p>
              </div>
              <div className="rounded-lg bg-secondary/60 px-3 py-3">
                <p className="text-lg font-bold tabular-nums text-foreground">
                  {status.caps.max_recipients_per_campaign}
                </p>
                <p className="text-xs text-muted-foreground">{t.blast.capMaxRecipients}</p>
              </div>
            </div>
            {status.usage_today.per_device.length > 0 && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="font-semibold">{t.blast.usagePerDevice}:</span>
                {status.usage_today.per_device.map((usage) => (
                  <span key={usage.device_id}>
                    {deviceTitle(usage.device_id)}:{' '}
                    <span className="font-semibold tabular-nums text-foreground">
                      {t.blast.usageOf(usage.used, status.caps.daily_per_device)}
                    </span>
                  </span>
                ))}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {t.blast.intervalBounds(status.min_interval_seconds, status.max_interval_seconds)}
            </p>
          </section>

          {!canWrite && !canManage && (
            <p className="rounded-xl border border-border bg-card px-4 py-3 text-xs leading-relaxed text-muted-foreground">
              {t.blast.readOnlyNote}
            </p>
          )}

          <div role="tablist" aria-label={t.blast.title} className="flex flex-wrap gap-1">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={cn(
                  'min-h-10 cursor-pointer rounded-lg px-4 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  tab === item.id
                    ? 'bg-primary font-semibold text-primary-foreground'
                    : 'bg-secondary font-medium text-secondary-foreground hover:bg-secondary/70',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {tab === 'campaigns' && (
            <BlastCampaignsPanel
              canManage={canManage}
              selectedId={selectedCampaignId}
              onSelect={setSelectedCampaignId}
            />
          )}
          {tab === 'new' && canWrite && (
            <BlastCreateForm
              status={status}
              onCreated={(campaign) => {
                setSelectedCampaignId(campaign.id);
                setTab('campaigns');
              }}
            />
          )}
          {tab === 'opt-outs' && <BlastOptOutsPanel canManage={canManage} />}
        </>
      )}
    </div>
  );
}
