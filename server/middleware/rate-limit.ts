import crypto from 'node:crypto';
import type {NextFunction, Request, Response} from 'express';
import {AuthRateLimiter, getClientIp} from '../security.ts';
import {extractAuthToken} from './auth.ts';

/**
 * Task 4.4 (R8) — general API rate limiting (decision ح, applied).
 *
 * Limits (per user, per minute; env-overridable):
 * - send tier (send / send-media / forward / schedules): 30/min — a
 *   broken client loop must not flood the gateway, and a WhatsApp
 *   number can be banned for burst sending, so sends are throttled
 *   hardest;
 * - other mutations: 60/min;
 * - global cap: 300/min (covers reads too).
 * Reads are NOT throttled by the send/mutation tiers — only by the
 * global cap. Login keeps its own AuthRateLimiter (auth.ts) and is
 * exempt here; inbound GOWA webhooks are exempt (throttling them
 * would drop real incoming messages); /health and /ready are exempt.
 *
 * The limiter reuses AuthRateLimiter's bounded buckets + sweep
 * (server/security.ts) — no new dependency. Keys are the SHA-256 of
 * the session token when present (never the raw token), else the
 * client IP. A 429 carries Retry-After (seconds) and code RATE_LIMITED.
 */
export interface ApiRateLimitConfig {
  enabled: boolean;
  sendPerMin: number;
  mutationPerMin: number;
  globalPerMin: number;
}

export function resolveRateLimitConfig(env: NodeJS.ProcessEnv = process.env): ApiRateLimitConfig {
  const num = (key: string, fallback: number): number => {
    const value = Number(env[key] ?? '');
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  };
  return {
    enabled: (env.RATE_LIMIT_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
    sendPerMin: num('RATE_LIMIT_SEND_PER_MIN', 30),
    mutationPerMin: num('RATE_LIMIT_MUTATION_PER_MIN', 60),
    globalPerMin: num('RATE_LIMIT_GLOBAL_PER_MIN', 300),
  };
}

/** Path segments that emit a gateway send (30/min tier). */
const SEND_TIER_SEGMENTS = new Set(['send', 'send-media', 'forward', 'schedules', 'scheduled']);

export function isSendTierPath(path: string): boolean {
  return path.split('/').some((segment) => SEND_TIER_SEGMENTS.has(segment));
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_ORIGINAL_URL_PREFIXES = ['/api/webhooks/', '/api/auth/'];

function requestKey(req: Request): string {
  const {token} = extractAuthToken(req);
  if (token) {
    return `user:${crypto.createHash('sha256').update(token).digest('hex')}`;
  }
  return `ip:${getClientIp(req)}`;
}

function rateLimited(res: Response, retryAfterSec: number): void {
  res.setHeader('Retry-After', String(retryAfterSec));
  res.status(429).json({
    code: 'RATE_LIMITED',
    message: 'تجاوزت حد الطلبات المسموح به، حاول مجددًا بعد قليل',
  });
}

export function createApiRateLimiter(
  overrides: Partial<ApiRateLimitConfig> = {},
): (req: Request, res: Response, next: NextFunction) => void {
  const config: ApiRateLimitConfig = {...resolveRateLimitConfig(), ...overrides};
  const windowMs = 60_000;
  const sendLimiter = new AuthRateLimiter({windowMs});
  const mutationLimiter = new AuthRateLimiter({windowMs});
  const globalLimiter = new AuthRateLimiter({windowMs});

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!config.enabled) {
      next();
      return;
    }
    // Webhooks and auth keep their own protections (signature check /
    // AuthRateLimiter) — the general limiter never touches them.
    if (EXEMPT_ORIGINAL_URL_PREFIXES.some((prefix) => req.originalUrl.startsWith(prefix))) {
      next();
      return;
    }
    const key = requestKey(req);
    const now = Date.now();
    const global = globalLimiter.checkKey(`global:${key}`, config.globalPerMin, now);
    if (!global.allowed) {
      rateLimited(res, global.retryAfterSec);
      return;
    }
    globalLimiter.recordKey(`global:${key}`, now);
    if (!MUTATION_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }
    const tier = isSendTierPath(req.path)
      ? {limiter: sendLimiter, limit: config.sendPerMin}
      : {limiter: mutationLimiter, limit: config.mutationPerMin};
    const check = tier.limiter.checkKey(`tier:${key}`, tier.limit, now);
    if (!check.allowed) {
      rateLimited(res, check.retryAfterSec);
      return;
    }
    tier.limiter.recordKey(`tier:${key}`, now);
    next();
  };
}

/** Default instance (env-configured) for server.ts. */
export const apiRateLimit = createApiRateLimiter();
