// Restricted Blast (owner decision 2026-12-19; Instinct round 2):
// opt-in-only bulk sending behind plan caps, SYSTEM-ADMIN ONLY.
// There is no tenant Blast surface — no tenant route, nav item, or
// tenant-admin access. The platform super-admin manages Blast for
// one explicitly selected tenant at a time through
// /api/admin/blast/*?tenant_id=<id> (see requests/blast.ts).
// Responses keep the {code, results} envelope (server #260):
// lists are {results: {data, total, limit, offset}}, status
// carries gate_locked inside results. The shapes below are
// unchanged from
// the original contract: caps.daily_per_device / daily_tenant /
// max_recipients_per_campaign, usage `used`, counts
// total/pending/sent/failed/skipped, lists {data,total,limit,offset}.

export interface BlastCaps {
  daily_per_device: number;
  daily_tenant: number;
  max_recipients_per_campaign: number;
}

export interface BlastDeviceUsage {
  device_id: string;
  used: number;
}

export interface BlastStatus {
  enabled: boolean;
  // Review gate: true until the Blast review is accepted. Only an
  // explicit false unlocks enabling (see isBlastGateLocked); the
  // field may be absent from older servers.
  gate_locked?: boolean;
  caps: BlastCaps;
  usage_today: {
    tenant: number;
    per_device: BlastDeviceUsage[];
  };
  min_interval_seconds: number;
  max_interval_seconds: number;
}

export type BlastExclusionReason =
  | 'invalid_phone'
  | 'duplicate'
  | 'missing_opt_in'
  | 'opted_out'
  | 'blocked'
  | 'missing_variable'
  | 'over_campaign_cap';

export interface BlastPreviewExcluded {
  row: number;
  phone: string;
  reason: BlastExclusionReason | (string & {});
}

export interface BlastPreviewSample {
  phone: string;
  rendered: string;
}

export interface BlastPreview {
  total_rows: number;
  valid_count: number;
  excluded_count: number;
  excluded: BlastPreviewExcluded[];
  sample: BlastPreviewSample[];
}

export interface BlastPreviewPayload {
  device_id: string;
  message_template: string;
  csv_text: string;
}

// Known lifecycle states; the (string & {}) arm keeps an unknown
// future state renderable (shown raw) instead of crashing the page.
export type BlastCampaignStatus =
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | (string & {});

export interface BlastCampaignCounts {
  total: number;
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface BlastCampaign {
  id: string;
  name: string;
  device_id: string;
  status: BlastCampaignStatus;
  interval_seconds: number;
  scheduled_at: string | null;
  counts: BlastCampaignCounts;
  created_at: string;
}

export type BlastRecipientStatus =
  | 'pending'
  | 'sent'
  | 'failed'
  | 'skipped'
  | (string & {});

export interface BlastRecipient {
  phone: string;
  status: BlastRecipientStatus;
  message_id?: string | null;
  error?: string | null;
  sent_at?: string | null;
}

export interface BlastCampaignDetail extends BlastCampaign {
  recipients: BlastRecipient[];
}

export interface BlastCampaignPayload {
  name: string;
  device_id: string;
  message_template: string;
  csv_text: string;
  scheduled_at?: string;
  interval_seconds?: number;
  idempotency_key: string;
}

export type BlastCampaignAction = 'pause' | 'resume' | 'cancel';

// List contract for campaigns and opt-outs (one shape, no
// guessing): the client always sends limit/offset and the server
// always returns the page plus the full total, so the UI can page
// past any server cap instead of silently stopping at it.
export interface BlastPage<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface BlastOptOut {
  phone: string;
  source: string;
  created_at: string;
}

// One WhatsApp account of the selected tenant, as the super-admin
// picker sees it (GET /api/admin/blast/devices?tenant_id=… answers
// {results: {devices: [...]}}). Only `id` is guaranteed; the rest
// is display
// sugar and `state` mirrors the tenant device states
// ('logged_in' = sendable now).
export interface BlastDevice {
  id: string;
  display_name?: string;
  phone_number?: string;
  state?: string;
}
