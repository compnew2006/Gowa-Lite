// Public landing API (landing PR4, spec D-L5): unauthenticated
// pricing plans, trial terms, and self-service signup served by
// GET /api/public/plans, GET /api/public/trial, and
// POST /api/public/signup. Plans/trial are raw JSON (no envelope);
// signup returns the login envelope {code, message, results:{...}}.
import type {User} from '@/api/contracts/auth';

export interface PublicPlan {
  id: string;
  name_ar: string;
  name_en: string;
  features_ar: string;
  features_en: string;
  /** Integer minor units (14900 = 149.00). */
  price_amount: number;
  price_currency: string;
  /** 'month' | 'year' | 'once' | '' */
  price_period: string;
  sort_order: number;
  /** 0 = unlimited, the plan convention. */
  max_devices: number;
  max_users: number;
  storage_quota_bytes: number;
  disk_quota_bytes: number;
  duration_days: number;
}

export interface PublicTrial {
  enabled: boolean;
  duration_days: number;
  max_devices: number;
  max_users: number;
  storage_quota_bytes: number;
  disk_quota_bytes: number;
}

export interface SignupPayload {
  tenant_name: string;
  username: string;
  password: string;
  // F-12: no email — signup no longer collects one (it was stored
  // unverified and never used; there is no mail sender).
}

export interface SignupResult {
  token: string;
  user: User;
  tenant: {id: string; name: string; expires_at: string | null};
  trial: {
    duration_days: number;
    max_devices: number;
    max_users: number;
    storage_quota_bytes: number;
    disk_quota_bytes: number;
    expires_at: string | null;
  };
}
