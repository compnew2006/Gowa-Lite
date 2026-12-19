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
  // Landing display fields (gowa-unified migration 016, spec D-L3).
  // price_amount is integer minor units (14900 = 149.00);
  // price_period is 'month' | 'year' | 'once' | '' (unset).
  // is_trial marks a per-signup trial snapshot row — hidden from
  // the plan list by default, never a sellable plan.
  name_ar: string;
  name_en: string;
  features_ar: string;
  features_en: string;
  price_amount: number;
  price_currency: string;
  price_period: string;
  visible_on_landing: boolean;
  sort_order: number;
  // Restricted Blast (owner decision 2026-12-19). Unlike every
  // other plan limit, a zero cap here means BLOCKED, never
  // unlimited; blast_enabled with any zero cap is invalid.
  blast_enabled: boolean;
  blast_daily_cap_per_device: number;
  blast_daily_cap_tenant: number;
  blast_max_recipients_per_campaign: number;
  // Review gate: while locked (anything but explicit false,
  // including absent) the UI disables the blast_enabled switch
  // and never saves an enable. Server-side gate is authoritative.
  gate_locked?: boolean;
  is_trial: boolean;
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
  // Display fields are pointer-merge on PUT server-side: an omitted
  // field preserves the stored value, an explicit value (even ''
  // or 0) sets/clears it. The admin form always sends them all.
  // is_trial is deliberately absent: the UI never flips it, so a
  // trial snapshot stays a snapshot when edited.
  name_ar: string;
  name_en: string;
  features_ar: string;
  features_en: string;
  price_amount: number;
  price_currency: string;
  price_period: string;
  visible_on_landing: boolean;
  sort_order: number;
  // Sent explicitly on every save (like the display fields) so an
  // edit can never silently enable Blast or reset its caps.
  blast_enabled: boolean;
  blast_daily_cap_per_device: number;
  blast_daily_cap_tenant: number;
  blast_max_recipients_per_campaign: number;
}

// Platform trial terms (spec D-L4): one settings row, super-admin
// only. Changes affect NEW trials only — existing trial tenants
// keep the snapshot plan they signed up with. Quota 0 = unlimited.
export interface PlatformTrialSettings {
  enabled: boolean;
  duration_days: number;
  max_devices: number;
  max_users: number;
  storage_quota_bytes: number;
  disk_quota_bytes: number;
  updated_at: string;
}

// Trial-settings PUT is pointer-merge too; the form sends every
// field so nothing is silently preserved by accident.
export type PlatformTrialSettingsPayload = Omit<PlatformTrialSettings, 'updated_at'>;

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

// One user row of a tenant as the super-admin sees it
// (GET /api/admin/tenants/:id/users). F-12 uses it to pick the
// tenant admin whose password is being reset.
export interface PlatformTenantUser {
  id: number;
  tenant_id: string | null;
  username: string;
  display_name: string;
  role: string;
  is_active: boolean;
  created_at: string;
}
