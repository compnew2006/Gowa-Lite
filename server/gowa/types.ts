/**
 * GOWA response shapes (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

export interface GowaEnvelope<T> {
  code: string;
  message: string;
  results?: T;
}

export type GowaDeviceState = 'disconnected' | 'connecting' | 'connected' | 'logged_in';

export interface GowaDevice {
  id: string;
  phone_number?: string;
  display_name?: string;
  state: GowaDeviceState;
  jid?: string;
  created_at: string;
}

export interface GowaAppInfo {
  version: string;
  os: string;
  base_path: string;
  max_file_size: number;
  max_video_size: number;
  max_image_size: number;
  chatwoot_enabled?: boolean;
  scheduled_sends?: boolean;
}

export interface GowaChatInfo {
  jid: string;
  name: string;
  last_message_time: string;
  last_message_text?: string;
  last_message_type?: string;
  ephemeral_expiration: number;
  created_at: string;
  updated_at: string;
  archived: boolean;
}

export interface GowaReactionInfo {
  emoji: string;
  sender_jid: string;
  sender_display_name?: string;
  is_from_me: boolean;
  timestamp: string;
}

export interface GowaMessageInfo {
  id: string;
  chat_jid: string;
  sender_jid: string;
  sender_display_name?: string;
  content: string;
  timestamp: string;
  is_from_me: boolean;
  media_type: string;
  reactions?: GowaReactionInfo[];
  context_metadata?: string;
  filename: string;
  url: string;
  file_length: number;
  is_revoked?: boolean;
  revoked_at?: string;
  revoked_by?: string;
}

export interface GowaPagination {
  limit: number;
  offset: number;
  total: number;
}

export interface GowaLoginQr {
  device_id: string;
  qr_link: string;
  qr_duration: number;
}

export interface GowaPairCode {
  device_id: string;
  pair_code: string;
}

export interface GowaDeviceStatus {
  device_id: string;
  is_connected: boolean;
  is_logged_in: boolean;
}

export interface GowaDownloadedMedia {
  message_id: string;
  media_type: string;
  filename: string;
  file_path: string;
  file_url?: string;
  file_size: number;
}

export interface GowaAvatarInfo {
  url: string;
  id: string;
  type: string;
}
