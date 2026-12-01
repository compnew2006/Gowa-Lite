/**
 * GOWA config resolution (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import {getGowaConfig, getGowaConnectionWithCredentials, type GowaConfig} from '../db.ts';
import {GowaError} from '../errors.ts';
import {validateGowaUrl} from './url-validation.ts';

/**
 * @deprecated Single-gateway compatibility only — new code routes by
 * connection id (resolveConnectionConfig) and passes `connectionId` to
 * gowaFetch/gowaFetchRaw/gowaFetchBinary. Kept for the probe/migration
 * paths, which use candidate values directly, and as the read behind
 * the transitional connection id '' (see resolveConnectionConfig).
 */
export function resolveSafeGowaConfig(override?: Partial<GowaConfig>): GowaConfig {
  const base = getGowaConfig();
  const merged: GowaConfig = {
    url: override?.url !== undefined ? override.url.trim().replace(/\/+$/, '') : base.url,
    username: override?.username !== undefined ? override.username.trim() : base.username,
    password: override?.password !== undefined ? override.password : base.password,
  };
  if (!merged.url) {
    throw new GowaError(503, 'GOWA_NOT_CONFIGURED', 'لم يتم إعداد عنوان خادم gowa بعد');
  }
  merged.url = validateGowaUrl(merged.url);
  return merged;
}

/**
 * Phase 3 (multi-gateway) — resolve one named connection to the
 * config a gateway call runs with: read the row, decrypt the
 * password server-side, validate the URL. Pure registry read — no
 * network request, so a disabled connection fails before any fetch.
 *
 * - Unknown id → 404 CONNECTION_NOT_FOUND.
 * - Disabled connection → 503 CONNECTION_DISABLED.
 * - '' (the transitional id, TRANSITIONAL_CONNECTION_ID) → the legacy
 *   single-gateway config (`getGowaConfig()`: legacy keys, else the
 *   first enabled registry connection, else env bootstrap values).
 *   '' is never a real registry id (UUIDs), so it cannot collide with
 *   a row; it is the pre-migration single gateway by definition.
 *   Phase 5, task 5.6 (A8): this '' branch is part of the isolated
 *   legacy path — drop date and rule live on TRANSITIONAL_CONNECTION_ID
 *   in `shared/gateway-identity.ts`; do not add new '' branches.
 * Errors carry `connectionId` (see GowaError) for server-side logging;
 * handleRouteError never serializes it to HTTP responses.
 */
export function resolveConnectionConfig(connectionId: string): GowaConfig {
  const clean = connectionId.trim();
  if (!clean) {
    const legacy = getGowaConfig();
    if (!legacy.url) {
      throw new GowaError(503, 'GOWA_NOT_CONFIGURED', 'لم يتم إعداد عنوان خادم gowa بعد');
    }
    return {...legacy, url: validateGowaUrl(legacy.url)};
  }
  const conn = getGowaConnectionWithCredentials(clean);
  if (!conn) {
    throw new GowaError(404, 'CONNECTION_NOT_FOUND', `الاتصال ${clean} غير موجود`, undefined, clean);
  }
  if (!conn.enabled) {
    throw new GowaError(503, 'CONNECTION_DISABLED', `الاتصال «${conn.name}» معطّل`, undefined, clean);
  }
  if (!conn.url) {
    throw new GowaError(503, 'GOWA_NOT_CONFIGURED', 'لم يتم إعداد عنوان خادم gowa بعد', undefined, clean);
  }
  return {
    url: validateGowaUrl(conn.url),
    username: conn.username,
    password: conn.password,
  };
}

export interface FetchConfigOptions {
  configOverride?: Partial<GowaConfig>;
  connectionId?: string;
}

/**
 * Which config one fetch runs with. Precedence: an explicit named
 * `connectionId` wins (the auditable route); a raw `configOverride`
 * is used only without one (probe/migration candidate values); with
 * neither, the legacy global read applies (probe/migration only —
 * every production call site passes a connection by phase 3).
 */
export function resolveFetchConfig(
  options?: FetchConfigOptions,
): {config: GowaConfig; connectionId?: string} {
  const connectionId = options?.connectionId?.trim();
  if (connectionId) {
    return {config: resolveConnectionConfig(connectionId), connectionId};
  }
  if (options?.configOverride !== undefined) {
    return {config: resolveSafeGowaConfig(options.configOverride)};
  }
  return {config: resolveSafeGowaConfig()};
}

/** Stamp the routed connection on an error that does not carry one yet. */
export function stampConnectionId(err: unknown, connectionId?: string): unknown {
  if (connectionId && err instanceof GowaError && err.connectionId === undefined) {
    err.connectionId = connectionId;
  }
  return err;
}
