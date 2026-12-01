/**
 * GOWA URL validation (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import net from 'node:net';
import {GowaError} from '../errors.ts';

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  '100.100.100.200',
  'fd00:ec2::254',
]);

export function isMetadataOrLinkLocalHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean) return true;
  if (BLOCKED_METADATA_HOSTS.has(clean)) return true;
  const normalized = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  const family = net.isIP(normalized);
  if (family === 4) {
    const parts = normalized.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
    const [a, b] = parts;
    if (a === 0 || (a === 169 && b === 254)) return true;
    return false;
  }
  if (family === 6) {
    if (normalized === '::') return true;
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Task 1.3 (S6, decision هـ) — private targets are blocked BY DEFAULT:
 * only an explicit BLOCK_PRIVATE_GOWA_URL=false opts out. The live
 * gateway runs on loopback, so 127.0.0.1/::1 stay allowed.
 */
function isBlockPrivateGowaUrlEnabled(): boolean {
  return process.env.BLOCK_PRIVATE_GOWA_URL !== 'false';
}

/** The only built-in private exception: loopback (decision هـ). */
function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return clean === '127.0.0.1' || clean === '::1';
}

/**
 * Task 1.3 (S6, decision هـ) — explicit allowlist for any other private
 * host (GOWA_URL_ALLOWLIST, comma-separated literal IPs).
 *
 * Review fix 7: the allowlist takes literal IP addresses ONLY. A
 * hostname entry is never admitted: DNS is not consulted at validation
 * time, so a name could later resolve to a different (e.g. public or
 * attacker-controlled) address than the one the operator meant. A
 * hostname that would need the allowlist is refused with a message
 * naming the literal-IP rule.
 */
function parseGowaUrlAllowlist(): {ips: Set<string>; names: string[]} {
  const ips = new Set<string>();
  const names: string[] = [];
  for (const part of (process.env.GOWA_URL_ALLOWLIST ?? '').split(',')) {
    const entry = part.trim().replace(/^\[|\]$/g, '').toLowerCase();
    if (!entry) continue;
    if (net.isIP(entry) !== 0) ips.add(entry);
    else names.push(entry);
  }
  return {ips, names};
}

export function validateGowaUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new GowaError(400, 'INVALID_GOWA_URL', 'عنوان خادم gowa مطلوب');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new GowaError(400, 'INVALID_GOWA_URL', 'صيغة عنوان خادم gowa غير صالحة');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GowaError(400, 'INVALID_GOWA_URL', 'يجب أن يبدأ العنوان بـ http:// أو https://');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isMetadataOrLinkLocalHost(hostname)) {
    throw new GowaError(400, 'INVALID_GOWA_URL', 'عنوان الخادم غير مسموح به');
  }
  if (isBlockPrivateGowaUrlEnabled()) {
    // Task 1.3 (S6, decision هـ): loopback (127.0.0.1/::1) is the only
    // built-in exception — the live gateway runs there — and an explicit
    // GOWA_URL_ALLOWLIST entry admits one more private host. The
    // metadata/link-local block above is permanent and is never lifted
    // by the allowlist.
    // Review fix 7: only a literal-IP allowlist entry admits a host.
    // A hostname that would need the allowlist is refused naming the
    // rule, instead of being admitted on the spelling of its name.
    const allowlist = parseGowaUrlAllowlist();
    if (!isLoopbackHost(hostname) && !allowlist.ips.has(hostname)) {
      if (net.isIP(hostname) === 0 && allowlist.names.includes(hostname)) {
        throw new GowaError(
          400,
          'INVALID_GOWA_URL',
          'قائمة السماح GOWA_URL_ALLOWLIST تقبل عناوين IP حرفية فقط — أسماء المضيفين غير مسموح بها لأنها قد تُحل عبر DNS إلى عنوان مختلف',
        );
      }
      if (
        hostname === 'localhost' ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal') ||
        (net.isIP(hostname) !== 0 && isPrivateIpAddress(hostname))
      ) {
        throw new GowaError(400, 'INVALID_GOWA_URL', 'لا يُسمح بعناوين الشبكة الداخلية في هذا الوضع');
      }
    }
  }
  return trimmed;
}

export function isPrivateIpAddress(ip: string): boolean {
  const normalized = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const family = net.isIP(normalized);
  if (family === 4) {
    const parts = normalized.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const lower = normalized.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // link-local
    }
    if (lower.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}
