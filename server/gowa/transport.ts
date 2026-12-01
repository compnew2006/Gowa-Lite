/**
 * GOWA fetch transport (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import {GowaError, logGowaErrorOnce} from '../errors.ts';
import {type GowaConfig} from '../db.ts';
import {buildAuthHeader} from './auth.ts';
import {resolveFetchConfig, stampConnectionId} from './config.ts';
import {type GowaEnvelope} from './types.ts';

const MAX_GOWA_JSON_BYTES = 16 * 1024 * 1024;
const MAX_GOWA_ASSET_BYTES = 64 * 1024 * 1024;

async function fetchGowaResponse(
  url: URL, init: RequestInit, timeoutMs: number, maxBytes: number, readErrorBody: boolean,
): Promise<{response: Response; buffer: Buffer}> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(url, {...init, signal});
    const body = response.body;
    if (!body || (!response.ok && !readErrorBody)) {
      if (body) void body.cancel().catch(() => {});
      return {response, buffer: Buffer.alloc(0)};
    }

    const tooLarge = () => new GowaError(502, 'GOWA_RESPONSE_TOO_LARGE', 'استجابة خادم gowa تتجاوز الحجم المسموح به');
    if (Number(response.headers.get('content-length')) > maxBytes) {
      void body.cancel().catch(() => {});
      throw tooLarge();
    }

    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          void reader.cancel().catch(() => {});
          throw tooLarge();
        }
        chunks.push(value);
      }
      return {response, buffer: Buffer.concat(chunks, bytes)};
    } finally {
      reader.releaseLock();
    }
  } catch (err) {
    if (err instanceof GowaError) throw err;
    // Review fix 2 — the timeout signal is the flag, not the message:
    // an aborted fetch (AbortSignal.timeout) is a timeout, a refused
    // connection is not.
    throw new GowaError(502, 'GOWA_UNREACHABLE', signal.aborted
      ? 'انتهت مهلة الاتصال بخادم gowa'
      : 'تعذر الوصول إلى خادم gowa', undefined, undefined, signal.aborted);
  }
}

async function gowaFetchWithConfig<T>(
  routePath: string,
  config: GowaConfig,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    deviceId?: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    formData?: FormData;
    timeoutMs?: number;
  },
): Promise<T> {
  const url = new URL(`${config.url}${routePath.startsWith('/') ? routePath : `/${routePath}`}`);
  if (options?.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const authHeader = buildAuthHeader(config);
  if (authHeader) {
    headers.Authorization = authHeader;
  }
  if (options?.deviceId) {
    headers['X-Device-Id'] = encodeURIComponent(options.deviceId);
  }
  let body: BodyInit | undefined;
  if (options?.formData !== undefined) {
    body = options.formData;
  } else if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const {response, buffer} = await fetchGowaResponse(url, {method: options?.method ?? 'GET', headers, body},
    options?.timeoutMs ?? 15_000, MAX_GOWA_JSON_BYTES, true);
  const text = buffer.toString('utf8');
  let parsed: (Partial<GowaEnvelope<T>> & {title?: unknown; detail?: unknown}) | null = null;
  try {
    parsed = text
      ? (JSON.parse(text) as Partial<GowaEnvelope<T>> & {title?: unknown; detail?: unknown})
      : null;
  } catch {
    parsed = null;
  }

  if (response.status === 401) {
    throw new GowaError(
      502,
      parsed?.code || 'GOWA_UNAUTHORIZED',
      parsed?.message || 'بيانات دخول خادم gowa غير صحيحة',
    );
  }

  if (
    response.status === 504 ||
    (response.status >= 520 && response.status <= 524)
  ) {
    const cfReason =
      response.status === 522 || response.status === 524
        ? `تعذر اتصال Cloudflare بالخادم الأصلي لـ gowa (رمز ${response.status} — انتهت مهلة الاتصال بالخادم، تأكد من تشغيل خدمة gowa أو النفق)`
        : `تعذر الوصول إلى الخادم الأصلي لـ gowa عبر الوسيط (رمز ${response.status})`;
    // Review fix 2 — every 504/520–524 is a timeout (timedOut: true),
    // including a bare 504 whose message carries no timeout phrase.
    // The code stays GOWA_UNREACHABLE: existing callers and tests match
    // on it, and the flag is what distinguishes timeout from refusal.
    throw new GowaError(502, 'GOWA_UNREACHABLE', cfReason, undefined, undefined, true);
  }

  if (!response.ok) {
    const fallbackDetail =
      typeof parsed?.title === 'string'
        ? parsed.title
        : typeof parsed?.detail === 'string'
          ? parsed.detail
          : `استجاب خادم gowa برمز خطأ ${response.status}`;
    throw new GowaError(
      response.status >= 400 && response.status < 500 ? response.status : 502,
      parsed?.code || 'GOWA_HTTP_ERROR',
      parsed?.message || fallbackDetail,
    );
  }

  if (!parsed || typeof parsed.code !== 'string') {
    throw new GowaError(
      502,
      'NOT_GOWA_SERVER',
      'الخادم المستهدف لم يُرجع استجابة متوافقة مع عقد gowa',
    );
  }

  return parsed.results as T;
}

/**
 * Phase 3 (multi-gateway): `connectionId` routes the call to one named
 * connection (resolved via resolveConnectionConfig); `configOverride`
 * keeps the raw candidate-values form for the probe/migration paths.
 * When both are given, the named connection wins. Errors thrown here
 * carry `connectionId` when the call was routed to one.
 */
export async function gowaFetch<T>(
  routePath: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    deviceId?: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    formData?: FormData;
    configOverride?: Partial<GowaConfig>;
    connectionId?: string;
    timeoutMs?: number;
  },
): Promise<T> {
  let resolved: {config: GowaConfig; connectionId?: string};
  try {
    resolved = resolveFetchConfig(options);
  } catch (err) {
    // Task 4.3 (R7): routing/config failures never reach the fetch below —
    // log them here, once, with the same context.
    const stamped = stampConnectionId(err, options?.connectionId?.trim() || undefined);
    logGowaErrorOnce(stamped, {route: routePath, deviceId: options?.deviceId, connectionId: options?.connectionId?.trim() || undefined});
    throw stamped;
  }
  try {
    return await gowaFetchWithConfig<T>(routePath, resolved.config, options);
  } catch (err) {
    // Task 4.3 (R7): log the failure once, here, where the route, the
    // device and the connection are all known — handleRouteError skips
    // it later (logGowaErrorOnce marks the error object).
    const stamped = stampConnectionId(err, resolved.connectionId);
    logGowaErrorOnce(stamped, {
      route: routePath,
      deviceId: options?.deviceId,
      connectionId: resolved.connectionId,
    });
    throw stamped;
  }
}

async function gowaFetchRawWithConfig(
  routePath: string,
  config: GowaConfig,
  options?: {
    deviceId?: string;
    query?: Record<string, string | number | boolean | undefined>;
    timeoutMs?: number;
  },
): Promise<{contentType: string; buffer: Buffer; filename?: string}> {
  const url = new URL(`${config.url}${routePath.startsWith('/') ? routePath : `/${routePath}`}`);
  if (options?.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }

  const headers: Record<string, string> = {};
  const authHeader = buildAuthHeader(config);
  if (authHeader) headers.Authorization = authHeader;
  if (options?.deviceId) {
    headers['X-Device-Id'] = encodeURIComponent(options.deviceId);
  }

  const {response, buffer} = await fetchGowaResponse(url, {headers, redirect: 'error'}, options?.timeoutMs ?? 15_000,
    MAX_GOWA_ASSET_BYTES, false);

  if (!response.ok) {
    throw new GowaError(
      response.status >= 400 && response.status < 500 ? response.status : 502,
      'GOWA_HTTP_ERROR',
      `استجاب خادم gowa برمز خطأ ${response.status}`,
    );
  }

  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    buffer,
    filename: pathFromUrl(url.pathname),
  };
}

/**
 * Phase 3 (multi-gateway): same routing options as gowaFetch —
 * `connectionId` (named connection wins) or raw `configOverride`.
 */
export async function gowaFetchRaw(
  routePath: string,
  options?: {
    deviceId?: string;
    query?: Record<string, string | number | boolean | undefined>;
    configOverride?: Partial<GowaConfig>;
    connectionId?: string;
    timeoutMs?: number;
  },
): Promise<{contentType: string; buffer: Buffer; filename?: string}> {
  let resolved: {config: GowaConfig; connectionId?: string};
  try {
    resolved = resolveFetchConfig(options);
  } catch (err) {
    const stamped = stampConnectionId(err, options?.connectionId?.trim() || undefined);
    logGowaErrorOnce(stamped, {route: routePath, deviceId: options?.deviceId, connectionId: options?.connectionId?.trim() || undefined});
    throw stamped;
  }
  try {
    return await gowaFetchRawWithConfig(routePath, resolved.config, options);
  } catch (err) {
    // Task 4.3 (R7): same once-only boundary log as gowaFetch.
    const stamped = stampConnectionId(err, resolved.connectionId);
    logGowaErrorOnce(stamped, {
      route: routePath,
      deviceId: options?.deviceId,
      connectionId: resolved.connectionId,
    });
    throw stamped;
  }
}

async function gowaFetchBinaryWithConfig(
  relativeOrAppPath: string,
  config: GowaConfig,
  options?: {deviceId?: string},
): Promise<{contentType: string; buffer: Buffer; filename?: string}> {
  const raw = relativeOrAppPath.trim();
  if (!raw) {
    throw new GowaError(400, 'INVALID_ASSET_PATH', 'مسار الملف فارغ');
  }
  const baseUrl = new URL(config.url);
  let targetUrl: URL;
  if (/^https?:\/\//i.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new GowaError(400, 'INVALID_ASSET_PATH', 'رابط الملف غير صالح');
    }
    if (parsed.origin !== baseUrl.origin) {
      throw new GowaError(400, 'INVALID_ASSET_PATH', 'مسار الملف خارج نطاق خادم gowa');
    }
    targetUrl = parsed;
  } else {
    if (raw.startsWith('//') || raw.includes('..')) {
      throw new GowaError(400, 'INVALID_ASSET_PATH', 'مسار الملف غير صالح');
    }
    const normalized = raw.startsWith('/') ? raw : `/${raw}`;
    targetUrl = new URL(normalized, baseUrl);
    if (targetUrl.origin !== baseUrl.origin) {
      throw new GowaError(400, 'INVALID_ASSET_PATH', 'مسار الملف خارج نطاق خادم gowa');
    }
  }

  const headers: Record<string, string> = {};
  const authHeader = buildAuthHeader(config);
  if (authHeader) headers.Authorization = authHeader;
  if (options?.deviceId) headers['X-Device-Id'] = encodeURIComponent(options.deviceId);

  const {response, buffer} = await fetchGowaResponse(targetUrl, {headers, redirect: 'error'}, 20_000,
    MAX_GOWA_ASSET_BYTES, false);

  if (!response.ok) {
    throw new GowaError(response.status, 'GOWA_ASSET_ERROR', 'تعذر قراءة الملف من خادم gowa');
  }

  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    buffer,
    filename: pathFromUrl(targetUrl.pathname),
  };
}

/**
 * Phase 3 (multi-gateway): same routing options as gowaFetch. The
 * origin check runs against the ROUTED connection's origin — an asset
 * URL from another connection's gateway is rejected before any fetch,
 * even when the global config points at that other gateway.
 */
export async function gowaFetchBinary(
  relativeOrAppPath: string,
  options?: {deviceId?: string; configOverride?: Partial<GowaConfig>; connectionId?: string},
): Promise<{contentType: string; buffer: Buffer; filename?: string}> {
  let resolved: {config: GowaConfig; connectionId?: string};
  try {
    resolved = resolveFetchConfig(options);
  } catch (err) {
    const stamped = stampConnectionId(err, options?.connectionId?.trim() || undefined);
    logGowaErrorOnce(stamped, {route: relativeOrAppPath, deviceId: options?.deviceId, connectionId: options?.connectionId?.trim() || undefined});
    throw stamped;
  }
  try {
    return await gowaFetchBinaryWithConfig(relativeOrAppPath, resolved.config, options);
  } catch (err) {
    // Task 4.3 (R7): same once-only boundary log as gowaFetch.
    const stamped = stampConnectionId(err, resolved.connectionId);
    logGowaErrorOnce(stamped, {
      route: relativeOrAppPath,
      deviceId: options?.deviceId,
      connectionId: resolved.connectionId,
    });
    throw stamped;
  }
}

function pathFromUrl(p: string): string | undefined {
  const idx = p.lastIndexOf('/');
  if (idx === -1) return undefined;
  const candidate = p.slice(idx + 1).split('?')[0];
  return candidate || undefined;
}
