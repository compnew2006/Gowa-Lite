import {db, queryAll, queryOne} from './connection.ts';
import {decryptSettingSecret, encryptSettingSecret} from './crypto.ts';
import {REMOTE_REACTION_GRACE_MS} from './messages-repo.ts';

export interface GowaConfig {
  url: string;
  username: string;
  password: string;
}

export function getSetting(key: string): string | null {
  const row = queryOne<{value: string}>('SELECT value FROM settings WHERE key = ?', key);
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(key, value);
}

export function deleteSetting(key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

/**
 * Review re-check 1 — migrate one legacy device-scoped settings key to
 * its owning (connection, device) pairs. The legacy value is copied to
 * every owner pair that has no pair value yet, then the legacy key is
 * deleted so a later pair never inherits another pair's edits. Returns
 * false (and writes nothing) when no legacy key exists. Owners are
 * resolved by the caller: the connections owning the feature's rows,
 * else the first enabled connection.
 */
export function migrateLegacySettingToPairs(
  legacyKey: string,
  pairKeyFor: (connectionId: string) => string,
  ownerConnectionIds: string[],
): boolean {
  const value = getSetting(legacyKey);
  if (value === null) return false;
  // No real owner yet (no rating rows, no accessed pair, no enabled
  // connection): keep the legacy key — deleting it now would LOSE the
  // setting before any pair could inherit it. The next lazy migration,
  // once an owner exists, copies it then.
  const owners = ownerConnectionIds.filter(Boolean);
  if (owners.length === 0) return false;
  for (const connectionId of owners) {
    const pairKey = pairKeyFor(connectionId);
    if (getSetting(pairKey) === null) setSetting(pairKey, value);
  }
  deleteSetting(legacyKey);
  return true;
}

export function deleteCachedAvatars(deviceId: string, jid?: string, connectionId = ''): void {
  if (jid === undefined) {
    db.prepare('DELETE FROM contact_avatars WHERE connection_id = ? AND device_id = ?').run(connectionId, deviceId);
  } else {
    db.prepare('DELETE FROM contact_avatars WHERE connection_id = ? AND device_id = ? AND jid = ?').run(connectionId, deviceId, jid);
  }
}

/**
 * @deprecated Single-gateway compatibility only. Since the multi-gateway
 * migration (phase 2) the gateway lives in the `gowa_connections`
 * registry (server/db/gateway-registry-repo.ts); new code must use the
 * registry. Kept working for the migration itself and for legacy
 * callers; the stored `gowa_*` keys are deleted by the migration.
 *
 * Read-through (kept working via the first connection): with no legacy
 * `gowa_*` keys left, the first ENABLED registry connection (insertion
 * order) is returned; only when no connection exists at all does the
 * environment fallback apply (bootstrap-only). Without this, deleting
 * the legacy keys at migration would break every gowaFetch caller
 * until per-connection routing lands in phase 3.
 */
export function getGowaConfig(): GowaConfig {
  const storedUrl = getSetting('gowa_url');
  const storedUsername = getSetting('gowa_username');
  const storedPassword = getSetting('gowa_password');
  if (storedUrl !== null || storedUsername !== null || storedPassword !== null) {
    // Legacy path — exact old semantics (incl. the plaintext upgrade):
    // any legacy key present means the single-gateway config wins.
    const url = (storedUrl ?? process.env.GOWA_URL ?? '').trim().replace(/\/+$/, '');
    const username = (storedUsername ?? process.env.GOWA_USERNAME ?? '').trim();
    let password = process.env.GOWA_PASSWORD ?? '';
    if (storedPassword !== null) {
      try {
        const decoded = decryptSettingSecret(storedPassword);
        password = decoded.value;
        if (decoded.wasPlaintext && decoded.value) {
          setSetting('gowa_password', encryptSettingSecret(decoded.value));
        }
      } catch (err) {
        console.error('[db] failed to decrypt gowa_password setting', err);
        password = '';
      }
    }
    return {url, username, password};
  }
  const first = getFirstEnabledConnectionRow();
  if (first) {
    let password = '';
    if (first.password_enc) {
      try {
        const decoded = decryptSettingSecret(first.password_enc);
        password = decoded.value;
        if (decoded.wasPlaintext && decoded.value) {
          db.prepare('UPDATE gowa_connections SET password_enc = ? WHERE id = ?').run(
            encryptSettingSecret(decoded.value),
            first.id,
          );
        }
      } catch (err) {
        console.error('[db] failed to decrypt connection password', err);
        password = '';
      }
    }
    return {url: first.url, username: first.username, password};
  }
  // No legacy keys and no connections yet: bootstrap-only env fallback.
  return {
    url: (process.env.GOWA_URL ?? '').trim().replace(/\/+$/, ''),
    username: (process.env.GOWA_USERNAME ?? '').trim(),
    password: process.env.GOWA_PASSWORD ?? '',
  };
}

interface FirstConnectionRow {
  id: string;
  url: string;
  username: string;
  password_enc: string;
}

/**
 * First ENABLED registry connection in insertion order, read directly
 * (not via gateway-registry-repo.ts — that module imports this file,
 * so importing it here would be a cycle).
 */
function getFirstEnabledConnectionRow(): FirstConnectionRow | null {
  try {
    return (
      queryOne<FirstConnectionRow>(
        'SELECT id, url, username, password_enc FROM gowa_connections WHERE enabled = 1 ORDER BY rowid ASC LIMIT 1',
      ) ?? null
    );
  } catch {
    // The registry table does not exist yet on a very old DB.
    return null;
  }
}

/**
 * @deprecated Single-gateway compatibility only — see getGowaConfig.
 * New code must create connections through the gateway registry
 * (createGowaConnection). The migration deletes the stored keys.
 *
 * Write-through: when a registry connection exists, the first ENABLED
 * connection is updated in place so the old single-gateway settings
 * route keeps working after the migration; with no connections yet
 * (pre-migration / tests) the legacy `gowa_*` keys are written.
 */
export function setGowaConfig(config: {url: string; username: string; password?: string}): void {
  const first = getFirstEnabledConnectionRow();
  if (first) {
    const url = config.url.trim().replace(/\/+$/, '');
    const username = config.username.trim();
    if (config.password !== undefined) {
      db.prepare(
        'UPDATE gowa_connections SET url = ?, username = ?, password_enc = ?, updated_at = ? WHERE id = ?',
      ).run(
        url,
        username,
        config.password ? encryptSettingSecret(config.password) : '',
        new Date().toISOString(),
        first.id,
      );
    } else {
      db.prepare(
        'UPDATE gowa_connections SET url = ?, username = ?, updated_at = ? WHERE id = ?',
      ).run(url, username, new Date().toISOString(), first.id);
    }
    return;
  }
  setSetting('gowa_url', config.url.trim().replace(/\/+$/, ''));
  setSetting('gowa_username', config.username.trim());
  if (config.password !== undefined) {
    setSetting('gowa_password', config.password ? encryptSettingSecret(config.password) : '');
  }
}

export function getAccountAliases(): Record<string, string> {
  const raw = getSetting('account_aliases');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function setAccountAlias(
  deviceId: string,
  alias: string,
  connectionId = '',
): Record<string, string> {
  const current = getAccountAliases();
  const clean = alias.trim();
  // Phase 1 (multi-gateway): alias keys are composite
  // `connectionId::deviceId` once a connection is given; the bare key is
  // kept only for legacy callers that pass no connection (transitional
  // value '' — see ARCH-PHASES.md). The migration (phase 2) rewrites
  // bare keys with the first-connection prefix.
  const key = connectionId ? `${connectionId}::${deviceId}` : deviceId;
  if (clean) {
    current[key] = clean;
  } else {
    delete current[key];
  }
  setSetting('account_aliases', JSON.stringify(current));
  return current;
}

/**
 * Phase 1 (multi-gateway): alias lookup for one (connection, device).
 * Prefers the composite key, then falls back to the legacy bare key so
 * pre-migration aliases keep resolving until phase 2 rewrites them.
 */
export function getAccountAlias(deviceId: string, connectionId = ''): string {
  const aliases = getAccountAliases();
  if (connectionId) {
    const scoped = aliases[`${connectionId}::${deviceId}`];
    if (scoped) return scoped;
  }
  return aliases[deviceId] ?? '';
}

export interface KnownDevicePair {
  connectionId: string;
  deviceId: string;
}

function parseAliasKey(key: string): KnownDevicePair | null {
  const clean = key.trim();
  if (!clean) return null;
  const sep = clean.indexOf('::');
  if (sep === -1) return {connectionId: '', deviceId: clean};
  return {connectionId: clean.slice(0, sep), deviceId: clean.slice(sep + 2)};
}

/**
 * Phase 1 (multi-gateway): known devices as (connection_id, device_id)
 * pairs instead of bare ids. A bare legacy key / a row written before the
 * migration carries the transitional connection id ''.
 */
export function listKnownDeviceIds(): KnownDevicePair[] {
  const seen = new Map<string, KnownDevicePair>();
  const add = (pair: KnownDevicePair | null) => {
    if (!pair || !pair.deviceId) return;
    seen.set(`${pair.connectionId}::${pair.deviceId}`, pair);
  };
  for (const key of Object.keys(getAccountAliases())) {
    add(parseAliasKey(key));
  }
  const rows = queryAll<{connection_id: string; device_id: string}>(
    `SELECT DISTINCT connection_id, device_id FROM user_device_access
     UNION
     SELECT DISTINCT connection_id, device_id FROM chat_assignments
     UNION
     SELECT DISTINCT connection_id, device_id FROM chat_sync_state`,
  );
  for (const row of rows) {
    add({connectionId: row.connection_id ?? '', deviceId: row.device_id?.trim() ?? ''});
  }
  return Array.from(seen.values()).sort(
    (a, b) =>
      a.connectionId.localeCompare(b.connectionId) || a.deviceId.localeCompare(b.deviceId),
  );
}

export interface CachedAvatarRow {
  device_id: string;
  jid: string;
  avatar_url: string;
  image_blob: Uint8Array | null;
  content_type: string;
  status: 'ok' | 'none';
  updated_at: number;
}

export function getCachedAvatar(deviceId: string, jid: string, connectionId = ''): CachedAvatarRow | null {
  return (
    queryOne<CachedAvatarRow>(
      'SELECT device_id, jid, avatar_url, image_blob, content_type, status, updated_at FROM contact_avatars WHERE connection_id = ? AND device_id = ? AND jid = ?',
      connectionId,
      deviceId,
      jid,
    ) ?? null
  );
}

export function upsertCachedAvatar(entry: {
  deviceId: string;
  jid: string;
  avatarUrl: string;
  imageBlob: Buffer | null;
  contentType: string;
  status: 'ok' | 'none';
  connectionId?: string;
}): void {
  db.prepare(
    `INSERT INTO contact_avatars (connection_id, device_id, jid, avatar_url, image_blob, content_type, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(connection_id, device_id, jid) DO UPDATE SET
       avatar_url = excluded.avatar_url,
       image_blob = excluded.image_blob,
       content_type = excluded.content_type,
       status = excluded.status,
       updated_at = excluded.updated_at`,
  ).run(
    entry.connectionId ?? '',
    entry.deviceId,
    entry.jid,
    entry.avatarUrl,
    entry.imageBlob,
    entry.contentType,
    entry.status,
    Date.now(),
  );
}

const DEFAULT_AVATAR_RETENTION_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

export function cleanupExpiredRecords(options?: {
  nowMs?: number;
  avatarMaxAgeMs?: number;
}): {deletedSessions: number; deletedAvatars: number} {
  const nowMs = options?.nowMs ?? Date.now();
  const avatarMaxAgeMs = options?.avatarMaxAgeMs ?? DEFAULT_AVATAR_RETENTION_MS;
  db.prepare('DELETE FROM message_reaction_changes WHERE is_from_me = 0 AND received_at < ?')
    .run(nowMs - REMOTE_REACTION_GRACE_MS);
  const expiredSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowMs);
  const staleAvatars = db
    .prepare('DELETE FROM contact_avatars WHERE updated_at < ?')
    .run(nowMs - avatarMaxAgeMs);

  return {
    deletedSessions: Number(expiredSessions.changes),
    deletedAvatars: Number(staleAvatars.changes),
  };
}
