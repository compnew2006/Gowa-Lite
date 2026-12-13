import {useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Building2, Loader2, LogOut, Pencil, Plus, ShieldCheck, Trash2} from 'lucide-react';
import {useNavigate} from 'react-router-dom';
import {toast} from 'sonner';
import {
  assignPlatformTenantPlan,
  createPlatformPlan,
  createPlatformTenant,
  deletePlatformPlan,
  deletePlatformTenant,
  listPlatformPlans,
  listPlatformTenants,
  logoutUser,
  setPlatformTenantExpiry,
  updatePlatformPlan,
} from '@/api/client';
import type {PlatformPlan, PlatformTenant} from '@/api/types';
import {Button} from '@/components/ui/button';
import {DatePicker} from '@/components/ui/date-picker';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {wsClient} from '@/lib/ws';
import {useAuthStore} from '@/stores/auth';

/**
 * Platform admin area (gowa-unified D23 R-L1): tenants + plans for
 * the platform super-admin (مسؤول المنصة), consuming /api/admin.
 * Deliberately NOT a cross-tenant dashboard — no tenant numbers
 * here; each tenant's data stays behind its own gates (R20).
 */

const selectClass =
  'h-9 rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';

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

interface PlanFormState {
  id: string | null;
  name: string;
  maxDevices: string;
  maxUsers: string;
  storageQuotaBytes: string;
  diskQuotaBytes: string;
  durationDays: string;
}

const emptyPlanForm: PlanFormState = {
  id: null,
  name: '',
  maxDevices: '0',
  maxUsers: '0',
  storageQuotaBytes: '0',
  diskQuotaBytes: '0',
  durationDays: '0',
};

export default function PlatformAdminPage() {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const clearSession = useAuthStore((state) => state.clearSession);
  const [loggingOut, setLoggingOut] = useState(false);

  // The platform admin area is the super-admin's only screen, so it gets
  // its own visible sign-out control (same sequence as the app shell):
  // the rail's avatar menu is easy to miss here.
  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logoutUser();
    } catch {
      // Ignore a failed logout call — the local session is cleared anyway.
    } finally {
      wsClient.stop();
      clearSession(false);
      navigate('/login', {replace: true});
    }
  };
  const [planForm, setPlanForm] = useState<PlanFormState | null>(null);
  const [tenantFormOpen, setTenantFormOpen] = useState(false);
  const [tenantName, setTenantName] = useState('');
  const [tenantPlanId, setTenantPlanId] = useState('');
  const [tenantExpiry, setTenantExpiry] = useState('');
  const [adminDisplayName, setAdminDisplayName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [expiryDrafts, setExpiryDrafts] = useState<Record<string, string>>({});

  const plansQuery = useQuery({queryKey: ['platform-plans'], queryFn: listPlatformPlans});
  const tenantsQuery = useQuery({
    queryKey: ['platform-tenants'],
    queryFn: listPlatformTenants,
  });
  const plans = plansQuery.data ?? [];
  const tenants = tenantsQuery.data ?? [];
  const isLoading = plansQuery.isPending || tenantsQuery.isPending;
  const loadError = plansQuery.error ?? tenantsQuery.error;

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
      // Full-replace update: send every field, including the current
      // disk_quota_bytes, or the server resets omitted fields to 0.
      const payload = {
        name: form.name.trim(),
        max_devices: Number(form.maxDevices) || 0,
        max_users: Number(form.maxUsers) || 0,
        storage_quota_bytes: Number(form.storageQuotaBytes) || 0,
        disk_quota_bytes: Number(form.diskQuotaBytes) || 0,
        duration_days: Number(form.durationDays) || 0,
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

  const saveTenant = useMutation({
    mutationFn: () =>
      createPlatformTenant({
        name: tenantName.trim(),
        plan_id: tenantPlanId || plans[0]?.id || '',
        expires_at: tenantExpiry ? `${tenantExpiry}T00:00:00Z` : null,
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
      setPlatformTenantExpiry(tenant.id, date ? `${date}T00:00:00Z` : null),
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
      storageQuotaBytes: String(plan.storage_quota_bytes),
      diskQuotaBytes: String(plan.disk_quota_bytes),
      durationDays: String(plan.duration_days),
    });

  const handlePlanSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (planForm) savePlan.mutate(planForm);
  };

  const handleTenantSubmit = (event: FormEvent) => {
    event.preventDefault();
    saveTenant.mutate();
  };

  const planNumberField = (
    id: string,
    label: string,
    value: string,
    update: (value: string) => void,
    hint?: string,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        min={0}
        dir="ltr"
        value={value}
        onChange={(e) => update(e.target.value)}
      />
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <ShieldCheck className="size-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-foreground">{t.platformAdmin.title}</h1>
            <p className="text-xs text-muted-foreground">{t.platformAdmin.subtitle}</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={handleLogout} disabled={loggingOut}>
          <LogOut className="size-4" />
          <span>{t.nav.logout}</span>
        </Button>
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

      {/* Tenants */}
      <section aria-label={t.platformAdmin.tenants} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
            <Building2 className="size-4" />
            {t.platformAdmin.tenants}
          </h2>
          <Button size="sm" onClick={() => setTenantFormOpen((open) => !open)}>
            <Plus className="size-4" />
            <span>{t.platformAdmin.addTenant}</span>
          </Button>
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
                  value={tenantPlanId || plans[0]?.id || ''}
                  onChange={(e) => setTenantPlanId(e.target.value)}
                  required
                >
                  {plans.map((plan) => (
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
                    onChange={(e) => assignPlan.mutate({tenant, planId: e.target.value})}
                  >
                    {plans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name}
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
      <section aria-label={t.platformAdmin.plans} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-foreground">{t.platformAdmin.plans}</h2>
          <Button size="sm" onClick={() => setPlanForm({...emptyPlanForm})}>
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
                planForm.storageQuotaBytes,
                (v) => setPlanForm({...planForm, storageQuotaBytes: v}),
                t.platformAdmin.zeroUnlimited,
              )}
              {planNumberField(
                'plan-disk-quota',
                t.platformAdmin.diskQuota,
                planForm.diskQuotaBytes,
                (v) => setPlanForm({...planForm, diskQuotaBytes: v}),
                t.platformAdmin.zeroUnlimited,
              )}
              {planNumberField('plan-duration', t.platformAdmin.durationDays, planForm.durationDays, (v) =>
                setPlanForm({...planForm, durationDays: v}),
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
        ) : plans.length === 0 ? (
          <p className="rounded-xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
            {t.platformAdmin.emptyPlans}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {plans.map((plan) => (
              <li
                key={plan.id}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-foreground">
                    {plan.name}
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
    </div>
  );
}
