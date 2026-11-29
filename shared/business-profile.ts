// Business profile lookup: a number that is not a WhatsApp Business
// account has no business profile at all. The whatsmeow library reports
// that case as `missing jid in business profile`, which the GOWA gateway
// surfaces as HTTP 500; Lite translates exactly that message (and nothing
// else) into a 404 so the UI can show an informative empty state instead
// of a server error. Any other gateway failure stays a 502.

export const BUSINESS_PROFILE_NOT_FOUND_CODE = 'BUSINESS_PROFILE_NOT_FOUND';

export const BUSINESS_PROFILE_NOT_FOUND_MESSAGE =
  'هذا الرقم ليس حساب واتساب أعمال — لا يوجد ملف أعمال لعرضه';

const MISSING_JID_MESSAGE = 'missing jid in business profile';

export function isMissingBusinessProfileErrorMessage(message: unknown): boolean {
  return (
    typeof message === 'string' && message.toLowerCase().includes(MISSING_JID_MESSAGE)
  );
}

export function isBusinessProfileNotFoundCode(code: unknown): boolean {
  return code === BUSINESS_PROFILE_NOT_FOUND_CODE;
}
