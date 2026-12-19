import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Lock, Megaphone} from 'lucide-react';
import {getBlastStatus, listBlastDevices} from '@/api/client';
import type {PlatformTenant} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {BlastCampaignsPanel} from '@/features/blast/blast-campaigns-panel';
import {BlastCreateForm} from '@/features/blast/blast-create-form';
import {BlastOptOutsPanel} from '@/features/blast/blast-opt-outs-panel';
import {
  blastDeviceConnectionLabel,
  blastDeviceKey,
  isBlastGateLocked,
} from '@/features/blast/blast-utils';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

type BlastTab = 'campaigns' | 'new' | 'opt-outs';

const selectClass =
  'h-10 w-full max-w-md rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';

/**
 * Restricted Blast management — SYSTEM-ADMIN ONLY (Instinct round
 * 2). There is no tenant Blast page: the super-admin picks one
 * tenant explicitly here (no default, no implicit tenant) and
 * every call goes to /api/admin/blast/* with that tenant_id. The
 * review gate is fail-closed: only status.gate_locked === false
 * unlocks; absent/true keeps the whole section locked and nothing
 * here can enable Blast (the plan switch stays disabled too).
 */
export function PlatformBlastSection({tenants}: {tenants: PlatformTenant[]}) {
  const {t} = useI18n();
  const [tenantId, setTenantId] = useState('');

  return (
    <section aria-label={t.blast.title} className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Megaphone className="size-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-base font-bold text-foreground">{t.blast.title}</h2>
          <p className="text-xs text-muted-foreground">{t.blast.subtitle}</p>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="blast-tenant">{t.blast.selectTenant}</Label>
        <select
          id="blast-tenant"
          className={selectClass}
          value={tenantId}
          onChange={(e) => setTenantId(e.target.value)}
        >
          <option value="">{t.blast.selectTenantPlaceholder}</option>
          {tenants.map((tenant) => (
            <option key={tenant.id} value={tenant.id}>
              {tenant.name}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {tenants.length === 0 ? t.blast.noTenants : t.blast.selectTenantHint}
        </span>
      </div>

      {tenantId === '' ? (
        <p className="rounded-xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
          {t.blast.selectTenantFirst}
        </p>
      ) : (
        // Remount per tenant: tab, draft, preview hash and the risk
        // acknowledgement never carry across tenants.
        <TenantBlastPanel key={tenantId} tenantId={tenantId} />
      )}
    </section>
  );
}

function TenantBlastPanel({tenantId}: {tenantId: string}) {
  const {t} = useI18n();
  const [tab, setTab] = useState<BlastTab>('campaigns');
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ['blast-status', tenantId],
    queryFn: () => getBlastStatus(tenantId),
  });
  const devicesQuery = useQuery({
    queryKey: ['blast-devices', tenantId],
    queryFn: () => listBlastDevices(tenantId),
  });
  // Usage is per (connection_id, device_id) pair: match both, and
  // name the connection so the same device on two gateways reads
  // as two senders.
  const deviceTitle = (connectionId: string | undefined, deviceId: string) => {
    const device = (devicesQuery.data ?? []).find(
      (d) => d.id === deviceId && (d.connection_id ?? '') === (connectionId ?? ''),
    );
    const title = device ? device.display_name || device.id : deviceId;
    const connection = device
      ? blastDeviceConnectionLabel(device)
      : (connectionId ?? '');
    return connection ? `${title} · ${t.blast.deviceConnection(connection)}` : title;
  };

  if (statusQuery.isLoading) return <Skeleton className="h-40 w-full" />;
  const status = statusQuery.data;
  if (statusQuery.error || !status) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <span>{t.blast.loadError}</span>
        <Button variant="outline" size="sm" onClick={() => void statusQuery.refetch()}>
          {t.retry}
        </Button>
      </div>
    );
  }

  const gateLocked = isBlastGateLocked(status.gate_locked);
  const tabs: Array<{id: BlastTab; label: string}> = [
    {id: 'campaigns', label: t.blast.tabCampaigns},
    {id: 'new', label: t.blast.tabNew},
    {id: 'opt-outs', label: t.blast.tabOptOuts},
  ];

  return (
    <div className="flex flex-col gap-4">
      <section
        aria-label={t.blast.capsTitle}
        className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      >
        <h3 className="text-sm font-bold text-foreground">{t.blast.capsTitle}</h3>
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
              <span
                key={blastDeviceKey({
                  connectionId: usage.connection_id ?? '',
                  deviceId: usage.device_id,
                })}
              >
                {deviceTitle(usage.connection_id, usage.device_id)}:{' '}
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

      {gateLocked ? (
        <section
          aria-label={t.blast.gateLockedTitle}
          className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card px-5 py-6"
        >
          <span className="flex size-11 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
            <Lock className="size-5" />
          </span>
          <h3 className="text-base font-bold text-foreground">{t.blast.gateLockedTitle}</h3>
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
          <h3 className="text-base font-bold text-foreground">{t.blast.disabledTitle}</h3>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {t.blast.disabledBody}
          </p>
        </section>
      ) : (
        <>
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
              tenantId={tenantId}
              selectedId={selectedCampaignId}
              onSelect={setSelectedCampaignId}
            />
          )}
          {tab === 'new' && (
            <BlastCreateForm
              tenantId={tenantId}
              status={status}
              onCreated={(campaign) => {
                setSelectedCampaignId(campaign.id);
                setTab('campaigns');
              }}
            />
          )}
          {tab === 'opt-outs' && <BlastOptOutsPanel tenantId={tenantId} />}
        </>
      )}
    </div>
  );
}
