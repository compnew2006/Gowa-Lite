import {http, results} from '@/lib/http';
import type {
  PlatformPlan,
  PlatformPlanPayload,
  PlatformTenant,
  PlatformTenantPayload,
  PlatformTenantUser,
  PlatformTrialSettings,
  PlatformTrialSettingsPayload,
} from '@/api/contracts/platform-admin';

// /api/admin/* answers raw JSON (no {code, results} envelope), so
// these read response.data directly instead of results(). Errors
// still arrive as {code, message} and surface through toApiError.

export interface PlatformPlansPage {
  plans: PlatformPlan[];
  // Blast review gate for the whole platform. May also ride on
  // each plan; absent everywhere stays absent — the UI treats
  // that as locked (fail-closed).
  gate_locked?: boolean;
}

export async function listPlatformPlans(): Promise<PlatformPlansPage> {
  const res = await http.get<{plans: PlatformPlan[]; gate_locked?: boolean}>('/admin/plans');
  return {plans: res.data.plans ?? [], gate_locked: res.data.gate_locked};
}

export async function createPlatformPlan(payload: PlatformPlanPayload): Promise<PlatformPlan> {
  const res = await http.post<PlatformPlan>('/admin/plans', payload);
  return res.data;
}

// Plan update: name + limits are FULL-REPLACE server-side, so
// omitting disk_quota_bytes would reset it to 0 (unlimited) —
// callers must send current values for fields they are not
// changing. The landing display fields are pointer-merge (omitted
// = preserved), but the payload type still makes every field
// required so a clear/set is always explicit, never accidental.
export async function updatePlatformPlan(
  id: string,
  payload: PlatformPlanPayload,
): Promise<PlatformPlan> {
  const res = await http.put<PlatformPlan>(`/admin/plans/${id}`, payload);
  return res.data;
}

export async function deletePlatformPlan(id: string): Promise<void> {
  await http.delete(`/admin/plans/${id}`);
}

export async function listPlatformTenants(): Promise<PlatformTenant[]> {
  const res = await http.get<{tenants: PlatformTenant[]}>('/admin/tenants');
  return res.data.tenants ?? [];
}

export async function createPlatformTenant(
  payload: PlatformTenantPayload,
): Promise<PlatformTenant> {
  // With admin credentials the server answers {tenant, admin};
  // without them, the bare tenant.
  const res = await http.post<PlatformTenant | {tenant: PlatformTenant}>(
    '/admin/tenants',
    payload,
  );
  return 'tenant' in res.data ? res.data.tenant : res.data;
}

export async function assignPlatformTenantPlan(
  id: string,
  planId: string,
): Promise<PlatformTenant> {
  const res = await http.put<PlatformTenant>(`/admin/tenants/${id}/plan`, {plan_id: planId});
  return res.data;
}

export async function setPlatformTenantExpiry(
  id: string,
  expiresAt: string | null,
): Promise<PlatformTenant> {
  const res = await http.put<PlatformTenant>(`/admin/tenants/${id}/expiry`, {
    expires_at: expiresAt,
  });
  return res.data;
}

export async function deletePlatformTenant(id: string): Promise<void> {
  await http.delete(`/admin/tenants/${id}`);
}

export async function getPlatformTrialSettings(): Promise<PlatformTrialSettings> {
  const res = await http.get<PlatformTrialSettings>('/admin/trial-settings');
  return res.data;
}

export async function updatePlatformTrialSettings(
  payload: PlatformTrialSettingsPayload,
): Promise<PlatformTrialSettings> {
  const res = await http.put<PlatformTrialSettings>('/admin/trial-settings', payload);
  return res.data;
}

export async function listPlatformTenantUsers(
  tenantId: string,
): Promise<PlatformTenantUser[]> {
  const res = await http.get<{users: PlatformTenantUser[]}>(
    `/admin/tenants/${tenantId}/users`,
  );
  return res.data.users ?? [];
}

// F-12 recovery: reset a tenant ADMIN's password. The server
// revokes all of that admin's sessions; a non-admin target is a 404.
export function resetPlatformTenantAdminPassword(
  tenantId: string,
  userId: number,
  newPassword: string,
): Promise<{revokedCount: number}> {
  return results(
    http.post(`/admin/tenants/${tenantId}/users/${userId}/reset-password`, {
      new_password: newPassword,
    }),
  );
}
