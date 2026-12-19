// F-11: every error code the server can answer with, enumerated so
// the UI can localize by code instead of showing the raw server
// message (Arabic or English depending on which layer produced it,
// leaking into the other UI language). The http interceptor maps
// `code` -> `t.errors[code]` and ignores the raw message entirely;
// an unknown code falls back to `t.errors.generic`.
//
// Inventory source: handler/service error constructors in
// src/internal/lite (wasla) — fixed-message codes, dynamic-message
// codes (CHAT_ASSIGNED_TO_OTHER carries the assignee name,
// RESCHEDULE_* carry schedule ids, gateway codes carry upstream
// detail), auth/setup codes, plus the client-only codes the
// interceptor itself mints. tests/error-i18n-f11.test.ts asserts
// every code here has a non-empty AR and EN string (untranslated=0).
export const SERVER_ERROR_CODES = [
  // Fixed-message codes
  'RATE_LIMITED',
  'UPLOAD_CONCURRENCY_LIMIT',
  'TRIAL_DISABLED',
  'NOT_FOUND',
  'CHAT_DELETED',
  'CHAT_CLOSED',
  'ALREADY_CLAIMED',
  'UNSUPPORTED_CHAT_TYPE',
  'CHAT_CONTENT_REDACTED',
  'QUOTA_EXCEEDED',
  'TENANT_EXPIRED',
  'NO_PLAN',
  'VALIDATION_ERROR',
  'INVALID_PERMISSION',
  'ROLE_NAME_TAKEN',
  'ROLE_IN_USE',
  'USERNAME_TAKEN',
  'PLAN_IN_USE',
  'PLAN_NAME_TAKEN',
  'CHAT_LIST_NAME_TAKEN',
  'DEVICE_ID_TAKEN',
  'SYSTEM_ROLE_PROTECTED',
  'PRIVILEGE_ESCALATION_FORBIDDEN',
  'INVALID_ROLE',
  'CANNOT_DELETE_SELF',
  'LAST_ADMIN_PROTECTED',
  'LAST_SUPER_ADMIN_PROTECTED',
  'FORBIDDEN',
  'DEVICE_FORBIDDEN',
  'SEND_ALREADY_IN_PROGRESS',
  'DEVICE_NOT_READY',
  'BUSINESS_PROFILE_NOT_FOUND',
  'NOT_AVAILABLE',
  'IDEMPOTENCY_KEY_CONFLICT',
  // Blast preview proof no longer matches the submitted draft
  'PREVIEW_STALE',
  // Blast opt-out removal: recipient still suppressed by a STOP
  // on an unproven identity link (409 carries removed /
  // still_suppressed in results; the panel states it honestly)
  'BLAST_OPT_OUT_STILL_SUPPRESSED',
  'INTERNAL_ERROR',
  // Dynamic-message codes (raw text embeds names/ids/upstream detail)
  'CHAT_ASSIGNED_TO_OTHER',
  'CLAIM_REQUIRED',
  'GOWA_UNREACHABLE',
  'NOT_GOWA_SERVER',
  'RESCHEDULE_ROLLBACK_FAILED',
  'RESCHEDULE_CANCEL_FAILED',
  // Auth / setup codes
  'UNAUTHORIZED',
  'SESSION_EXPIRED',
  'INVALID_CREDENTIALS',
  'INVALID_PASSCODE',
  'SETUP_DISABLED',
  'ALREADY_INITIALIZED',
  'CSRF_CHECK_FAILED',
  'PAYLOAD_TOO_LARGE',
  'CONNECTION_NOT_FOUND',
  // Gateway / connection / device codes
  'CONNECTION_DISABLED',
  'CONNECTION_HAS_DEVICES',
  'CONNECTION_NAME_TAKEN',
  'CONNECTION_NOT_REMOTE',
  'CONNECTION_PROBE_FAILED',
  'DEVICE_CONNECTION_AMBIGUOUS',
  'GOWA_NOT_CONFIGURED',
  'GOWA_UNAUTHORIZED',
  'GOWA_HTTP_ERROR',
  'GOWA_RESPONSE_TOO_LARGE',
  'INVALID_GOWA_URL',
  'INVALID_UPLOAD',
  'SEND_STATUS_UNKNOWN',
  'THUMBNAIL_UNSUPPORTED',
  'INGEST_UNAVAILABLE',
  'DEVICE_LOGGED_OUT',
  'DEVICE_REACHOUT_TIMELOCK',
  'DEVICE_STREAM_REPLACED',
  'DEVICE_TEMPORARY_BAN',
  'INVALID_ASSET_PATH',
  'ALREADY_LOGGED_IN',
  'PROBE_FAILED',
  'WEBHOOK_DISABLED',
  'INVALID_SIGNATURE',
  'INVALID_WEBHOOK_PAYLOAD',
  // Client-only codes minted by the http layer itself
  'NETWORK_ERROR',
  'HTTP_ERROR',
  'UNKNOWN',
  'PROXY_COOKIE_CHECK',
  'INVALID_RESPONSE',
] as const;

export type ServerErrorCode = (typeof SERVER_ERROR_CODES)[number];

const KNOWN_CODES: ReadonlySet<string> = new Set(SERVER_ERROR_CODES);

// Synchronous fallback pair for the few places that must throw before
// the catalogue can load (unwrapApiResults, toApiError). Mirrors
// `errors.generic` in both catalogues; the async interceptor path
// re-localizes by code whenever it sees these errors.
export const genericErrorLabels = {
  ar: 'حدث خطأ غير متوقع، حاول مجددًا',
  en: 'Something went wrong, please try again',
} as const;

/**
 * Localized message for an error code from a translation catalogue's
 * `errors` block. Unknown codes get the generic fallback — the raw
 * server message is never shown.
 */
export function localizedErrorMessage(
  errors: Record<string, string>,
  code: string,
): string {
  if (KNOWN_CODES.has(code) && errors[code]) return errors[code];
  return errors.generic;
}
