import type {PublicUser} from '../db.ts';
import {GowaError} from '../gowa-client.ts';
import {hasDeviceAccess, hasPermission, isAdminSubject} from '../rbac.ts';
import {normalizePhoneQueryForGowa} from './chat-sync.ts';
import type {UnifiedChatTab} from './chat-lifecycle.ts';

const VALID_UNIFIED_TABS = new Set<UnifiedChatTab>(['all', 'me', 'open', 'pending', 'closed']);

export interface ParsedUnifiedChatsQuery {
  selectedDeviceSet: Set<string>;
  rawSearch: string;
  search: string;
  isSearchMode: boolean;
  hasMedia: boolean;
  limit: number;
  offset: number;
  requestedTab?: UnifiedChatTab;
  assignedFilterUserId?: number | null;
  isSupervisor: boolean;
}

export function parseUnifiedChatsQuery(
  query: Record<string, unknown>,
  user: PublicUser,
): ParsedUnifiedChatsQuery {
  const filterDeviceId = typeof query.deviceId === 'string' ? query.deviceId.trim() : '';
  const filterDeviceIdsRaw = typeof query.deviceIds === 'string' ? query.deviceIds.trim() : '';
  const rawSearch = typeof query.search === 'string' ? query.search : '';
  const search = normalizePhoneQueryForGowa(rawSearch);
  const hasMedia = query.has_media === 'true';
  const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 100);
  const offset = Math.max(Number(query.offset) || 0, 0);

  const rawTab = typeof query.tab === 'string' ? query.tab.trim().toLowerCase() : '';
  let requestedTab: UnifiedChatTab | undefined;
  if (rawTab) {
    if (!VALID_UNIFIED_TABS.has(rawTab as UnifiedChatTab)) {
      throw new GowaError(
        400,
        'VALIDATION_ERROR',
        'قيمة التبويب غير صالحة (المسموح: all, me, open, pending, closed)',
      );
    }
    requestedTab = rawTab as UnifiedChatTab;
  }

  const rawAssignedTo =
    typeof query.assignedTo === 'string' ? query.assignedTo.trim().toLowerCase() : '';
  let assignedFilterUserId: number | null | undefined;
  if (rawAssignedTo) {
    if (rawAssignedTo === 'me') {
      assignedFilterUserId = user.id;
    } else if (rawAssignedTo === 'all') {
      assignedFilterUserId = null;
    } else {
      const parsedId = Number(rawAssignedTo);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        throw new GowaError(400, 'VALIDATION_ERROR', 'معامل assignedTo غير صالح');
      }
      assignedFilterUserId = parsedId;
    }
  }

  const isSupervisor = isAdminSubject(user) || hasPermission(user, 'chats', 'view_all');
  if (!isSupervisor && requestedTab === 'all') {
    throw new GowaError(403, 'FORBIDDEN', 'غير مصرح لك بعرض تبويب الكل');
  }
  if (!isSupervisor && assignedFilterUserId !== undefined && assignedFilterUserId !== user.id) {
    throw new GowaError(403, 'FORBIDDEN', 'غير مصرح لك بعرض محادثات وكيل آخر');
  }

  const selectedDeviceSet = new Set<string>();
  if (filterDeviceIdsRaw) {
    for (const part of filterDeviceIdsRaw.split(',')) {
      const clean = part.trim();
      if (clean) selectedDeviceSet.add(clean);
    }
  }
  if (filterDeviceId) selectedDeviceSet.add(filterDeviceId);
  for (const requestedId of selectedDeviceSet) {
    if (!hasDeviceAccess(user, requestedId)) {
      throw new GowaError(403, 'DEVICE_FORBIDDEN', 'غير مصرح لك بالوصول إلى حساب واتساب هذا');
    }
  }

  return {
    selectedDeviceSet,
    rawSearch,
    search,
    isSearchMode: Boolean(rawSearch.trim()),
    hasMedia,
    limit,
    offset,
    requestedTab,
    assignedFilterUserId,
    isSupervisor,
  };
}
