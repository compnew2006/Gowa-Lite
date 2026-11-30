export class GowaError extends Error {
  status: number;
  code: string;
  details?: unknown;
  /** Connection that produced this error, when the call was routed to one (phase 3). Never serialized to HTTP responses. */
  connectionId?: string;

  constructor(status: number, code: string, message: string, details?: unknown, connectionId?: string) {
    super(message);
    this.name = 'GowaError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.connectionId = connectionId;
  }
}
