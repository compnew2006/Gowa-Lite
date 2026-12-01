import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import type {Request, Response} from 'express';
import {GowaError, gowaFetchBinary} from './gowa-client.ts';
import {buildSafeMediaHeaders} from './security.ts';
import {TRANSITIONAL_CONNECTION_ID, scopedDeviceKey} from '../shared/gateway-identity.ts';
import {resolveRoutingConnectionId} from './services/gateway-binding.ts';

type GowaBinaryAsset = Awaited<ReturnType<typeof gowaFetchBinary>>;

export const GOWA_MEDIA_ROUTE = '/api/unified/media/file';
const signingKey = randomBytes(32);
const MEDIA_LINK_TTL_MS = 30 * 60_000;

const ASSET_CACHE_TTL_MS = 10 * 60_000;
const MAX_ASSET_CACHE_ENTRIES = 64;
const MAX_ASSET_CACHE_ITEM_BYTES = 16 * 1024 * 1024;
const MAX_ASSET_CACHE_TOTAL_BYTES = 96 * 1024 * 1024;

interface CachedAssetEntry {
  asset: GowaBinaryAsset;
  expiresAt: number;
}

const assetCache = new Map<string, CachedAssetEntry>();
const assetInflight = new Map<string, Promise<GowaBinaryAsset>>();
let assetCacheTotalBytes = 0;

function evictAssetEntry(key: string): void {
  const existing = assetCache.get(key);
  if (!existing) return;
  assetCacheTotalBytes = Math.max(0, assetCacheTotalBytes - existing.asset.buffer.byteLength);
  assetCache.delete(key);
}

function getCachedAsset(key: string): GowaBinaryAsset | null {
  const entry = assetCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    evictAssetEntry(key);
    return null;
  }
  assetCache.delete(key);
  assetCache.set(key, entry);
  return entry.asset;
}

function setCachedAsset(key: string, asset: GowaBinaryAsset): void {
  const size = asset.buffer.byteLength;
  if (size <= 0 || size > MAX_ASSET_CACHE_ITEM_BYTES) return;
  if (assetCache.has(key)) evictAssetEntry(key);
  while (
    assetCache.size >= MAX_ASSET_CACHE_ENTRIES ||
    assetCacheTotalBytes + size > MAX_ASSET_CACHE_TOTAL_BYTES
  ) {
    const oldestKey = assetCache.keys().next().value;
    if (!oldestKey) break;
    evictAssetEntry(oldestKey);
  }
  assetCache.set(key, {asset, expiresAt: Date.now() + ASSET_CACHE_TTL_MS});
  assetCacheTotalBytes += size;
}

export async function fetchGowaAssetCached(deviceId: string, path: string, connectionId: string = TRANSITIONAL_CONNECTION_ID): Promise<GowaBinaryAsset> {
  // Phase 3: an explicit connection wins; the '' default resolves from
  // the device so a media URL signed without a connection still fetches
  // from the device's own gateway (the cache key uses the same id, so
  // two connections never share one cached asset).
  // Task 1.5 (S2): every in-repo caller now passes a resolved
  // connection (owned-resolved in the routes, explicit in the QR
  // route); the '' fallback remains only for legacy connection-less
  // URLs, and the S2 tail fix makes it fail closed (404) when two
  // connections are enabled and the device is unknown — it can no
  // longer silently fetch from the default gateway.
  const routingConnectionId = connectionId || resolveRoutingConnectionId(deviceId);
  const cacheKey = `${scopedDeviceKey(routingConnectionId, deviceId)}::${path}`;
  const cached = getCachedAsset(cacheKey);
  if (cached) return cached;

  let pending = assetInflight.get(cacheKey);
  if (!pending) {
    pending = gowaFetchBinary(path, {deviceId, connectionId: routingConnectionId})
      .then((asset) => {
        setCachedAsset(cacheKey, asset);
        return asset;
      })
      .finally(() => {
        assetInflight.delete(cacheKey);
      });
    assetInflight.set(cacheKey, pending);
  }
  return pending;
}

function parseByteRange(rangeHeader: string, totalLength: number): {start: number; end: number} | 'invalid' | null {
  if (!rangeHeader.startsWith('bytes=') || totalLength <= 0) return null;
  const spec = rangeHeader.slice(6).split(',')[0]?.trim();
  if (!spec) return null;
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return 'invalid';

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (!startStr && !endStr) return 'invalid';
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, totalLength - suffix);
    return {start, end: totalLength - 1};
  }

  const start = Number(startStr);
  const end = endStr ? Number(endStr) : totalLength - 1;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= totalLength ||
    end < start
  ) {
    return 'invalid';
  }
  return {start, end: Math.min(end, totalLength - 1)};
}

function signAsset(route: string, deviceId: string, chatJid: string, path: string, expiresAt: number, connectionId = ''): Buffer {
  // Task 1.5 (S2) + review fix 8: the connection is part of the signed
  // payload — a signed URL cannot be retargeted at another gateway.
  // '' means the URL was issued before connections were signed. The QR
  // login route signs the connection it resolved, like the media
  // download routes.
  return createHmac('sha256', signingKey)
    .update(JSON.stringify([route, deviceId, chatJid, path, expiresAt, connectionId]))
    .digest();
}

export function buildGowaAssetUrl(
  route: string, deviceId: string, chatJid: string, path: string, ttlMs = MEDIA_LINK_TTL_MS,
  // Task 1.5 (S2): when the issuer resolved the connection (the media
  // download routes), bind the URL to it: it is signed and sent as a
  // query param, so /api/unified/media/file serves the asset from
  // that gateway only. '' keeps the legacy connection-less URL.
  connectionId = '',
): string {
  if (!path) return '';
  const expiresAt = Date.now() + ttlMs;
  const signature = signAsset(route, deviceId, chatJid, path, expiresAt, connectionId).toString('hex');
  const query = new URLSearchParams({deviceId, chatJid, path, expires: String(expiresAt), signature});
  if (connectionId) query.set('connectionId', connectionId);
  return `${route}?${query}`;
}

export async function sendGowaAsset(
  req: Request, res: Response, route: string, deviceId: string, chatJid: string,
  // Stage 6 convergence: the connection the asset lives on. '' resolves
  // from the device (legacy behaviour); callers that resolved the
  // connection strictly (qr-image) pass it so a (B,d1) asset is never
  // served from the (A,d1) gateway.
  connectionId: string = TRANSITIONAL_CONNECTION_ID,
): Promise<void> {
  const {path, expires, signature} = req.query;
  // Task 1.5 (S2): the connection the URL was issued for, covered by
  // the HMAC below. '' = a legacy URL without one.
  const signedConnectionId = typeof req.query.connectionId === 'string' ? req.query.connectionId.trim() : '';
  const expiresAt = typeof expires === 'string' ? Number(expires) : NaN;
  if (typeof path !== 'string' || !path || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
      typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature, 'hex'), signAsset(route, deviceId, chatJid, path, expiresAt, signedConnectionId))) {
    throw new GowaError(403, 'ASSET_FORBIDDEN', 'رابط الملف غير مصرح به أو انتهت صلاحيته');
  }
  // Review fix 8: a signed URL is bound to its gateway. When the
  // caller resolved a (different) connection — e.g. an unsigned
  // `connection_id=` retargeting a signed QR link at another gateway —
  // refuse it instead of serving the other gateway's asset. Either
  // side empty means a legacy connection-less URL, which keeps the
  // routing fallback below.
  if (
    signedConnectionId &&
    connectionId &&
    connectionId !== TRANSITIONAL_CONNECTION_ID &&
    signedConnectionId !== connectionId
  ) {
    throw new GowaError(403, 'ASSET_FORBIDDEN', 'رابط الملف غير مصرح به أو انتهت صلاحيته');
  }

  // An explicit connection from the caller (the QR route) wins, then
  // the signed one; a URL without either resolves from the device
  // (legacy — fail-closed by the S2 tail fix when two connections are
  // enabled and the device is unknown).
  const asset = await fetchGowaAssetCached(deviceId, path, connectionId || signedConnectionId);
  const safeHeaders = buildSafeMediaHeaders(asset.contentType, asset.filename);
  const totalLength = asset.buffer.byteLength;
  res.setHeader('Content-Type', asset.contentType);
  res.setHeader('Content-Disposition', safeHeaders.disposition);
  if (safeHeaders.csp) res.setHeader('Content-Security-Policy', safeHeaders.csp);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Accept-Ranges', 'bytes');

  const rawRange = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
  if (rawRange) {
    const parsedRange = parseByteRange(rawRange, totalLength);
    if (parsedRange === 'invalid') {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${totalLength}`);
      res.end();
      return;
    }
    if (parsedRange) {
      const slice = asset.buffer.subarray(parsedRange.start, parsedRange.end + 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalLength}`);
      res.setHeader('Content-Length', String(slice.byteLength));
      res.send(slice);
      return;
    }
  }

  res.setHeader('Content-Length', String(totalLength));
  res.send(asset.buffer);
}
