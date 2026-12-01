/**
 * Public avatar fetch (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {GowaError} from '../errors.ts';
import {isMetadataOrLinkLocalHost, isPrivateIpAddress} from './url-validation.ts';

interface PinnedPublicTarget {
  url: URL;
  pinnedAddress?: {
    address: string;
    family: 4 | 6;
  };
}

async function assertPublicHttpUrl(rawUrl: string): Promise<PinnedPublicTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GowaError(400, 'INVALID_AVATAR_URL', 'رابط الصورة غير صالح');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new GowaError(400, 'INVALID_AVATAR_URL', 'بروتوكول رابط الصورة غير مسموح به');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || isMetadataOrLinkLocalHost(hostname)) {
    throw new GowaError(400, 'INVALID_AVATAR_URL', 'مضيف رابط الصورة غير مسموح به');
  }
  const ipFamily = net.isIP(hostname);
  if (ipFamily) {
    if (isPrivateIpAddress(hostname)) {
      throw new GowaError(400, 'INVALID_AVATAR_URL', 'عنوان الشبكة غير مسموح به');
    }
    return {
      url: parsed,
      pinnedAddress: {address: hostname, family: ipFamily as 4 | 6},
    };
  }
  const resolved = await dns.lookup(hostname, {all: true});
  if (resolved.length === 0 || resolved.some((entry) => isPrivateIpAddress(entry.address))) {
    throw new GowaError(400, 'INVALID_AVATAR_URL', 'عنوان الشبكة غير مسموح به');
  }
  const first = resolved[0];
  return {
    url: parsed,
    pinnedAddress: {
      address: first.address,
      family: (first.family === 6 ? 6 : 4) as 4 | 6,
    },
  };
}

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function fetchPinnedUrlOnce(target: PinnedPublicTarget): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
}> {
  const {url, pinnedAddress} = target;
  const isHttps = url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');

  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: 'GET',
        timeout: 8_000,
        servername: isHttps && !net.isIP(hostname) ? hostname : undefined,
        lookup: pinnedAddress
          ? ((_host, options, callback) => {
              if (options && typeof options === 'object' && 'all' in options && options.all) {
                (callback as (err: NodeJS.ErrnoException | null, addresses: Array<{address: string; family: number}>) => void)(
                  null,
                  [{address: pinnedAddress.address, family: pinnedAddress.family}],
                );
                return;
              }
              (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
                null,
                pinnedAddress.address,
                pinnedAddress.family,
              );
            }) as http.RequestOptions['lookup']
          : undefined,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentLength = Number(res.headers['content-length'] || 0);
        if (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_BYTES) {
          res.resume();
          reject(new GowaError(502, 'AVATAR_TOO_LARGE', 'حجم الصورة يتجاوز الحد المسموح به'));
          return;
        }
        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.byteLength;
          if (receivedBytes > MAX_AVATAR_BYTES) {
            res.destroy();
            reject(new GowaError(502, 'AVATAR_TOO_LARGE', 'حجم الصورة يتجاوز الحد المسموح به'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status,
            headers: res.headers,
            buffer: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => reject(err));
      },
    );

    req.on('timeout', () => {
      req.destroy(new GowaError(502, 'AVATAR_FETCH_FAILED', 'انتهت مهلة تحميل الصورة الشخصية'));
    });
    req.on('error', (err) => {
      if (err instanceof GowaError) {
        reject(err);
      } else {
        reject(new GowaError(502, 'AVATAR_FETCH_FAILED', 'تعذر تنزيل الصورة الشخصية'));
      }
    });
    req.end();
  });
}

export async function fetchPublicAvatarImage(
  rawUrl: string,
): Promise<{buffer: Buffer; contentType: string}> {
  let currentTarget = await assertPublicHttpUrl(rawUrl);
  let response: {
    status: number;
    headers: http.IncomingHttpHeaders;
    buffer: Buffer;
  } | null = null;

  for (let hop = 0; hop < 3; hop += 1) {
    const res = await fetchPinnedUrlOnce(currentTarget);
    if (res.status >= 300 && res.status < 400) {
      const locHeader = res.headers.location;
      const loc = Array.isArray(locHeader) ? locHeader[0] : locHeader;
      if (!loc) {
        throw new GowaError(502, 'AVATAR_FETCH_FAILED', 'تعذر تتبع رابط الصورة');
      }
      currentTarget = await assertPublicHttpUrl(new URL(loc, currentTarget.url).toString());
      continue;
    }
    response = res;
    break;
  }

  if (!response || response.status < 200 || response.status >= 300) {
    throw new GowaError(502, 'AVATAR_FETCH_FAILED', 'تعذر تنزيل الصورة الشخصية');
  }

  const rawType = response.headers['content-type'];
  const headerType = Array.isArray(rawType) ? rawType[0] : rawType;
  const contentType = (headerType || 'image/jpeg').split(';')[0].trim();
  if (!contentType.startsWith('image/')) {
    throw new GowaError(502, 'AVATAR_INVALID_TYPE', 'الاستجابة ليست صورة صالحة');
  }

  if (response.buffer.byteLength === 0 || response.buffer.byteLength > MAX_AVATAR_BYTES) {
    throw new GowaError(502, 'AVATAR_INVALID_SIZE', 'حجم الصورة غير صالح');
  }

  return {
    buffer: response.buffer,
    contentType,
  };
}
