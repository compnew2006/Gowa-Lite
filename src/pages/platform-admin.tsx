import {useEffect, useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Building2, Loader2, Pencil, Plus, ShieldCheck, Sparkles, Trash2} from 'lucide-react';
import {toast} from 'sonner';
import {
  assignPlatformTenantPlan,
  createPlatformPlan,
  createPlatformTenant,
  deletePlatformPlan,
  deletePlatformTenant,
  getPlatformTrialSettings,
  listPlatformPlans,
  listPlatformTenants,
  setPlatformTenantExpiry,
  updatePlatformPlan,
  updatePlatformTrialSettings,
} from '@/api/client';
import type {PlatformPlan, PlatformTenant} from '@/api/types';
import {Button} from '@/components/ui/button';
import {DatePicker} from '@/components/ui/date-picker';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {Switch} from '@/components/ui/switch';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {
  bytesToGbInput,
  expiryEndOfDayIso,
  gbInputToBytes,
  loweredLimitLabels,
  planLimitsValid,
} from '@/lib/plan-limits';
import {ResetTenantAdminPassword} from '@/features/platform-admin/reset-tenant-admin-password';
import {
  blastEnabledForSave,
  blastPlanCapsValid,
  isBlastGateLocked,
} from '@/features/blast/blast-utils';
import {PlatformBlastSection} from '@/features/blast/platform-blast-section';

/**
 * Platform admin area (gowa-unified D23 R-L1): tenants + plans for
 * the platform super-admin (مسؤول المنصة), consuming /api/admin.
 * Deliberately NOT a cross-tenant dashboard — no tenant numbers
 * here; each tenant's data stays behind its own gates (R20). The
 * one exception is restricted Blast (system-admin only): it is
 * managed here for one explicitly selected tenant at a time via
 * /api/admin/blast/*?tenant_id=…, behind the fail-closed review
 * gate. There is no tenant Blast surface.
 */

const selectClass =
  'h-9 rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';

const textareaClass =
  'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring';

function formatBytes(bytes: number, unlimited: string): string {
  if (bytes === 0) return unlimited;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[unit]}`;
}

// price_amount is integer minor units (14900 = 149.00); 0 = no
// price shown on the landing page.
function formatPriceAmount(minor: number): string {
  const major = minor / 100;
  return Number.isInteger(major) ? String(major) : major.toFixed(2);
}

interface PlanFormState {
  id: string | null;
  name: string;
  maxDevices: string;
  maxUsers: string;
  storageQuotaGb: string;
  diskQuotaGb: string;
  durationDays: string;
  // Landing display fields (spec D-L3). price is edited in major
  // units (149.50) and converted to minor units on save.
  nameAr: string;
  nameEn: string;
  featuresAr: string;
  featuresEn: string;
  price: string;
  priceCurrency: string;
  pricePeriod: string;
  visibleOnLanding: boolean;
  sortOrder: string;
  // Restricted Blast: zero cap = blocked (not unlimited); enabling
  // requires positive caps — enforced in handlePlanSubmit.
  blastEnabled: boolean;
  // Review gate (fail-closed): locked unless the plan API said
  // gate_locked === false. While locked the switch is disabled
  // and no enable is ever saved.
  blastGateLocked: boolean;
  blastDailyCapPerDevice: string;
  blastDailyCapTenant: string;
  blastMaxRecipientsPerCampaign: string;
}

const emptyPlanForm: PlanFormState = {
  id: null,
  name: '',
  maxDevices: '0',
  maxUsers: '0',
  storageQuotaGb: '0',
  diskQuotaGb: '0',
  durationDays: '0',
  nameAr: '',
  nameEn: '',
  featuresAr: '',
  featuresEn: '',
  price: '0',
  priceCurrency: '',
  pricePeriod: '',
  visibleOnLanding: false,
  sortOrder: '0',
  blastEnabled: false,
  blastGateLocked: true,
  blastDailyCapPerDevice: '0',
  blastDailyCapTenant: '0',
  blastMaxRecipientsPerCampaign: '0',
};

interface TrialFormState {
  enabled: boolean;
  durationDays: string;
  maxDevices: string;
  maxUsers: string;
  storageQuotaGb: string;
  diskQuotaGb: string;
}

export default function PlatformAdminPage() {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  // Account actions (theme, change password, logout) live only in the
  // shell account menu — no duplicate buttons on this page (owner 2026-12-15).
  const [planForm, setPlanForm] = useState<PlanFormState | null>(null);
  const [tenantFormOpen, setTenantFormOpen] = useState(false);
  const [tenantName, setTenantName] = useState('');
  const [tenantPlanId, setTenantPlanId] = useState('');
  const [tenantExpiry, setTenantExpiry] = useState('');
  const [adminDisplayName, setAdminDisplayName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [expiryDrafts, setExpiryDrafts] = useState<Record<string, string>>({});
  const [showTrialSnapshots, setShowTrialSnapshots] = useState(false);
  const [trialForm, setTrialForm] = useState<TrialFormState | null>(null);

  const plansQuery = useQuery({queryKey: ['platform-plans'], queryFn: listPlatformPlans});
  const trialQuery = useQuery({
    queryKey: ['platform-trial-settings'],
    queryFn: getPlatformTrialSettings,
  });
  const tenantsQuery = useQuery({
    queryKey: ['platform-tenants'],
    queryFn: listPlatformTenants,
  });
  const plans = plansQuery.data?.plans ?? [];
  const blastGateLocked = isBlastGateLocked(plansQuery.data?.gate_locked);
  const tenants = tenantsQuery.data ?? [];
  // Trial snapshot rows (one per signup, spec D-L8) are not sellable
  // plans: hidden from the plan list and the tenant plan pickers
  // unless the admin explicitly shows them to inspect/edit one.
  const sellablePlans = plans.filter((plan) => !plan.is_trial);
  const trialSnapshotCount = plans.length - sellablePlans.length;
  const visiblePlans = (showTrialSnapshots ? plans : sellablePlans)
    .slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name));
  const isLoading = plansQuery.isPending || tenantsQuery.isPending;
  const loadError = plansQuery.error ?? tenantsQuery.error;
  // F-10 first-run order: tenant creation requires a plan
  // (plan_id is required server-side), so with no sellable plan the
  // tenant form is a dead end. Show the steps and gate Add Tenant
  // until a plan exists instead of letting the admin fill a form
  // whose plan picker is empty.
  const needPlanFirst = !isLoading && sellablePlans.length === 0;
  const showFirstRun = !isLoading && (sellablePlans.length === 0 || tenants.length === 0);
  const openPlanForm = () => {
    setPlanForm({...emptyPlanForm, blastGateLocked});
    requestAnimationFrame(() => {
      document
        .getElementById('platform-plans')
        ?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
  };

  // Seed the trial form once from the server; after that the draft
  // is the admin's until saved (a background refetch must not
  // clobber typing).
  useEffect(() => {
    if (trialQuery.data && trialForm === null) {
      const ts = trialQuery.data;
      setTrialForm({
        enabled: ts.enabled,
        durationDays: String(ts.duration_days),
        maxDevices: String(ts.max_devices),
        maxUsers: String(ts.max_users),
        storageQuotaGb: bytesToGbInput(ts.storage_quota_bytes),
        diskQuotaGb: bytesToGbInput(ts.disk_quota_bytes),
      });
    }
  }, [trialQuery.data, trialForm]);

  const invalidate = () => {
    void queryClient.invalidateQueries({queryKey: ['platform-plans']});
    void queryClient.invalidateQueries({queryKey: ['platform-tenants']});
  };
  const onError = (err: unknown) => toast.error(toApiError(err).message);
  const onSaved = () => {
    invalidate();
    toast.success(t.platformAdmin.savedToast);
  };

  const savePlan = useMutation({
    mutationFn: (form: PlanFormState) => {
      // Name + limits are full-replace server-side: send every one,
      // including the current disk_quota_bytes, or omitted limits
      // reset to 0 (unlimited). Display fields are pointer-merge,
      // but the form sends them all explicitly so clearing a field
      // really clears it. is_trial is never sent — editing a trial
      // snapshot must not flip it into a sellable plan.
      const payload = {
        name: form.name.trim(),
        max_devices: Number(form.maxDevices) || 0,
        max_users: Number(form.maxUsers) || 0,
        storage_quota_bytes: gbInputToBytes(form.storageQuotaGb) ?? 0,
        disk_quota_bytes: gbInputToBytes(form.diskQuotaGb) ?? 0,
        duration_days: Number(form.durationDays) || 0,
        name_ar: form.nameAr.trim(),
        name_en: form.nameEn.trim(),
        features_ar: form.featuresAr.trim(),
        features_en: form.featuresEn.trim(),
        price_amount: Math.round((Number(form.price) || 0) * 100),
        price_currency: form.priceCurrency.trim().toUpperCase(),
        price_period: form.pricePeriod,
        visible_on_landing: form.visibleOnLanding,
        sort_order: Number(form.sortOrder) || 0,
        blast_enabled: blastEnabledForSave(form.blastGateLocked, form.blastEnabled),
        blast_daily_cap_per_device: Number(form.blastDailyCapPerDevice) || 0,
        blast_daily_cap_tenant: Number(form.blastDailyCapTenant) || 0,
        blast_max_recipients_per_campaign: Number(form.blastMaxRecipientsPerCampaign) || 0,
      };
      return form.id ? updatePlatformPlan(form.id, payload) : createPlatformPlan(payload);
    },
    onSuccess: () => {
      setPlanForm(null);
      onSaved();
    },
    onError,
  });

  const removePlan = useMutation({
    mutationFn: deletePlatformPlan,
    onSuccess: () => {
      invalidate();
      toast.success(t.platformAdmin.deletedToast);
    },
    onError,
  });

  const saveTrial = useMutation({
    mutationFn: (form: TrialFormState) =>
      // Pointer-merge PUT: send every field explicitly.
      updatePlatformTrialSettings({
        enabled: form.enabled,
        duration_days: Number(form.durationDays) || 0,
        max_devices: Number(form.maxDevices) || 0,
        max_users: Number(form.maxUsers) || 0,
        storage_quota_bytes: gbInputToBytes(form.storageQuotaGb) ?? 0,
        disk_quota_bytes: gbInputToBytes(form.diskQuotaGb) ?? 0,
      }),
    onSuccess: (ts) => {
      setTrialForm({
        enabled: ts.enabled,
        durationDays: String(ts.duration_days),
        maxDevices: String(ts.max_devices),
        maxUsers: String(ts.max_users),
        storageQuotaGb: bytesToGbInput(ts.storage_quota_bytes),
        diskQuotaGb: bytesToGbInput(ts.disk_quota_bytes),
      });
      void queryClient.invalidateQueries({queryKey: ['platform-trial-settings']});
      toast.success(t.platformAdmin.savedToast);
    },
    onError,
  });

  const saveTenant = useMutation({
    mutationFn: () =>
      createPlatformTenant({
        name: tenantName.trim(),
        plan_id: tenantPlanId || sellablePlans[0]?.id || '',
        expires_at: tenantExpiry ? expiryEndOfDayIso(tenantExpiry) : null,
        ...(adminUsername.trim()
          ? {
              admin_username: adminUsername.trim(),
              admin_password: adminPassword,
              admin_display_name: adminDisplayName.trim(),
            }
          : {}),
      }),
    onSuccess: () => {
      setTenantFormOpen(false);
      setTenantName('');
      setTenantExpiry('');
      setAdminDisplayName('');
      setAdminUsername('');
      setAdminPassword('');
      onSaved();
    },
    onError,
  });

  const assignPlan = useMutation({
    mutationFn: ({tenant, planId}: {tenant: PlatformTenant; planId: string}) =>
      assignPlatformTenantPlan(tenant.id, planId),
    onSuccess: onSaved,
    onError,
  });

  const saveExpiry = useMutation({
    mutationFn: ({tenant, date}: {tenant: PlatformTenant; date: string}) =>
      setPlatformTenantExpiry(tenant.id, date ? expiryEndOfDayIso(date) : null),
    onSuccess: onSaved,
    onError,
  });

  const removeTenant = useMutation({
    mutationFn: deletePlatformTenant,
    onSuccess: () => {
      invalidate();
      toast.success(t.platformAdmin.deletedToast);
    },
    onError,
  });

  const openEditPlan = (plan: PlatformPlan) =>
    setPlanForm({
      id: plan.id,
      name: plan.name,
      maxDevices: String(plan.max_devices),
      maxUsers: String(plan.max_users),
      storageQuotaGb: bytesToGbInput(plan.storage_quota_bytes),
      diskQuotaGb: bytesToGbInput(plan.disk_quota_bytes),
      durationDays: String(plan.duration_days),
      nameAr: plan.name_ar ?? '',
      nameEn: plan.name_en ?? '',
      featuresAr: plan.features_ar ?? '',
      featuresEn: plan.features_en ?? '',
      price: formatPriceAmount(plan.price_amount ?? 0),
      priceCurrency: plan.price_currency ?? '',
      pricePeriod: plan.price_period ?? '',
      visibleOnLanding: plan.visible_on_landing ?? false,
      sortOrder: String(plan.sort_order ?? 0),
      blastEnabled: blastEnabledForSave(
        plan.gate_locked ?? plansQuery.data?.gate_locked,
        plan.blast_enabled ?? false,
      ),
      blastGateLocked: isBlastGateLocked(plan.gate_locked ?? plansQuery.data?.gate_locked),
      blastDailyCapPerDevice: String(plan.blast_daily_cap_per_device ?? 0),
      blastDailyCapTenant: String(plan.blast_daily_cap_tenant ?? 0),
      blastMaxRecipientsPerCampaign: String(plan.blast_max_recipients_per_campaign ?? 0),
    });

  // F-8: empty limit fields are rejected, never saved as 0/unlimited
  // (see planLimitsValid).
  const limitLabels = {
    maxDevices: t.platformAdmin.maxDevices,
    maxUsers: t.platformAdmin.maxUsers,
    storageQuotaBytes: t.platformAdmin.storageQuota,
    diskQuotaBytes: t.platformAdmin.diskQuota,
  };
  // F-20: confirm before lowering limits on a live plan/trial.
  const confirmLowering = (
    oldValues: {max_devices: number; max_users: number; storage_quota_bytes: number; disk_quota_bytes: number} | undefined,
    form: {maxDevices: string; maxUsers: string; storageQuotaGb: string; diskQuotaGb: string},
  ): boolean => {
    if (!oldValues) return true;
    const lowered = loweredLimitLabels(
      {
        maxDevices: oldValues.max_devices,
        maxUsers: oldValues.max_users,
        storageQuotaBytes: oldValues.storage_quota_bytes,
        diskQuotaBytes: oldValues.disk_quota_bytes,
      },
      {
        maxDevices: Number(form.maxDevices) || 0,
        maxUsers: Number(form.maxUsers) || 0,
        storageQuotaBytes: gbInputToBytes(form.storageQuotaGb) ?? 0,
        diskQuotaBytes: gbInputToBytes(form.diskQuotaGb) ?? 0,
      },
      limitLabels,
    );
    return lowered.length === 0 || window.confirm(t.platformAdmin.lowerLimitsConfirm(lowered.join('، ')));
  };

  const handlePlanSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!planForm) return;
    if (
      !planLimitsValid([planForm.maxDevices, planForm.maxUsers]) ||
      gbInputToBytes(planForm.storageQuotaGb) === null ||
      gbInputToBytes(planForm.diskQuotaGb) === null
    ) {
      toast.error(t.platformAdmin.limitRequired);
      return;
    }
    if (
      !blastPlanCapsValid(blastEnabledForSave(planForm.blastGateLocked, planForm.blastEnabled), {
        dailyPerDevice: planForm.blastDailyCapPerDevice,
        dailyTenant: planForm.blastDailyCapTenant,
        maxRecipientsPerCampaign: planForm.blastMaxRecipientsPerCampaign,
      })
    ) {
      toast.error(t.platformAdmin.blastCapsRequired);
      return;
    }
    if (!confirmLowering(plans.find((plan) => plan.id === planForm.id), planForm)) return;
    savePlan.mutate(planForm);
  };

  const handleTenantSubmit = (event: FormEvent) => {
    event.preventDefault();
    saveTenant.mutate();
  };

  const handleTrialSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!trialForm) return;
    if (
      !planLimitsValid([trialForm.maxDevices, trialForm.maxUsers]) ||
      gbInputToBytes(trialForm.storageQuotaGb) === null ||
      gbInputToBytes(trialForm.diskQuotaGb) === null
    ) {
      toast.error(t.platformAdmin.limitRequired);
      return;
    }
    if (!confirmLowering(trialQuery.data, trialForm)) return;
    saveTrial.mutate(trialForm);
  };

  const trialDurationInvalid =
    trialForm !== null && trialForm.enabled && (Number(trialForm.durationDays) || 0) < 1;

  const planNumberField = (
    id: string,
    label: string,
    value: string,
    update: (value: string) => void,
    hint?: string,
    step?: string,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        min={0}
        step={step}
        dir="ltr"
        value={value}
        onChange={(e) => update(e.target.value)}
      />
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <ShieldCheck className="size-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-foreground">{t.platformAdmin.title}</h1>
            <p className="text-xs text-muted-foreground">{t.platformAdmin.subtitle}</p>
          </div>
        </div>
      </div>

      {loadError && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{t.platformAdmin.loadError}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void plansQuery.refetch();
              void tenantsQuery.refetch();
            }}
          >
            {t.retry}
          </Button>
        </div>
      )}

      {showFirstRun && (
        <section
          aria-label={t.platformAdmin.firstRunTitle}
          className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-4"
        >
          <h2 className="text-base font-bold text-foreground">{t.platformAdmin.firstRunTitle}</h2>
          <ol className="list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
            <li className={sellablePlans.length > 0 ? 'line-through opacity-70' : undefined}>
              {t.platformAdmin.firstRunPlanFirst}
            </li>
            <li className={tenants.length > 0 ? 'line-through opacity-70' : undefined}>
              {t.platformAdmin.firstRunTenantNext}
            </li>
            <li>{t.platformAdmin.firstRunAccountLast}</li>
          </ol>
          {needPlanFirst && (
            <div>
              <Button size="sm" onClick={openPlanForm}>
                <Plus className="size-4" />
                <span>{t.platformAdmin.addPlan}</span>
              </Button>
            </div>
          )}
        </section>
      )}

      {/* Tenants */}
      <section aria-label={t.platformAdmin.tenants} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
            <Building2 className="size-4" />
            {t.platformAdmin.tenants}
          </h2>
          <span className="flex items-center gap-2">
            {needPlanFirst && (
              <span className="text-xs font-semibold text-destructive">
                {t.platformAdmin.needPlanFirst}
              </span>
            )}
            <Button
              size="sm"
              disabled={needPlanFirst}
              onClick={() => setTenantFormOpen((open) => !open)}
            >
              <Plus className="size-4" />
              <span>{t.platformAdmin.addTenant}</span>
            </Button>
          </span>
        </div>

        {tenantFormOpen && (
          <form
            onSubmit={handleTenantSubmit}
            className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tenant-name">{t.platformAdmin.tenantName}</Label>
                <Input
                  id="tenant-name"
                  value={tenantName}
                  onChange={(e) => setTenantName(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tenant-plan">{t.platformAdmin.plan}</Label>
                <select
                  id="tenant-plan"
                  className={selectClass}
                  value={tenantPlanId || sellablePlans[0]?.id || ''}
                  onChange={(e) => setTenantPlanId(e.target.value)}
                  required
                >
                  {sellablePlans.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tenant-expiry">{t.platformAdmin.expiresAt}</Label>
                <DatePicker
                  id="tenant-expiry"
                  value={tenantExpiry}
                  onChange={setTenantExpiry}
                />
              </div>
            </div>
            <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-3">
              <p className="text-sm font-semibold text-foreground sm:col-span-3">
                {t.platformAdmin.adminSection}
              </p>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tenant-admin-name">{t.platformAdmin.adminDisplayName}</Label>
                <Input
                  id="tenant-admin-name"
                  value={adminDisplayName}
                  onChange={(e) => setAdminDisplayName(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tenant-admin-username">{t.platformAdmin.adminUsername}</Label>
                <Input
                  id="tenant-admin-username"
                  dir="ltr"
                  value={adminUsername}
                  onChange={(e) => setAdminUsername(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tenant-admin-password">{t.platformAdmin.adminPassword}</Label>
                <Input
                  id="tenant-admin-password"
                  type="password"
                  dir="ltr"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  required={Boolean(adminUsername.trim())}
                  minLength={8}
                />
              </div>
            </div>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={saveTenant.isPending}>
                {saveTenant.isPending && <Loader2 className="size-4 animate-spin" />}
                <span>{t.save}</span>
              </Button>
              <Button variant="outline" size="sm" onClick={() => setTenantFormOpen(false)}>
                {t.cancel}
              </Button>
            </div>
          </form>
        )}

        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : tenants.length === 0 ? (
          <p className="rounded-xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
            {t.platformAdmin.emptyTenants}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {tenants.map((tenant) => (
              <li
                key={tenant.id}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
              >
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                  {tenant.name}
                </span>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  {t.platformAdmin.plan}
                  <select
                    aria-label={`${t.platformAdmin.plan} — ${tenant.name}`}
                    className={selectClass}
                    value={tenant.plan_id}
                    onChange={(e) => {
                      const next = plans.find((plan) => plan.id === e.target.value);
                      const current = plans.find((plan) => plan.id === tenant.plan_id);
                      if (
                        next &&
                        window.confirm(
                          t.platformAdmin.assignPlanConfirm(tenant.name, current?.name ?? '', next.name),
                        )
                      ) {
                        assignPlan.mutate({tenant, planId: next.id});
                      }
                    }}
                  >
                    {plans
                      .filter((plan) => !plan.is_trial || plan.id === tenant.plan_id)
                      .map((plan) => (
                        <option key={plan.id} value={plan.id}>
                          {plan.is_trial
                            ? `${plan.name} (${t.platformAdmin.trialSnapshotBadge})`
                            : plan.name}
                        </option>
                      ))}
                  </select>
                </label>
                {/* Not a <label>: the picker trigger is a button, and a
                    wrapping label would forward a second click to it and
                    toggle the calendar straight back off. */}
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {t.platformAdmin.expiresAt}
                  <DatePicker
                    className="h-9 w-auto"
                    ariaLabel={`${t.platformAdmin.expiresAt} — ${tenant.name}`}
                    value={expiryDrafts[tenant.id] ?? tenant.expires_at?.slice(0, 10) ?? ''}
                    onChange={(next) =>
                      setExpiryDrafts((drafts) => ({...drafts, [tenant.id]: next}))
                    }
                  />
                </span>
                {!tenant.expires_at && (
                  <span className="text-xs text-muted-foreground">
                    {t.platformAdmin.noExpiry}
                  </span>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={saveExpiry.isPending}
                  onClick={() =>
                    saveExpiry.mutate({
                      tenant,
                      date: expiryDrafts[tenant.id] ?? tenant.expires_at?.slice(0, 10) ?? '',
                    })
                  }
                >
                  {t.platformAdmin.saveExpiry}
                </Button>
                <ResetTenantAdminPassword tenant={tenant} />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${t.platformAdmin.deleteTenant} — ${tenant.name}`}
                  title={t.platformAdmin.deleteTenant}
                  onClick={() => {
                    if (window.confirm(t.platformAdmin.deleteTenantConfirm(tenant.name))) {
                      removeTenant.mutate(tenant.id);
                    }
                  }}
                >
                  <Trash2 className="size-4 text-destructive" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Plans */}
      <section id="platform-plans" aria-label={t.platformAdmin.plans} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-foreground">{t.platformAdmin.plans}</h2>
          {trialSnapshotCount > 0 && (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                id="show-trial-snapshots"
                checked={showTrialSnapshots}
                onCheckedChange={setShowTrialSnapshots}
                ariaLabel={t.platformAdmin.showTrialSnapshots(trialSnapshotCount)}
              />
              <Label htmlFor="show-trial-snapshots">
                {t.platformAdmin.showTrialSnapshots(trialSnapshotCount)}
              </Label>
            </span>
          )}
          <Button size="sm" onClick={openPlanForm}>
            <Plus className="size-4" />
            <span>{t.platformAdmin.addPlan}</span>
          </Button>
        </div>

        {planForm && (
          <form
            onSubmit={handlePlanSubmit}
            className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-name">{t.platformAdmin.planName}</Label>
                <Input
                  id="plan-name"
                  value={planForm.name}
                  onChange={(e) => setPlanForm({...planForm, name: e.target.value})}
                  required
                />
              </div>
              {planNumberField('plan-max-devices', t.platformAdmin.maxDevices, planForm.maxDevices, (v) =>
                setPlanForm({...planForm, maxDevices: v}),
              )}
              {planNumberField('plan-max-users', t.platformAdmin.maxUsers, planForm.maxUsers, (v) =>
                setPlanForm({...planForm, maxUsers: v}),
              )}
              {planNumberField(
                'plan-storage-quota',
                t.platformAdmin.storageQuota,
                planForm.storageQuotaGb,
                (v) => setPlanForm({...planForm, storageQuotaGb: v}),
                t.platformAdmin.zeroUnlimited,
                'any',
              )}
              {planNumberField(
                'plan-disk-quota',
                t.platformAdmin.diskQuota,
                planForm.diskQuotaGb,
                (v) => setPlanForm({...planForm, diskQuotaGb: v}),
                t.platformAdmin.zeroUnlimited,
                'any',
              )}
              {planNumberField('plan-duration', t.platformAdmin.durationDays, planForm.durationDays, (v) =>
                setPlanForm({...planForm, durationDays: v}),
              )}
            </div>
            <div className="flex flex-col gap-3 border-t border-border pt-3">
              <p className="text-sm font-semibold text-foreground">
                {t.platformAdmin.landingSection}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-name-ar">{t.platformAdmin.planNameAr}</Label>
                  <Input
                    id="plan-name-ar"
                    value={planForm.nameAr}
                    onChange={(e) => setPlanForm({...planForm, nameAr: e.target.value})}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-name-en">{t.platformAdmin.planNameEn}</Label>
                  <Input
                    id="plan-name-en"
                    dir="ltr"
                    value={planForm.nameEn}
                    onChange={(e) => setPlanForm({...planForm, nameEn: e.target.value})}
                  />
                </div>
              </div>
              <span className="text-xs text-muted-foreground">
                {t.platformAdmin.planNameInternalHint}
              </span>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-features-ar">{t.platformAdmin.featuresAr}</Label>
                  <textarea
                    id="plan-features-ar"
                    rows={3}
                    value={planForm.featuresAr}
                    onChange={(e) => setPlanForm({...planForm, featuresAr: e.target.value})}
                    className={textareaClass}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-features-en">{t.platformAdmin.featuresEn}</Label>
                  <textarea
                    id="plan-features-en"
                    rows={3}
                    dir="ltr"
                    value={planForm.featuresEn}
                    onChange={(e) => setPlanForm({...planForm, featuresEn: e.target.value})}
                    className={textareaClass}
                  />
                </div>
              </div>
              <span className="text-xs text-muted-foreground">{t.platformAdmin.featuresHint}</span>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-price">{t.platformAdmin.price}</Label>
                  <Input
                    id="plan-price"
                    type="number"
                    min={0}
                    step="0.01"
                    dir="ltr"
                    value={planForm.price}
                    onChange={(e) => setPlanForm({...planForm, price: e.target.value})}
                  />
                  <span className="text-xs text-muted-foreground">{t.platformAdmin.priceHint}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-price-currency">{t.platformAdmin.priceCurrency}</Label>
                  <Input
                    id="plan-price-currency"
                    dir="ltr"
                    maxLength={16}
                    placeholder="SAR"
                    value={planForm.priceCurrency}
                    onChange={(e) => setPlanForm({...planForm, priceCurrency: e.target.value})}
                  />
                  <span className="text-xs text-muted-foreground">
                    {t.platformAdmin.priceCurrencyHint}
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="plan-price-period">{t.platformAdmin.pricePeriod}</Label>
                  <select
                    id="plan-price-period"
                    className={selectClass}
                    value={planForm.pricePeriod}
                    onChange={(e) => setPlanForm({...planForm, pricePeriod: e.target.value})}
                  >
                    <option value="">{t.platformAdmin.pricePeriodNone}</option>
                    <option value="month">{t.platformAdmin.pricePeriodMonth}</option>
                    <option value="year">{t.platformAdmin.pricePeriodYear}</option>
                    <option value="once">{t.platformAdmin.pricePeriodOnce}</option>
                  </select>
                </div>
                {planNumberField(
                  'plan-sort-order',
                  t.platformAdmin.sortOrder,
                  planForm.sortOrder,
                  (v) => setPlanForm({...planForm, sortOrder: v}),
                  t.platformAdmin.sortOrderHint,
                )}
                <div className="flex items-center gap-3 sm:col-span-2">
                  <Switch
                    id="plan-visible-on-landing"
                    checked={planForm.visibleOnLanding}
                    onCheckedChange={(checked) =>
                      setPlanForm({...planForm, visibleOnLanding: checked})
                    }
                    ariaLabel={t.platformAdmin.visibleOnLanding}
                  />
                  <span className="flex flex-col">
                    <Label htmlFor="plan-visible-on-landing">
                      {t.platformAdmin.visibleOnLanding}
                    </Label>
                    <span className="text-xs text-muted-foreground">
                      {t.platformAdmin.visibleOnLandingHint}
                    </span>
                  </span>
                </div>
              </div>
            </div>
            <div className="flex flex-col gap-3 border-t border-border pt-3">
              <p className="text-sm font-semibold text-foreground">
                {t.platformAdmin.blastSection}
              </p>
              <div className="flex items-center gap-3">
                <Switch
                  id="plan-blast-enabled"
                  checked={planForm.blastEnabled && !planForm.blastGateLocked}
                  disabled={planForm.blastGateLocked}
                  onCheckedChange={(checked) =>
                    setPlanForm({...planForm, blastEnabled: checked})
                  }
                  ariaLabel={t.platformAdmin.blastEnabled}
                />
                <span className="flex flex-col">
                  <Label htmlFor="plan-blast-enabled">{t.platformAdmin.blastEnabled}</Label>
                  <span className="text-xs text-muted-foreground">
                    {t.platformAdmin.blastEnabledHint}
                  </span>
                  {planForm.blastGateLocked && (
                    <span role="note" className="text-xs font-medium text-destructive">
                      {t.platformAdmin.blastGateLocked}
                    </span>
                  )}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {planNumberField(
                  'plan-blast-daily-per-device',
                  t.platformAdmin.blastDailyCapPerDevice,
                  planForm.blastDailyCapPerDevice,
                  (v) => setPlanForm({...planForm, blastDailyCapPerDevice: v}),
                  t.platformAdmin.blastZeroBlocked,
                )}
                {planNumberField(
                  'plan-blast-daily-tenant',
                  t.platformAdmin.blastDailyCapTenant,
                  planForm.blastDailyCapTenant,
                  (v) => setPlanForm({...planForm, blastDailyCapTenant: v}),
                  t.platformAdmin.blastZeroBlocked,
                )}
                {planNumberField(
                  'plan-blast-max-recipients',
                  t.platformAdmin.blastMaxRecipients,
                  planForm.blastMaxRecipientsPerCampaign,
                  (v) => setPlanForm({...planForm, blastMaxRecipientsPerCampaign: v}),
                  t.platformAdmin.blastZeroBlocked,
                )}
              </div>
              {planForm.blastEnabled &&
                !planForm.blastGateLocked &&
                !blastPlanCapsValid(true, {
                  dailyPerDevice: planForm.blastDailyCapPerDevice,
                  dailyTenant: planForm.blastDailyCapTenant,
                  maxRecipientsPerCampaign: planForm.blastMaxRecipientsPerCampaign,
                }) && (
                  <p role="alert" className="text-sm text-destructive">
                    {t.platformAdmin.blastCapsRequired}
                  </p>
                )}
            </div>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={savePlan.isPending}>
                {savePlan.isPending && <Loader2 className="size-4 animate-spin" />}
                <span>{t.save}</span>
              </Button>
              <Button variant="outline" size="sm" onClick={() => setPlanForm(null)}>
                {t.cancel}
              </Button>
            </div>
          </form>
        )}

        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : visiblePlans.length === 0 ? (
          <p className="rounded-xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
            {t.platformAdmin.emptyPlans}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {visiblePlans.map((plan) => (
              <li
                key={plan.id}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {plan.name}
                    </span>
                    {plan.is_trial && (
                      <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                        {t.platformAdmin.trialSnapshotBadge}
                      </span>
                    )}
                    {plan.visible_on_landing && (
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                        {t.platformAdmin.onLandingBadge}
                      </span>
                    )}
                    {plan.blast_enabled && isBlastGateLocked(plan.gate_locked ?? plansQuery.data?.gate_locked) && (
                      <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive">
                        {t.platformAdmin.blastGateLockedBadge}
                      </span>
                    )}
                    {plan.blast_enabled && (
                      <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                        {t.platformAdmin.blastOnBadge(
                          plan.blast_daily_cap_per_device ?? 0,
                          plan.blast_daily_cap_tenant ?? 0,
                          plan.blast_max_recipients_per_campaign ?? 0,
                        )}
                      </span>
                    )}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t.platformAdmin.maxDevices}:{' '}
                    <bdi dir="ltr" className="tabular-nums">
                      {plan.max_devices || t.platformAdmin.unlimited}
                    </bdi>
                    {' · '}
                    {t.platformAdmin.maxUsers}:{' '}
                    <bdi dir="ltr" className="tabular-nums">
                      {plan.max_users || t.platformAdmin.unlimited}
                    </bdi>
                    {' · '}
                    {t.platformAdmin.diskQuota}:{' '}
                    <bdi dir="ltr" className="tabular-nums">
                      {formatBytes(plan.disk_quota_bytes, t.platformAdmin.unlimited)}
                    </bdi>
                    {(plan.price_amount ?? 0) > 0 && (
                      <>
                        {' · '}
                        {t.platformAdmin.price}:{' '}
                        <bdi dir="ltr" className="tabular-nums">
                          {formatPriceAmount(plan.price_amount)}
                          {plan.price_currency ? ` ${plan.price_currency}` : ''}
                        </bdi>
                        {plan.price_period === 'month' && ` ${t.platformAdmin.pricePeriodMonth}`}
                        {plan.price_period === 'year' && ` ${t.platformAdmin.pricePeriodYear}`}
                        {plan.price_period === 'once' && ` ${t.platformAdmin.pricePeriodOnce}`}
                      </>
                    )}
                  </span>
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`${t.platformAdmin.editPlan} — ${plan.name}`}
                  onClick={() => openEditPlan(plan)}
                >
                  <Pencil className="size-3.5" />
                  <span>{t.editAction}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${t.platformAdmin.deletePlan} — ${plan.name}`}
                  title={t.platformAdmin.deletePlan}
                  onClick={() => {
                    if (window.confirm(t.platformAdmin.deletePlanConfirm(plan.name))) {
                      removePlan.mutate(plan.id);
                    }
                  }}
                >
                  <Trash2 className="size-4 text-destructive" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Restricted Blast (system-admin only, fail-closed gate):
          explicit tenant selection, /api/admin/blast/* calls. */}
      <PlatformBlastSection tenants={tenants} />

      {/* Trial settings (spec D-L4): terms for NEW trial signups. */}
      <section aria-label={t.platformAdmin.trialSettings} className="flex flex-col gap-3">
        <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
          <Sparkles className="size-4" />
          {t.platformAdmin.trialSettings}
        </h2>
        <p className="text-xs text-muted-foreground">{t.platformAdmin.trialSettingsHint}</p>

        {trialQuery.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : trialQuery.error || !trialForm ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <span>{t.platformAdmin.trialLoadError}</span>
            <Button variant="outline" size="sm" onClick={() => void trialQuery.refetch()}>
              {t.retry}
            </Button>
          </div>
        ) : (
          <form
            onSubmit={handleTrialSubmit}
            className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex items-center gap-3">
              <Switch
                id="trial-enabled"
                checked={trialForm.enabled}
                onCheckedChange={(checked) => setTrialForm({...trialForm, enabled: checked})}
                ariaLabel={t.platformAdmin.trialEnabled}
              />
              <span className="flex flex-col">
                <Label htmlFor="trial-enabled">{t.platformAdmin.trialEnabled}</Label>
                <span className="text-xs text-muted-foreground">
                  {t.platformAdmin.trialEnabledHint}
                </span>
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {planNumberField(
                'trial-duration-days',
                t.platformAdmin.trialDurationDays,
                trialForm.durationDays,
                (v) => setTrialForm({...trialForm, durationDays: v}),
                t.platformAdmin.trialDurationHint,
              )}
              {planNumberField(
                'trial-max-devices',
                t.platformAdmin.trialMaxDevices,
                trialForm.maxDevices,
                (v) => setTrialForm({...trialForm, maxDevices: v}),
                t.platformAdmin.zeroUnlimited,
              )}
              {planNumberField(
                'trial-max-users',
                t.platformAdmin.trialMaxUsers,
                trialForm.maxUsers,
                (v) => setTrialForm({...trialForm, maxUsers: v}),
                t.platformAdmin.zeroUnlimited,
              )}
              {planNumberField(
                'trial-storage-quota',
                t.platformAdmin.trialStorageQuota,
                trialForm.storageQuotaGb,
                (v) => setTrialForm({...trialForm, storageQuotaGb: v}),
                t.platformAdmin.zeroUnlimited,
                'any',
              )}
              {planNumberField(
                'trial-disk-quota',
                t.platformAdmin.trialDiskQuota,
                trialForm.diskQuotaGb,
                (v) => setTrialForm({...trialForm, diskQuotaGb: v}),
                t.platformAdmin.zeroUnlimited,
                'any',
              )}
            </div>
            {trialDurationInvalid && (
              <p className="text-sm text-destructive">{t.platformAdmin.trialDurationInvalid}</p>
            )}
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={saveTrial.isPending || trialDurationInvalid}
              >
                {saveTrial.isPending && <Loader2 className="size-4 animate-spin" />}
                <span>{t.save}</span>
              </Button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
