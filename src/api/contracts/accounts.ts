export type DeviceState = 'disconnected' | 'connecting' | 'connected' | 'logged_in';

export interface RegistryDevice {
  id: string;
  phone_number?: string;
  display_name?: string;
  alias?: string;
  resolved_name?: string;
  state: DeviceState;
  jid?: string;
  created_at: string;
  // Phase 5: the connection this row came from (see AccountSummary).
  connection_id?: string;
  connection_name?: string;
  source?: 'live' | 'cached';
  connection_status?: 'connected' | 'unreachable' | 'disabled';
}

export interface AccountSummary {
  id: string;
  display_name: string;
  phone_number: string | null;
  state: DeviceState;
  // Phase 5: the connection this row came from; the same device id on two
  // connections appears twice, once per connection.
  connection_id?: string;
  connection_name?: string;
  source?: 'live' | 'cached';
  connection_status?: 'connected' | 'unreachable' | 'disabled';
}

export interface AssignableAccountSummary extends AccountSummary {
  jid?: string | null;
  source?: 'live' | 'cached';
}

export interface AssignableAccountsCatalog {
  gowa_reachable: boolean;
  error_message?: string;
  connection_errors?: Array<{
    connection_id: string;
    connection_name: string;
    message: string;
  }>;
  accounts: AssignableAccountSummary[];
}

export interface LoginQr {
  device_id: string;
  qr_link: string;
  qr_duration: number;
}

export interface PairCode {
  device_id: string;
  pair_code: string;
}

export interface DeviceStatus {
  device_id: string;
  is_connected: boolean;
  is_logged_in: boolean;
}

export interface GowaSettings {
  gowa_url: string;
  gowa_username: string;
  has_password: boolean;
}

export interface GowaProbeResult {
  ok: boolean;
  devicesCount: number;
  error?: string;
  code?: string;
  info?: {
    version: string;
    os: string;
    base_path: string;
    max_file_size: number;
    max_video_size: number;
    max_image_size: number;
  };
}

// Stage 6 (multi-gateway): one row of the gateway registry
// (`GET /api/settings/gateways`). Credentials never leave the server;
// only the `has_*` flags tell the form a value is stored.
export type GowaConnectionStatus =
  | 'connected'
  | 'connecting'
  | 'unreachable'
  | 'auth_failed'
  | 'disabled'
  | 'unknown';

export interface GowaConnection {
  id: string;
  name: string;
  url: string;
  username: string;
  has_password: boolean;
  has_webhook_secret: boolean;
  enabled: boolean;
  status: GowaConnectionStatus;
  last_error: string;
  last_checked_at: number;
  created_at: string;
  updated_at: string;
}

export interface GowaConnectionInput {
  name: string;
  url: string;
  username: string;
  password?: string;
  webhook_secret?: string;
  enabled?: boolean;
}

export interface GowaConnectionPatch {
  name?: string;
  url?: string;
  username?: string;
  password?: string;
  webhook_secret?: string;
  enabled?: boolean;
}
