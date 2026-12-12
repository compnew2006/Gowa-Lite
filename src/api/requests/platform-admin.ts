import {http} from '@/lib/http';
import type {
  PlatformPlan,
  PlatformPlanPayload,
  PlatformTenant,
  PlatformTenantPayload,
} from '@/api/contracts/platform-admin';

// /api/admin/* answers raw JSON (no {code, results} envelope), so
// these read response.data directly instead of results(). Errors
// still arrive as {code, message} and surface through toApiError.

export async function listPlatformPlans(): Promise<PlatformPlan[]> {
  const res = await http.get<{plans: PlatformPlan[]}>('/admin/plans');
  return res.data.plans ?? [];
}

export async function createPlatformPlan(payload: PlatformPlanPayload): Promise<PlatformPlan> {
  const res = await http.post<PlatformPlan>('/admin/plans', payload);
  return res.data;
}

// Plan update is FULL-REPLACE server-side: every field in the
// payload overwrites the stored one, so omitting disk_quota_bytes
// would reset it to 0 (unlimited). Callers must send the plan's
// current values for fields they are not changing — the payload
// type makes all fields required so this cannot be forgotten.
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
