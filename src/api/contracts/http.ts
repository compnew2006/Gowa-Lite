export interface ResponseData<T> {
  code: string;
  message: string;
  results?: T;
}

export interface ApiError {
  status: number;
  code: string;
  message: string;
  // F-9: TENANT_EXPIRED 403s carry the expiry instant so the UI
  // renders its translated expiry screen with the date.
  expires_at?: string;
  // Some refusals carry a structured outcome in `results` the UI
  // must state honestly (Blast opt-out removal: removed /
  // still_suppressed on a 409). Passed through untouched.
  results?: unknown;
}
