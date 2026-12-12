// Platform admin area (gowa-unified spec D23): tenants + plans,
// served by /api/admin/* (super-admin only). Unlike the tenant API,
// these responses are raw JSON — no {code, results} envelope:
// GET lists wrap as {tenants: [...]} / {plans: [...]}, single
// objects come back bare. Verified against the Go handlers
// (handler/admin.go, handler/tenancy.go response shapes).

export interface PlatformPlan {
  id: string;
  name: string;
  max_devices: number;
  max_users: number;
  storage_quota_bytes: number;
  // Real per-tenant disk quota for inbound media (PR23/D22).
  // 0 = unlimited, same convention as the other limits.
  disk_quota_bytes: number;
  duration_days: number;
  created_at: string;
  updated_at: string;
}

export interface PlatformPlanPayload {
  name: string;
  max_devices: number;
  max_users: number;
  storage_quota_bytes: number;
  disk_quota_bytes: number;
  duration_days: number;
}

export interface PlatformTenant {
  id: string;
  name: string;
  plan_id: string;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlatformTenantPayload {
  name: string;
  plan_id: string;
  expires_at?: string | null;
  // With admin credentials the server creates the tenant AND its
  // first tenant admin (مسؤول العميل) atomically; without them it
  // creates a bare tenant.
  admin_username?: string;
  admin_password?: string;
  admin_display_name?: string;
}
