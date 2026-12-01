export class GowaError extends Error {
  status: number;
  code: string;
  details?: unknown;
  /** Connection that produced this error, when the call was routed to one (phase 3). Never serialized to HTTP responses. */
  connectionId?: string;
  /**
   * Review fix 2 — dedicated timeout signal. True when the gateway
   * call timed out (an aborted fetch, or a 504/520–524 proxy timeout):
   * callers must test this flag, never match the message text. A
   * refused connection is the same code (GOWA_UNREACHABLE) with
   * `timedOut` unset — it is a rejection, not a timeout.
   */
  timedOut?: boolean;

  constructor(status: number, code: string, message: string, details?: unknown, connectionId?: string, timedOut?: boolean) {
    super(message);
    this.name = 'GowaError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.connectionId = connectionId;
    this.timedOut = timedOut;
  }
}

/**
 * Task 4.3 (R7) — one structured log line per GowaError, exactly once
 * no matter how many layers re-throw it. The WeakSet marks the error
 * object itself (no mutation of the error, no flag the client can see).
 *
 * The line carries ONLY the code, HTTP status, gateway route, connection
 * and device — never the message (it can hold user content) and never
 * any secret. Callers log at the boundary where the context exists:
 * the gowaFetch family (route + device + connection) and
 * handleRouteError (errors that never went through a fetch).
 */
const loggedGowaErrors = new WeakSet<object>();

export function logGowaErrorOnce(
  err: unknown,
  context?: {route?: string; deviceId?: string; connectionId?: string},
): boolean {
  if (!(err instanceof GowaError)) return false;
  if (loggedGowaErrors.has(err)) return false;
  loggedGowaErrors.add(err);
  const connectionId = context?.connectionId ?? err.connectionId;
  console.error(
    '[gowa-error]',
    JSON.stringify({
      code: err.code,
      status: err.status,
      ...(context?.route ? {route: context.route} : {}),
      ...(connectionId ? {connection_id: connectionId} : {}),
      ...(context?.deviceId ? {device_id: context.deviceId} : {}),
      ...(err.timedOut ? {timed_out: true} : {}),
    }),
  );
  return true;
}
