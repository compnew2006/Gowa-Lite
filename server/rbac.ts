import {parseScopedDeviceKey, scopedDeviceKey} from '../shared/gateway-identity.ts';
import {isGroupJid, isNewsletterJid, isStatusBroadcastJid} from '../shared/whatsapp-identity.ts';

import {GowaError} from './errors.ts';

export type PermissionResource =
  | 'chats'
  | 'notes'
  | 'schedules'
  | 'groups'
  | 'accounts'
  | 'misc'
  | 'users'
  | 'roles'
  | 'settings'
  | 'analytics';

export interface PermissionDefinition {
  key: string;
  resource: PermissionResource;
  action: string;
}

export interface PermissionGroupDefinition {
  resource: PermissionResource;
  permissions: PermissionDefinition[];
}

export interface SystemRoleDefinition {
  slug: 'admin' | 'manager' | 'agent';
  name: string;
  description: string;
  isDefault: boolean;
  permissions: string[];
}

export const PERMISSION_GROUPS: PermissionGroupDefinition[] = [
  {
    resource: 'chats',
    permissions: [
      {key: 'chats:read', resource: 'chats', action: 'read'},
      {key: 'chats:write', resource: 'chats', action: 'write'},
      {key: 'chats:create', resource: 'chats', action: 'create'},
      {key: 'chats:revoke', resource: 'chats', action: 'revoke'},
      {key: 'chats:revoke_own', resource: 'chats', action: 'revoke_own'},
      {key: 'chats:view_all', resource: 'chats', action: 'view_all'},
      {key: 'chats:assign', resource: 'chats', action: 'assign'},
      {key: 'chats:close', resource: 'chats', action: 'close'},
    ],
  },
  {
    resource: 'notes',
    permissions: [
      {key: 'notes:read', resource: 'notes', action: 'read'},
      {key: 'notes:write', resource: 'notes', action: 'write'},
      {key: 'notes:delete', resource: 'notes', action: 'delete'},
    ],
  },
  {
    resource: 'schedules',
    permissions: [
      {key: 'schedules:read', resource: 'schedules', action: 'read'},
      {key: 'schedules:write', resource: 'schedules', action: 'write'},
      {key: 'schedules:manage', resource: 'schedules', action: 'manage'},
    ],
  },
  {
    resource: 'groups',
    permissions: [
      {key: 'groups:read', resource: 'groups', action: 'read'},
      {key: 'groups:write', resource: 'groups', action: 'write'},
      {key: 'groups:manage', resource: 'groups', action: 'manage'},
    ],
  },
  {
    resource: 'accounts',
    permissions: [
      {key: 'accounts:read', resource: 'accounts', action: 'read'},
      {key: 'accounts:write', resource: 'accounts', action: 'write'},
      {key: 'accounts:assign', resource: 'accounts', action: 'assign'},
    ],
  },
  {
    resource: 'misc',
    permissions: [
      {key: 'misc:status.read', resource: 'misc', action: 'status.read'},
      {key: 'misc:channels.manage', resource: 'misc', action: 'channels.manage'},
      {key: 'misc:calls.reject', resource: 'misc', action: 'calls.reject'},
    ],
  },
  {
    resource: 'users',
    permissions: [
      {key: 'users:read', resource: 'users', action: 'read'},
      {key: 'users:write', resource: 'users', action: 'write'},
      {key: 'users:delete', resource: 'users', action: 'delete'},
    ],
  },
  {
    resource: 'roles',
    permissions: [
      {key: 'roles:read', resource: 'roles', action: 'read'},
      {key: 'roles:write', resource: 'roles', action: 'write'},
      {key: 'roles:delete', resource: 'roles', action: 'delete'},
    ],
  },
  {
    resource: 'settings',
    permissions: [
      {key: 'settings:read', resource: 'settings', action: 'read'},
      {key: 'settings:write', resource: 'settings', action: 'write'},
    ],
  },
  {
    resource: 'analytics',
    permissions: [{key: 'analytics:read', resource: 'analytics', action: 'read'}],
  },
];

export const ALL_PERMISSION_KEYS: string[] = PERMISSION_GROUPS.flatMap((group) =>
  group.permissions.map((perm) => perm.key),
);

export const PERMISSION_SET = new Set<string>(ALL_PERMISSION_KEYS);

export const SYSTEM_ROLE_DEFINITIONS: SystemRoleDefinition[] = [
  {
    slug: 'admin',
    name: 'مسؤول النظام',
    description: 'صلاحيات كاملة لإدارة النظام والأدوار والمستخدمين والحسابات',
    isDefault: false,
    permissions: [...ALL_PERMISSION_KEYS],
  },
  {
    slug: 'manager',
    name: 'مشرف الفريق',
    description: 'إدارة المحادثات والمجموعات والجدولة والحسابات ومراقبة الفريق',
    isDefault: false,
    permissions: [
      'chats:read',
      'chats:write',
      'chats:create',
      'chats:revoke',
      'chats:view_all',
      'chats:assign',
      'chats:close',
      'notes:read',
      'notes:write',
      'notes:delete',
      'schedules:read',
      'schedules:write',
      'schedules:manage',
      'groups:read',
      'groups:write',
      'groups:manage',
      'accounts:read',
      'accounts:write',
      'accounts:assign',
      'misc:status.read',
      'misc:channels.manage',
      'misc:calls.reject',
      'users:read',
      'roles:read',
      'settings:read',
    ],
  },
  {
    slug: 'agent',
    name: 'وكيل خدمة',
    description: 'الرد على المحادثات وإضافة الملاحظات والجدولة وقراءة الحسابات المصرح بها',
    isDefault: true,
    permissions: [
      'chats:read',
      'chats:write',
      'chats:create',
      'chats:revoke_own',
      'chats:assign',
      'chats:close',
      'notes:read',
      'notes:write',
      'schedules:read',
      'schedules:write',
      'schedules:manage',
      'accounts:read',
    ],
  },
];

export interface RbacSubject {
  role: 'admin' | 'agent';
  role_slug?: string;
  permissions: string[];
  /** Bare device ids (wire/display shape — deduped, connection-agnostic). */
  allowed_device_ids: string[];
  /**
   * Stage 6 (F2): the composite allow-list — scoped keys
   * `connection_id::device_id` from `user_device_access`. Present on
   * every user hydrated from the DB; absent only on hand-built test
   * subjects, which keep the legacy bare semantics.
   */
  allowed_device_pairs?: string[];
}

/** One (connection_id, device_id) pair parsed from an allow-list entry. */
export interface DeviceAccessPair {
  connectionId: string;
  deviceId: string;
}

/**
 * Parse an allow-list entry: a scoped key `connection::device` splits,
 * a bare id is the legacy ('', device) pair. '' connection = a row
 * written before the migration or via a bare-id API call.
 */
export function parseDeviceAccessEntry(entry: string): DeviceAccessPair {
  const parsed = parseScopedDeviceKey(entry.trim());
  if (parsed) return parsed;
  return {connectionId: '', deviceId: entry.trim()};
}

/** Validate + dedupe an allow-list input, keeping scoped keys intact. */
export function parseDeviceAccessEntries(ids: unknown): DeviceAccessPair[] {
  const clean = normalizeDeviceIdsInput(ids);
  const seen = new Set<string>();
  const out: DeviceAccessPair[] = [];
  for (const entry of clean) {
    const pair = parseDeviceAccessEntry(entry);
    if (!pair.deviceId) continue;
    const key = scopedDeviceKey(pair.connectionId, pair.deviceId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pair);
  }
  return out;
}

/**
 * The pairs a subject is allowed, as scoped keys. Prefers
 * `allowed_device_pairs` (DB-hydrated); a subject without it falls back
 * to its bare list read as ('', device) pairs — legacy test subjects
 * only, never a live user.
 */
export function deviceAccessPairKeys(user: Pick<RbacSubject, 'allowed_device_ids' | 'allowed_device_pairs'>): string[] {
  if (user.allowed_device_pairs !== undefined) return user.allowed_device_pairs;
  // Legacy subjects built by hand (tests, old callers) carry only the bare
  // list — parse it the same way: a scoped 'conn::device' entry is a pair,
  // a bare id is a ('', device) legacy pair. Never treat a scoped key as
  // one bare device id.
  return parseDeviceAccessEntries(user.allowed_device_ids ?? []).map((pair) =>
    scopedDeviceKey(pair.connectionId, pair.deviceId),
  );
}

export function normalizePermissionsInput(keys: unknown): string[] {
  if (!Array.isArray(keys)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'قائمة الصلاحيات يجب أن تكون مصفوفة صالحة');
  }
  const seen = new Set<string>();
  for (const raw of keys) {
    if (typeof raw !== 'string') {
      throw new GowaError(400, 'INVALID_PERMISSION', 'معرّف الصلاحية يجب أن يكون نصًا');
    }
    const clean = raw.trim();
    if (!PERMISSION_SET.has(clean)) {
      throw new GowaError(400, 'INVALID_PERMISSION', `صلاحية غير معروفة: ${clean}`);
    }
    seen.add(clean);
  }
  if (seen.size === 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'يجب تحديد صلاحية واحدة على الأقل للدور');
  }
  return ALL_PERMISSION_KEYS.filter((key) => seen.has(key));
}

export function normalizeDeviceIdsInput(ids: unknown): string[] {
  if (!Array.isArray(ids)) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'قائمة الحسابات المسموحة يجب أن تكون مصفوفة صالحة');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') {
      throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الحساب يجب أن يكون نصًا');
    }
    const clean = raw.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function isAdminSubject(user: Pick<RbacSubject, 'role' | 'role_slug'>): boolean {
  return user.role_slug === 'admin' || (!user.role_slug && user.role === 'admin');
}

export function hasPermissionKey(user: RbacSubject, key: string): boolean {
  if (isAdminSubject(user)) return true;
  return user.permissions.includes(key);
}

export function hasPermission(
  user: RbacSubject,
  resource: PermissionResource,
  action: string,
): boolean {
  return hasPermissionKey(user, `${resource}:${action}`);
}

export function hasChatReadPermission(user: RbacSubject, chatJid: string): boolean {
  if (isStatusBroadcastJid(chatJid)) return hasPermission(user, 'misc', 'status.read');
  if (isNewsletterJid(chatJid)) return hasPermission(user, 'misc', 'channels.manage');
  return hasPermission(user, isGroupJid(chatJid) ? 'groups' : 'chats', 'read');
}

export function hasAnyPermission(user: RbacSubject, keys: string[]): boolean {
  if (isAdminSubject(user)) return true;
  return keys.some((key) => user.permissions.includes(key));
}

/**
 * Stage 6 (F2, task 6.5): the allow-list is composite. The scoped key
 * `connection_id::device_id` is checked FIRST and a bare device id NEVER
 * matches when a connection is specified — an agent allowed `(A, d1)`
 * does not see `(B, d1)` on any path. An unrestricted user (empty list)
 * passes for every connection.
 *
 * No connection given: the check is "allowed on at least one
 * connection" (any pair with this device id). That is the only possible
 * semantics for call sites that genuinely do not know the connection
 * (legacy routes); it is not a bare fallback for a specified connection.
 */
export function hasDeviceAccess(
  user: Pick<RbacSubject, 'allowed_device_ids' | 'allowed_device_pairs'>,
  deviceId: string,
  connectionId?: string,
): boolean {
  if (!deviceId) return false;
  const pairs = deviceAccessPairKeys(user);
  if (pairs.length === 0) return true;
  // An empty connection is "no connection given" (every caller that does
  // not know one passes ''), never the legacy '' scope: only a NON-EMPTY
  // connection does the exact pair match. A bare ('', device) pair still
  // satisfies the any-pair check below — that is how a legacy grant keeps
  // working on routes that carry no connection.
  if (connectionId !== undefined && connectionId !== '') {
    return pairs.includes(scopedDeviceKey(connectionId, deviceId));
  }
  return pairs.some((key) => parseDeviceAccessEntry(key).deviceId === deviceId);
}

export function filterAllowedDevices<T extends {id: string; connection_id?: string}>(
  user: Pick<RbacSubject, 'allowed_device_ids' | 'allowed_device_pairs'>,
  devices: T[],
): T[] {
  const pairs = deviceAccessPairKeys(user);
  if (pairs.length === 0) return devices;
  const allowed = new Set(pairs);
  return devices.filter((dev) => {
    // A tagged device matches only its exact pair; an untagged device
    // matches when the user holds it on any connection.
    if (dev.connection_id !== undefined && dev.connection_id !== '') {
      return allowed.has(scopedDeviceKey(dev.connection_id, dev.id));
    }
    if (dev.connection_id === '') {
      return allowed.has(scopedDeviceKey('', dev.id));
    }
    return pairs.some((key) => parseDeviceAccessEntry(key).deviceId === dev.id);
  });
}
