import type {NextFunction, Request, Response} from 'express';

/**
 * Task 4.11 (R14) — media-upload concurrency semaphore.
 *
 * The gap: /send-media uses multer.memoryStorage() with a 20 MB cap
 * per file and no concurrency bound — N simultaneous uploads hold
 * N × 20 MB in RAM until the sends finish. The guard below bounds
 * that: at most maxConcurrent uploads are parsed/held at once.
 *
 * Policy (chosen, documented here): try-acquire with a short wait,
 * then 429 + Retry-After. A burst waits briefly for a slot (the
 * common case — a slot frees as soon as a send completes) and only
 * gets a 429 when the server stays busy past the wait. The guard
 * MUST run before multer parses the body (it is mounted before
 * parseMediaUpload on /send-media) — acquiring after parsing would
 * bound nothing, the bytes would already be in RAM.
 *
 * Defaults: 3 concurrent uploads (3 × 20 MB = 60 MB worst case),
 * 5 s queue wait. Env-overridable: GOWA_UPLOAD_MAX_CONCURRENT,
 * GOWA_UPLOAD_QUEUE_WAIT_MS.
 */
export interface UploadConcurrencyConfig {
  maxConcurrent: number;
  queueWaitMs: number;
}

export function resolveUploadConcurrencyConfig(
  env: NodeJS.ProcessEnv = process.env,
): UploadConcurrencyConfig {
  const num = (key: string, fallback: number): number => {
    const value = Number(env[key] ?? '');
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  };
  return {
    maxConcurrent: num('GOWA_UPLOAD_MAX_CONCURRENT', 3),
    queueWaitMs: num('GOWA_UPLOAD_QUEUE_WAIT_MS', 5_000),
  };
}

/** A counting semaphore with a bounded wait: acquire() resolves false on timeout. */
export class UploadSemaphore {
  private running = 0;
  private waiters: Array<() => void> = [];
  private readonly maxConcurrent: number;

  // NOTE: no TS parameter properties here — server.ts runs under
  // plain `node` type stripping, which rejects them (boot crash).
  constructor(maxConcurrent: number) {
    this.maxConcurrent = maxConcurrent;
  }

  get activeCount(): number {
    return this.running;
  }

  tryAcquire(): boolean {
    if (this.running >= this.maxConcurrent) return false;
    this.running += 1;
    return true;
  }

  acquire(timeoutMs: number): Promise<boolean> {
    if (this.tryAcquire()) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const grant = (): void => {
        clearTimeout(timer);
        this.running += 1;
        resolve(true);
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(grant);
        if (index >= 0) this.waiters.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      this.waiters.push(grant);
    });
  }

  release(): void {
    this.running = Math.max(0, this.running - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

/**
 * Express guard: acquire a slot before the handler (and before multer
 * parses the body), release it when the response finishes or the
 * client disconnects. On timeout, 429 + Retry-After: 1 and code
 * UPLOAD_CONCURRENCY_LIMIT — the client retries the upload shortly.
 */
export function createUploadConcurrencyGuard(
  semaphore: UploadSemaphore,
  options?: {queueWaitMs?: number},
): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  const queueWaitMs = options?.queueWaitMs ?? resolveUploadConcurrencyConfig().queueWaitMs;
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    const acquired = await semaphore.acquire(queueWaitMs);
    if (!acquired) {
      res.setHeader('Retry-After', '1');
      res.status(429).json({
        code: 'UPLOAD_CONCURRENCY_LIMIT',
        message: 'الخادم مشغول برفع ملفات أخرى، حاول مجددًا بعد قليل',
      });
      return;
    }
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      semaphore.release();
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
}

// Shared instance for /send-media, built once from the env config.
const sharedConfig = resolveUploadConcurrencyConfig();
export const uploadConcurrencyGuard = createUploadConcurrencyGuard(
  new UploadSemaphore(sharedConfig.maxConcurrent),
  {queueWaitMs: sharedConfig.queueWaitMs},
);
