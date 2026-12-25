import type {AccountSummary, DeviceState} from '@/api/contracts/accounts';

export interface ChatInfo {
  jid: string;
  name: string;
  last_message_time: string;
  last_message_text?: string;
  last_message_type?: string;
  // Deleted-for-everyone snippet: text is the retained content (only
  // when visible to this user); the flag/at are metadata and may be
  // present even when the text is redacted or the message was never
  // cached (empty placeholder). UI marks it deleted in red.
  last_message_revoked?: boolean;
  last_message_revoked_at?: string;
  ephemeral_expiration: number;
  created_at: string;
  updated_at: string;
  archived: boolean;
}

export type ChatLifecycleStatus = 'pending' | 'open' | 'closed';

export type ChatRedactionReason = 'pending' | 'closed' | 'assigned_other';

export interface ChatAssignmentSummary {
  status: ChatLifecycleStatus;
  assigned_user_id: number | null;
  assigned_user_name: string | null;
  closed_by_id: number | null;
  closed_by_name: string | null;
  closed_at: string | null;
  close_reason: string;
}

export type MuteDuration = '8h' | '1w' | 'always' | 'unmute';

/**
 * Recording presence (`POST /api/unified/chats/:deviceId/:jid/presence`).
 * Presence only — no audio is recorded or uploaded.
 */
export type ChatPresenceAction = 'recording' | 'stop';

export interface ChatListSummary {
  id: number;
  name: string;
  chat_count: number;
  created_at: string;
  updated_at: string;
}

export interface UnifiedChat extends ChatInfo {
  device_id: string;
  device_display_name: string;
  device_state: DeviceState;
  // Phase 5: the connection this chat came from. Absent on legacy rows and
  // on chats built client-side (fallback/ad-hoc) — those read as ''.
  connection_id?: string;
  connection_name?: string;
  has_messages?: boolean;
  unread_count?: number;
  lifecycle?: ChatAssignmentSummary;
  is_pinned?: boolean;
  pinned_at_ms?: number;
  is_blocked?: boolean;
  is_favourite?: boolean;
  muted_until_ms?: number;
  list_ids?: number[];
}

export interface UnifiedChatsPagination {
  limit: number;
  offset: number;
  total: number;
  has_more: boolean;
  next_offset?: number;
}

export type UnifiedChatTab = 'all' | 'me' | 'open' | 'pending' | 'closed';

export interface UnifiedTabCounts {
  all: number;
  me: number;
  open: number;
  pending: number;
  closed: number;
}

export interface UnifiedChatsResponse {
  data: UnifiedChat[];
  total: number;
  pagination?: UnifiedChatsPagination;
  tab_counts?: UnifiedTabCounts;
  total_unread?: number;
  // P2-7: archived chats matching the query scope (tab/assigned/
  // search), counted server-side over every chat — the archived
  // folder badge, exact even when no archived row is loaded yet.
  archived_count?: number;
  muted_keys?: string[];
  chat_lists?: ChatListSummary[];
  accounts: AccountSummary[];
  device_errors: Array<{
    device_id: string;
    display_name: string;
    message: string;
    connection_id?: string;
    connection_name?: string;
  }>;
  // Phase 5: one entry per enabled connection whose fetch failed; the
  // response still carries the surviving connections' chats.
  connection_errors?: Array<{
    connection_id: string;
    connection_name: string;
    message: string;
  }>;
  no_enabled_connections?: boolean;
  /** Task 4.1 (R2): the search scan stopped early on the total deadline — `data` is only a prefix. */
  partial_results?: boolean;
}

export interface ReactionInfo {
  emoji: string;
  sender_jid: string;
  sender_display_name?: string;
  is_from_me: boolean;
  timestamp: string;
}

export interface MessageInfo {
  id: string;
  chat_jid: string;
  sender_jid: string;
  sender_display_name?: string;
  // Internal agent label (agent-name feature): present only in
  // internal mode on a manual outgoing message. In customer mode
  // the name is already inside content; off mode withholds it.
  agent_display_name?: string;
  content: string;
  timestamp: string;
  is_from_me: boolean;
  media_type: string;
  reactions?: ReactionInfo[];
  context_metadata?: string;
  filename: string;
  url: string;
  file_length: number;
  is_revoked?: boolean;
  revoked_at?: string;
  revoked_by?: string;
  // P2-7: set only by a real MESSAGE_EDITED event (the gateway sends no
  // edit history). Absent on every message that was never edited.
  is_edited?: boolean;
  edited_at?: string;
}

export interface ConversationNote {
  id: number;
  device_id: string;
  chat_jid: string;
  created_by_id: number;
  created_by_name: string;
  content: string;
  is_pinned: boolean;
  created_at: string;
  updated_at: string;
}

// P2-7: one entry per genuine note content edit, newest first.
export interface NoteEditHistoryEntry {
  id: number;
  note_id: number;
  device_id: string;
  chat_jid: string;
  edited_by_id: number;
  edited_by_name: string;
  previous_content: string;
  new_content: string;
  edited_at: string;
}

export interface Pagination {
  limit: number;
  offset: number;
  total: number;
  live_total?: number;
  raw_count?: number;
  next_offset?: number;
}

export interface DownloadedMedia {
  proxy_url: string;
  message_id: string;
  media_type: string;
  filename: string;
  file_path: string;
  file_url?: string;
  file_size: number;
}

export interface ImageUploadPayload {
  filename: string;
  mimeType: string;
  dataBase64: string;
}
