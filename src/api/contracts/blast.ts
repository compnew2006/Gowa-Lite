// Restricted Blast (owner decision 2026-12-19): opt-in-only bulk
// sending behind plan caps. Shapes follow the backend contract
// literally; the tenant API envelope ({code, results}) is unwrapped
// by results() in the requests module, like every other tenant call.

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
