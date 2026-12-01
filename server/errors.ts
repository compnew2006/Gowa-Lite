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
