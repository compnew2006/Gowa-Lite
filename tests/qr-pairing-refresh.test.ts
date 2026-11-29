import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  QrPairingController,
  type QrPairingTimers,
} from '../src/features/accounts/qr-pairing-controller.ts';
import type {LoginQr} from '../src/api/types.ts';

// Regression tests for the QR-pairing refresh storm (fix/qr-pairing-refresh).
//
// The old dialog re-requested a QR code (a) on every parent re-render, because
// its effect depended on a callback whose identity changed each render, and
// (b) every second once the countdown hit zero, because the refresh lived
// inside a setSecondsLeft updater. Each request makes GOWA disconnect the
// WhatsApp client and start a fresh pairing session, so the code on screen
// was invalidated faster than anyone could scan it. The controller owns all
// request timing now; these tests pin its counts with a deterministic clock.

function qr(deviceId: string, duration = 60): LoginQr {
  return {device_id: deviceId, qr_link: `/qr/${deviceId}.png`, qr_duration: duration};
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Deterministic clock: timers only fire when advance() moves time forward. */
class FakeClock implements QrPairingTimers {
  nowMs = 0;
  private nextId = 1;
  private timeouts = new Map<number, {at: number; fn: () => void}>();
  private intervals = new Map<number, {every: number; next: number; fn: () => void}>();

  now(): number {
    return this.nowMs;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timeouts.set(id, {at: this.nowMs + ms, fn});
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timeouts.delete(id as number);
  }

  setInterval(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.intervals.set(id, {every: ms, next: this.nowMs + ms, fn});
    return id;
  }

  clearInterval(id: unknown): void {
    this.intervals.delete(id as number);
  }

  pendingTimers(): number {
    return this.timeouts.size + this.intervals.size;
  }

  advance(ms: number): void {
    const end = this.nowMs + ms;
    let guard = 0;
    for (;;) {
      if (++guard > 100_000) throw new Error('fake clock: too many timer steps');
      let dueAt = Infinity;
      let run: (() => void) | null = null;
      let kind: 'timeout' | 'interval' | null = null;
      let id = 0;
      for (const [tid, t] of this.timeouts) {
        if (t.at <= end && t.at < dueAt) {
          dueAt = t.at;
          run = t.fn;
          kind = 'timeout';
          id = tid;
        }
      }
      for (const [iid, iv] of this.intervals) {
        if (iv.next <= end && iv.next < dueAt) {
          dueAt = iv.next;
          run = iv.fn;
          kind = 'interval';
          id = iid;
        }
      }
      if (run === null || kind === null) break;
      this.nowMs = dueAt;
      if (kind === 'timeout') {
        this.timeouts.delete(id);
        run();
      } else {
        const iv = this.intervals.get(id);
        if (iv) iv.next = dueAt + iv.every;
        run();
      }
    }
    this.nowMs = end;
  }
}

interface Harness {
  clock: FakeClock;
  calls: string[];
  pending: Array<ReturnType<typeof deferred<LoginQr>>>;
  seen: LoginQr[];
  errors: Array<{error: unknown; willRetry: boolean}>;
  ticks: number[];
  controller: QrPairingController;
}

function setup(options?: {
  retryDelayMs?: number;
  shouldRetry?: (error: unknown) => boolean;
}): Harness {
  const clock = new FakeClock();
  const calls: string[] = [];
  const pending: Array<ReturnType<typeof deferred<LoginQr>>> = [];
  const seen: LoginQr[] = [];
  const errors: Array<{error: unknown; willRetry: boolean}> = [];
  const ticks: number[] = [];
  const controller = new QrPairingController(
    (id) => {
      calls.push(id);
      const d = deferred<LoginQr>();
      pending.push(d);
      return d.promise;
    },
    {
      onQr: (next) => seen.push(next),
      onError: (info) => errors.push(info),
      onTick: (left) => ticks.push(left),
    },
    clock,
    options?.retryDelayMs ?? 5_000,
    options?.shouldRetry,
  );
  return {clock, calls, pending, seen, errors, ticks, controller};
}

describe('QR pairing refresh (QrPairingController)', () => {
  it('requests once on start and ignores a repeated start for the same device', async () => {
    const h = setup();
    h.controller.start('d1');
    // A re-running effect / re-render calling start() again must not re-request.
    h.controller.start('d1');
    h.controller.start('d1');
    h.clock.advance(30_000);
    assert.deepEqual(h.calls, ['d1']);
    h.pending[0].resolve(qr('d1', 60));
    await flush();
    assert.equal(h.seen.length, 1);
    assert.equal(h.ticks[0], 60);
  });

  it('refreshes exactly once when qr_duration elapses, and ticks down meanwhile', async () => {
    const h = setup();
    h.controller.start('d1');
    h.pending[0].resolve(qr('d1', 60));
    await flush();
    h.clock.advance(59_000);
    assert.deepEqual(h.calls, ['d1']);
    assert.equal(h.ticks.at(-1), 1);
    h.clock.advance(1_000);
    assert.deepEqual(h.calls, ['d1', 'd1']);
    h.pending[1].resolve(qr('d1', 60));
    await flush();
    h.clock.advance(60_000);
    assert.deepEqual(h.calls, ['d1', 'd1', 'd1']);
  });

  it('honours a short qr_duration returned by GOWA', async () => {
    const h = setup();
    h.controller.start('d1');
    h.pending[0].resolve(qr('d1', 20));
    await flush();
    h.clock.advance(19_000);
    assert.equal(h.calls.length, 1);
    h.clock.advance(1_000);
    assert.equal(h.calls.length, 2);
  });

  it('falls back to 30s when qr_duration is missing', async () => {
    const h = setup();
    h.controller.start('d1');
    h.pending[0].resolve({...qr('d1'), qr_duration: Number.NaN});
    await flush();
    h.clock.advance(29_000);
    assert.equal(h.calls.length, 1);
    h.clock.advance(1_000);
    assert.equal(h.calls.length, 2);
  });

  it('never overlaps requests: no second request while one is pending', async () => {
    const h = setup();
    h.controller.start('d1');
    // Manual refresh while the first request is still pending: still one call.
    h.controller.refresh();
    assert.equal(h.calls.length, 1);
    h.pending[0].resolve(qr('d1', 60));
    await flush();
    // Expiry fires the refresh; while it is pending, time passing and another
    // manual refresh must not add a third call.
    h.clock.advance(60_000);
    assert.equal(h.calls.length, 2);
    h.clock.advance(30_000);
    h.controller.refresh();
    assert.equal(h.calls.length, 2);
    h.pending[1].resolve(qr('d1', 60));
    await flush();
    assert.equal(h.seen.length, 2);
    h.clock.advance(60_000);
    assert.equal(h.calls.length, 3);
  });

  it('retries exactly once after a retryable failure, not every second', async () => {
    const h = setup();
    h.controller.start('d1');
    h.pending[0].reject(new Error('gateway down'));
    await flush();
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0].willRetry, true);
    // The old code requested every second while the countdown sat at zero.
    h.clock.advance(1_000);
    h.clock.advance(3_999);
    assert.equal(h.calls.length, 1);
    h.clock.advance(1);
    assert.equal(h.calls.length, 2);
    h.pending[1].reject(new Error('gateway down'));
    await flush();
    h.clock.advance(5_000);
    assert.equal(h.calls.length, 3);
  });

  it('treats ALREADY_LOGGED_IN as terminal: no retry', async () => {
    const h = setup({
      shouldRetry: (err) =>
        (err as {code?: string}).code !== 'ALREADY_LOGGED_IN',
    });
    h.controller.start('d1');
    h.pending[0].reject({status: 409, code: 'ALREADY_LOGGED_IN', message: 'logged in'});
    await flush();
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0].willRetry, false);
    h.clock.advance(60_000);
    assert.equal(h.calls.length, 1);
    assert.equal(h.clock.pendingTimers(), 0);
  });

  it('ignores a late response after the dialog is closed', async () => {
    const h = setup();
    h.controller.start('d1');
    h.controller.stop();
    h.pending[0].resolve(qr('d1', 60));
    await flush();
    assert.equal(h.seen.length, 0);
    assert.equal(h.ticks.length, 0);
    h.clock.advance(120_000);
    assert.equal(h.calls.length, 1);
    assert.equal(h.clock.pendingTimers(), 0);
  });

  it('ignores a late response after the account changes', async () => {
    const h = setup();
    h.controller.start('d1');
    h.controller.start('d2');
    assert.deepEqual(h.calls, ['d1', 'd2']);
    h.pending[0].resolve(qr('d1', 60));
    await flush();
    assert.equal(h.seen.length, 0);
    h.pending[1].resolve(qr('d2', 60));
    await flush();
    assert.equal(h.seen.length, 1);
    assert.equal(h.seen[0].device_id, 'd2');
    h.clock.advance(60_000);
    assert.deepEqual(h.calls, ['d1', 'd2', 'd2']);
  });

  it('clears every timer on stop, including a pending retry', async () => {
    const h = setup();
    h.controller.start('d1');
    h.pending[0].reject(new Error('gateway down'));
    await flush();
    assert.ok(h.clock.pendingTimers() > 0);
    h.controller.stop();
    assert.equal(h.clock.pendingTimers(), 0);
    h.clock.advance(60_000);
    assert.equal(h.calls.length, 1);
  });

  it('clears every timer on stop after a code was shown', async () => {
    const h = setup();
    h.controller.start('d1');
    h.pending[0].resolve(qr('d1', 60));
    await flush();
    const ticksBeforeStop = h.ticks.length;
    assert.ok(h.clock.pendingTimers() > 0);
    h.controller.stop();
    assert.equal(h.clock.pendingTimers(), 0);
    h.clock.advance(120_000);
    assert.equal(h.calls.length, 1);
    assert.equal(h.ticks.length, ticksBeforeStop);
  });
});
