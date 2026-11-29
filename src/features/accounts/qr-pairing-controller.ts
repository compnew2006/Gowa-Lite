import type {LoginQr} from '@/api/types';

/**
 * Framework-free owner of one QR-pairing session.
 *
 * Why this exists: every `GET /devices/:id/login` makes GOWA disconnect the
 * WhatsApp client and start a brand-new pairing session, invalidating the QR
 * code the user is trying to scan. The dialog therefore must request exactly
 * once per session, once per `qr_duration` expiry, and once per retry — never
 * once per render, per second, or per overlapping call. All of that is enforced
 * here, where it can be tested with a fake clock instead of a mounted component.
 *
 * Guarantees:
 * - `start(deviceId)` while the same device session is already active is a
 *   no-op, so a re-running React effect (e.g. a fresh inline `onOpenChange`
 *   identity from the parent) cannot re-request.
 * - At most one request is in flight. Expiry and manual refresh are skipped
 *   while a request is pending; the pending response schedules the next expiry.
 * - Exactly one refresh happens when `qr_duration` elapses. The 1s interval
 *   only drives the displayed countdown and never requests.
 * - On a retryable failure exactly one retry is scheduled after `retryDelayMs`,
 *   and the error is reported with `willRetry: true`. `shouldRetry` returning
 *   false (e.g. `ALREADY_LOGGED_IN`) makes the failure terminal: no retry.
 * - `stop()` (close / account change) invalidates the session: late responses
 *   are ignored and every timer is cleared.
 */
export interface QrPairingCallbacks {
  onQr: (qr: LoginQr) => void;
  onError: (info: {error: unknown; willRetry: boolean}) => void;
  onTick: (secondsLeft: number) => void;
}

export interface QrPairingTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
  now: () => number;
}

export const defaultQrPairingTimers: QrPairingTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
  now: () => Date.now(),
};

const RETRY_DELAY_MS = 5_000;
const MIN_DURATION_S = 1;
const MAX_DURATION_S = 300;

function clampDuration(qr: LoginQr): number {
  const raw = Number(qr.qr_duration);
  const seconds = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 30;
  return Math.max(MIN_DURATION_S, Math.min(MAX_DURATION_S, seconds));
}

export class QrPairingController {
  private generation = 0;
  private active = false;
  private inFlight = false;
  private deviceId: string | null = null;
  private expiryTimer: unknown = null;
  private retryTimer: unknown = null;
  private tickTimer: unknown = null;
  private deadlineMs = 0;

  constructor(
    private readonly requestQr: (deviceId: string) => Promise<LoginQr>,
    private readonly callbacks: QrPairingCallbacks,
    private readonly timers: QrPairingTimers = defaultQrPairingTimers,
    private readonly retryDelayMs: number = RETRY_DELAY_MS,
    private readonly shouldRetry: (error: unknown) => boolean = () => true,
  ) {}

  /** Begin (or keep) a session for `deviceId`. Re-starting the active session is a no-op. */
  start(deviceId: string): void {
    if (this.active && this.deviceId === deviceId) return;
    this.generation += 1;
    this.deviceId = deviceId;
    this.active = true;
    this.inFlight = false;
    this.clearTimers();
    this.request();
  }

  /** End the session: late responses are ignored and every timer is cleared. */
  stop(): void {
    this.generation += 1;
    this.active = false;
    this.deviceId = null;
    this.inFlight = false;
    this.clearTimers();
  }

  /** User-initiated refresh. Never overlaps a pending request. */
  refresh(): void {
    if (!this.active || !this.deviceId) return;
    this.clearTimers();
    this.request();
  }

  private isCurrent(generation: number): boolean {
    return this.active && generation === this.generation;
  }

  private request(): void {
    if (!this.active || !this.deviceId || this.inFlight) return;
    const deviceId = this.deviceId;
    const generation = this.generation;
    this.inFlight = true;
    void this.requestQr(deviceId).then(
      (qr) => {
        if (!this.isCurrent(generation)) return;
        this.inFlight = false;
        this.callbacks.onQr(qr);
        this.scheduleExpiry(qr);
      },
      (error) => {
        if (!this.isCurrent(generation)) return;
        this.inFlight = false;
        const willRetry = this.shouldRetry(error);
        this.callbacks.onError({error, willRetry});
        // The callback may end the session (terminal error): re-check before
        // arming a retry so a stopped session never retries.
        if (!willRetry || !this.isCurrent(generation)) return;
        this.retryTimer = this.timers.setTimeout(() => {
          this.retryTimer = null;
          this.request();
        }, this.retryDelayMs);
      },
    );
  }

  private scheduleExpiry(qr: LoginQr): void {
    this.clearTimers();
    const durationS = clampDuration(qr);
    this.deadlineMs = this.timers.now() + durationS * 1000;
    this.callbacks.onTick(durationS);
    this.tickTimer = this.timers.setInterval(() => {
      const left = Math.max(0, Math.ceil((this.deadlineMs - this.timers.now()) / 1000));
      this.callbacks.onTick(left);
    }, 1000);
    this.expiryTimer = this.timers.setTimeout(() => {
      this.expiryTimer = null;
      // The countdown has reached zero; stop ticking while the refresh is in
      // flight instead of emitting onTick(0) every second. scheduleExpiry()
      // restarts the countdown when the new code arrives.
      if (this.tickTimer !== null) {
        this.timers.clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
      this.request();
    }, durationS * 1000);
  }

  private clearTimers(): void {
    if (this.expiryTimer !== null) {
      this.timers.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (this.retryTimer !== null) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.tickTimer !== null) {
      this.timers.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }
}
