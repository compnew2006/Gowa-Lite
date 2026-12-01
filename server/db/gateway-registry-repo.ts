import crypto from 'node:crypto';
import {db, queryAll, queryOne, withImmediateTransaction} from './connection.ts';
import {getAccountAliases, getSetting, setSetting} from './config-repo.ts';
import {decryptSettingSecret, encryptSettingSecret} from './crypto.ts';
import {GowaError} from '../errors.ts';

// Phase 2 (multi-gateway) — the gateway registry (specs/registry.md).
//
// One row in `gowa_connections` per GOWA server. Passwords and webhook
// secrets are encrypted with encryptSettingSecret (AES-256-GCM,
// `enc:v1:`) before write and are NEVER returned to an HTTP route: the
// public view carries only `has_password` / `has_webhook_secret` flags.
// The credentials view (`getGowaConnectionWithCredentials`) is for
// server-side use only (probes, migration, per-connection routing).
//
// Every write is logged with id + name + operation only — no secrets.

export type GowaConnectionStatus =
  | 'unknown'
  | 'connected'
  | 'connecting'
  | 'unreachable'
  | 'auth_failed'
  | 'disabled';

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

/** Server-side only: the public view plus decrypted credentials. */
export interface GowaConnectionWithCredentials extends GowaConnection {
  password: string;
  webhook_secret: string;
}

export interface CreateGowaConnectionInput {
  name: string;
  url: string;
  username?: string;
  password?: string;
  webhook_secret?: string;
  enabled?: boolean;
}

export interface UpdateGowaConnectionPatch {
  name?: string;
  url?: string;
  username?: string;
  /** undefined = keep; '' = clear; otherwise replace. */
  password?: string;
  /** undefined = keep; '' = clear; otherwise replace. */
  webhook_secret?: string;
  enabled?: boolean;
}

/**
 * The 21 device tables (specs/binding.md) — every table carrying a
 * `device_id` gains a `connection_id`, so deleting a connection can purge
 * its orphan rows from all of them. Categories: a = PK carries device_id
 * (rebuilt in the migration), b = global AUTOINCREMENT PK (ADD COLUMN),
 * c = schedule_ownership (PK becomes (connection_id, schedule_id)).
 */
export const DEVICE_TABLES: ReadonlyArray<{table: string; category: 'a' | 'b' | 'c'}> = [
  {table: 'cached_messages', category: 'a'},
  {table: 'chat_sync_state', category: 'a'},
  {table: 'chat_assignments', category: 'a'},
  {table: 'chat_device_states', category: 'a'},
  {table: 'user_chat_read_states', category: 'a'},
  {table: 'user_device_access', category: 'a'},
  {table: 'message_reaction_changes', category: 'a'},
  {table: 'contact_avatars', category: 'a'},
  {table: 'user_chat_preferences', category: 'a'},
  {table: 'call_auto_reject_logs', category: 'a'},
  {table: 'away_reply_log', category: 'a'},
  {table: 'chat_list_items', category: 'a'},
  {table: 'device_business_settings', category: 'a'},
  {table: 'device_daily_reset_settings', category: 'a'},
  {table: 'conversation_notes', category: 'b'},
  {table: 'note_edit_history', category: 'b'},
  {table: 'chat_lifecycle_events', category: 'b'},
  {table: 'business_hour_windows', category: 'b'},
  {table: 'pending_away_replies', category: 'b'},
  {table: 'chat_close_ratings', category: 'b'},
  {table: 'schedule_ownership', category: 'c'},
  // Task 3.3 (D6, decision ز): category 'b' (PK is the chat triple, not
  // connection-scoped). Tombstones are purged with their connection,
  // stamped by the backfill and constrained by the FK migration like
  // the other device tables.
  {table: 'deleted_chats', category: 'b'},
  // Task 3.2 (D5): category 'b' (PK is idempotency_key, not
  // connection-scoped). Added by the phase-0 DDL after the live DB was
  // created, so it never went through the phase-0 migration — but it
  // carries a connection_id and must be covered by the purge, the
  // backfill counts and the FK migration exactly like the other tables.
  {table: 'sent_message_idempotency', category: 'b'},
];

interface GowaConnectionRow {
  id: string;
  name: string;
  url: string;
  username: string;
  password_enc: string;
  webhook_secret_enc: string;
  enabled: number;
  status: string;
  last_error: string;
  last_checked_at: number;
  created_at: string;
  updated_at: string;
}

const PUBLIC_COLUMNS =
  'id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at';

function toPublicConnection(row: GowaConnectionRow): GowaConnection {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    username: row.username,
    has_password: row.password_enc !== '',
    has_webhook_secret: row.webhook_secret_enc !== '',
    enabled: row.enabled === 1,
    status: row.status as GowaConnectionStatus,
    last_error: row.last_error,
    last_checked_at: row.last_checked_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Decrypt a stored secret; when the stored value is legacy plaintext,
 * rewrite it encrypted in place (same upgrade as
 * config-repo.ts:47-50). Must be called with the row id + column so the
 * rewrite targets the right cell.
 */
function readAndUpgradeSecretColumn(id: string, column: 'password_enc' | 'webhook_secret_enc', stored: string): string {
  if (!stored) return '';
  try {
    const decoded = decryptSettingSecret(stored);
    if (decoded.wasPlaintext && decoded.value) {
      db.prepare(`UPDATE gowa_connections SET ${column} = ? WHERE id = ?`).run(
        encryptSettingSecret(decoded.value),
        id,
      );
    }
    return decoded.value;
  } catch (err) {
    console.error('[gateway-registry] failed to decrypt connection secret', err);
    return '';
  }
}

function toCredentialsConnection(row: GowaConnectionRow): GowaConnectionWithCredentials {
  return {
    ...toPublicConnection(row),
    password: readAndUpgradeSecretColumn(row.id, 'password_enc', row.password_enc),
    webhook_secret: readAndUpgradeSecretColumn(
      row.id,
      'webhook_secret_enc',
      row.webhook_secret_enc,
    ),
  };
}

export function listGowaConnections(): GowaConnection[] {
  return queryAll<GowaConnectionRow>(
    `SELECT ${PUBLIC_COLUMNS} FROM gowa_connections ORDER BY name COLLATE NOCASE ASC, id ASC`,
  ).map(toPublicConnection);
}

/**
 * Stage 6 (F2): the earliest-created connection — the same "first
 * connection" the phase-2 migration stamped pre-existing rows with.
 * Bare device ids typed into user allow-lists are stamped with it at
 * write time (auth-repo), so a single-gateway deployment keeps working
 * exactly as before while multi-gateway grants stay exact pairs.
 */
export function getFirstGowaConnection(): GowaConnection | null {
  const row = queryOne<GowaConnectionRow>(
    `SELECT ${PUBLIC_COLUMNS} FROM gowa_connections ORDER BY created_at ASC, id ASC LIMIT 1`,
  );
  return row ? toPublicConnection(row) : null;
}

export function getGowaConnection(id: string): GowaConnection | null {
  const row = queryOne<GowaConnectionRow>(
    `SELECT ${PUBLIC_COLUMNS} FROM gowa_connections WHERE id = ?`,
    id,
  );
  return row ? toPublicConnection(row) : null;
}

/** Server-side only — never return its result from an HTTP route. */
export function getGowaConnectionWithCredentials(id: string): GowaConnectionWithCredentials | null {
  const row = queryOne<GowaConnectionRow>(
    `SELECT ${PUBLIC_COLUMNS} FROM gowa_connections WHERE id = ?`,
    id,
  );
  return row ? toCredentialsConnection(row) : null;
}

export function getConnectionByName(name: string): GowaConnection | null {
  const row = queryOne<GowaConnectionRow>(
    `SELECT ${PUBLIC_COLUMNS} FROM gowa_connections WHERE name = ? COLLATE NOCASE`,
    name.trim(),
  );
  return row ? toPublicConnection(row) : null;
}

/**
 * First ENABLED connection in insertion order (same order
 * `getGowaConfig()` uses for its legacy read-through). Null when no
 * enabled connection exists — callers fall back to the legacy config.
 */
export function getFirstEnabledConnectionId(): string | null {
  const row = queryOne<{id: string}>(
    'SELECT id FROM gowa_connections WHERE enabled = 1 ORDER BY rowid ASC LIMIT 1',
  );
  return row?.id ?? null;
}

function assertNameAvailable(name: string, exceptId?: string): void {
  const existing = getConnectionByName(name);
  if (existing && existing.id !== exceptId) {
    throw new GowaError(400, 'CONNECTION_NAME_TAKEN', `اسم الاتصال «${name.trim()}» مستخدم بالفعل`);
  }
}

/** Default display name for a connection: the URL hostname, or the Arabic fallback. */
export function defaultConnectionNameForUrl(rawUrl: string): string {
  try {
    const hostname = new URL(rawUrl.trim()).hostname;
    if (hostname) return hostname;
  } catch {
    // Fall through to the fallback name.
  }
  return 'الخادم الرئيسي';
}

export function createGowaConnection(input: CreateGowaConnectionInput): GowaConnection {
  const name = input.name.trim();
  const url = input.url.trim().replace(/\/+$/, '');
  if (!name) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'اسم الاتصال مطلوب');
  }
  if (!url) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'عنوان خادم gowa مطلوب');
  }
  assertNameAvailable(name);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const username = (input.username ?? '').trim();
  const passwordEnc = input.password ? encryptSettingSecret(input.password) : '';
  const webhookSecretEnc = input.webhook_secret
    ? encryptSettingSecret(input.webhook_secret)
    : '';
  const enabled = input.enabled === undefined ? 1 : input.enabled ? 1 : 0;
  try {
    db.prepare(
      `INSERT INTO gowa_connections
         (id, name, url, username, password_enc, webhook_secret_enc, enabled, status, last_error, last_checked_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', '', 0, ?, ?)`,
    ).run(id, name, url, username, passwordEnc, webhookSecretEnc, enabled, now, now);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new GowaError(400, 'CONNECTION_NAME_TAKEN', `اسم الاتصال «${name}» مستخدم بالفعل`);
    }
    throw err;
  }
  console.log(`[gateway-registry] create id=${id} name=${name}`);
  const created = getGowaConnection(id);
  if (!created) throw new Error('Failed to load newly created connection');
  return created;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as {code?: unknown}).code === 'ERR_SQLITE_ERROR' &&
    /UNIQUE constraint failed/i.test(err instanceof Error ? err.message : '')
  );
}

export function updateGowaConnection(
  id: string,
  patch: UpdateGowaConnectionPatch,
): GowaConnection | null {
  const existing = queryOne<GowaConnectionRow>(
    `SELECT ${PUBLIC_COLUMNS} FROM gowa_connections WHERE id = ?`,
    id,
  );
  if (!existing) return null;

  const sets: string[] = [];
  const params: Array<string | number> = [];
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) {
      throw new GowaError(400, 'VALIDATION_ERROR', 'اسم الاتصال مطلوب');
    }
    assertNameAvailable(name, id);
    sets.push('name = ?');
    params.push(name);
  }
  if (patch.url !== undefined) {
    const url = patch.url.trim().replace(/\/+$/, '');
    if (!url) {
      throw new GowaError(400, 'VALIDATION_ERROR', 'عنوان خادم gowa مطلوب');
    }
    sets.push('url = ?');
    params.push(url);
  }
  if (patch.username !== undefined) {
    sets.push('username = ?');
    params.push(patch.username.trim());
  }
  if (patch.password !== undefined) {
    sets.push('password_enc = ?');
    params.push(patch.password ? encryptSettingSecret(patch.password) : '');
  }
  if (patch.webhook_secret !== undefined) {
    sets.push('webhook_secret_enc = ?');
    params.push(patch.webhook_secret ? encryptSettingSecret(patch.webhook_secret) : '');
  }
  // NOTE: `enabled` is deliberately NOT handled here — enable/disable goes
  // through setGowaConnectionEnabled, which also writes the lifecycle
  // status ('disabled' on disable, 'unknown' on re-enable). The route
  // splits the patch accordingly.
  if (sets.length === 0) {
    return toPublicConnection(existing);
  }
  sets.push("updated_at = ?");
  params.push(new Date().toISOString());
  try {
    db.prepare(`UPDATE gowa_connections SET ${sets.join(', ')} WHERE id = ?`).run(
      ...params,
      id,
    );
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new GowaError(400, 'CONNECTION_NAME_TAKEN', 'اسم الاتصال مستخدم بالفعل');
    }
    throw err;
  }
  console.log(`[gateway-registry] update id=${id} name=${patch.name ?? existing.name}`);
  return getGowaConnection(id);
}

/**
 * The only writer of the lifecycle status columns besides the status
 * setter below. Disabling writes status='disabled'; re-enabling writes
 * status='unknown' — the connection only becomes 'connected' again after
 * a later successful probe or reconciliation (specs/registry.md).
 */
export function setGowaConnectionEnabled(id: string, enabled: boolean): GowaConnection | null {
  const existing = getGowaConnection(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE gowa_connections
     SET enabled = ?, status = ?, last_checked_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(enabled ? 1 : 0, enabled ? 'unknown' : 'disabled', Date.now(), now, id);
  console.log(
    `[gateway-registry] ${enabled ? 'enable' : 'disable'} id=${id} name=${existing.name}`,
  );
  return getGowaConnection(id);
}

/** The only writer of status/last_error/last_checked_at (specs/registry.md). */
export function setGowaConnectionStatus(
  id: string,
  status: GowaConnectionStatus,
  error = '',
): GowaConnection | null {
  const existing = getGowaConnection(id);
  if (!existing) return null;
  db.prepare(
    `UPDATE gowa_connections
     SET status = ?, last_error = ?, last_checked_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(status, error, Date.now(), new Date().toISOString(), id);
  return getGowaConnection(id);
}

/**
 * Local cleanup for one deleted device (specs/registry.md, task 2.6):
 * the scoped alias key plus the three rows that make a device "known"
 * (user_device_access, chat_assignments, chat_sync_state) for this
 * (connection_id, device_id). Every other row (messages, notes, ratings,
 * lifecycle events, ...) is deliberately KEPT: re-adding the same device
 * on the same connection revives its history. The kept orphans are
 * purged only when the whole connection is deleted (purgeConnectionRows).
 */
export function deleteDeviceLocalRows(
  connectionId: string,
  deviceId: string,
): {aliasRemoved: boolean; accessRows: number; assignmentRows: number; syncRows: number} {
  const cleanDevice = deviceId.trim();
  if (!cleanDevice) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'معرّف الجهاز مطلوب');
  }
  return withImmediateTransaction(() => {
    const aliases = getAccountAliases();
    const key = connectionId ? `${connectionId}::${cleanDevice}` : cleanDevice;
    const aliasRemoved = key in aliases;
    if (aliasRemoved) {
      delete aliases[key];
      setSetting('account_aliases', JSON.stringify(aliases));
    }
    const accessRows = Number(
      db
        .prepare('DELETE FROM user_device_access WHERE connection_id = ? AND device_id = ?')
        .run(connectionId, cleanDevice).changes,
    );
    const assignmentRows = Number(
      db
        .prepare('DELETE FROM chat_assignments WHERE connection_id = ? AND device_id = ?')
        .run(connectionId, cleanDevice).changes,
    );
    const syncRows = Number(
      db
        .prepare('DELETE FROM chat_sync_state WHERE connection_id = ? AND device_id = ?')
        .run(connectionId, cleanDevice).changes,
    );
    return {aliasRemoved, accessRows, assignmentRows, syncRows};
  });
}

/**
 * Purge every orphan row of one connection from the 21 device tables,
 * plus its scoped alias keys. Called by deleteGowaConnection after the
 * CONNECTION_HAS_DEVICES gate passed — at that point the only rows left
 * are orphans (history kept deliberately at device-delete time).
 */
export function purgeConnectionRows(connectionId: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const {table} of DEVICE_TABLES) {
    counts[table] = Number(
      db.prepare(`DELETE FROM ${table} WHERE connection_id = ?`).run(connectionId).changes,
    );
  }
  const aliases = getAccountAliases();
  const prefix = `${connectionId}::`;
  let aliasRemoved = 0;
  for (const key of Object.keys(aliases)) {
    if (key.startsWith(prefix)) {
      delete aliases[key];
      aliasRemoved += 1;
    }
  }
  if (aliasRemoved > 0) {
    setSetting('account_aliases', JSON.stringify(aliases));
  }
  counts.account_aliases = aliasRemoved;
  return counts;
}

/**
 * Delete a connection row and purge all its orphan device rows, in one
 * transaction. The caller (route) must have passed the
 * CONNECTION_HAS_DEVICES gate first. Returns false when the id is
 * unknown. A deleted connection_id is never reused (UUIDs are generated
 * once, server-side).
 */
export function deleteGowaConnection(id: string): boolean {
  const existing = getGowaConnection(id);
  if (!existing) return false;
  withImmediateTransaction(() => {
    purgeConnectionRows(id);
    db.prepare('DELETE FROM gowa_connections WHERE id = ?').run(id);
  });
  console.log(`[gateway-registry] delete id=${id} name=${existing.name}`);
  return true;
}

/** Migration marker helpers (specs/migration.md). */
export function getMigrationMarker(): string | null {
  return getSetting('multi_gateway_migrated_v1');
}
