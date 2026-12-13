type ChatIdentity = {
  jid: string;
  name?: string | null;
};

type SenderIdentity = {
  sender_jid: string;
  sender_display_name?: string | null;
};

export function formatJidPhone(jid: string): string {
  const at = jid.indexOf('@');
  const local = at === -1 ? jid : jid.slice(0, at);
  const colon = local.indexOf(':');
  return colon === -1 ? local : local.slice(0, colon);
}

const PHONE_JID_SUFFIXES = ['@s.whatsapp.net', '@c.us'] as const;

// A phone number may only be derived from a JID whose suffix is a personal
// WhatsApp identity. An @lid JID is a linked identity, not a phone number,
// and must never be displayed as one (Phase 3 P1-12, decision 13).
export function phoneFromJid(jid: string | null | undefined): string {
  if (!jid) return '';
  const lower = jid.toLowerCase();
  if (!PHONE_JID_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return '';
  return formatJidPhone(jid);
}

// Country codes for the markets this inbox serves, longest first so a
// 3-digit code wins over a 2-digit prefix of it. Unknown codes fall back
// to grouping the whole number in threes — still one canonical form.
const COUNTRY_CODES = [
  '966', '971', '965', '974', '973', '968', '962', '961', '964', '967',
  '970', '212', '213', '216', '218', '249', '880', '20', '44', '91',
  '92', '1',
] as const;

function groupDigits(digits: string): string {
  if (digits.length === 9) return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
  if (digits.length === 10) return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  const groups: string[] = [];
  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(digits.slice(Math.max(0, end - 3), end));
  }
  return groups.join(' ');
}

/**
 * The one phone display form: `+<country> <grouped national number>`.
 * Every surface that shows a phone goes through here so the same number
 * never appears in two formats (chats-list audit §4.3). Returns '' for
 * anything too short to be an international number.
 */
export function formatPhoneDisplay(phone: string | null | undefined): string {
  let digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length < 7 || digits.length > 15) return '';
  const code = COUNTRY_CODES.find((candidate) => digits.startsWith(candidate));
  if (!code || digits.length - code.length < 5) return `+${groupDigits(digits)}`;
  return `+${code} ${groupDigits(digits.slice(code.length))}`;
}

/** Canonical display phone for a JID; '' for @lid/group/system JIDs. */
export function displayPhoneFromJid(jid: string | null | undefined): string {
  return formatPhoneDisplay(phoneFromJid(jid));
}

/** True when a display name is really a phone number in some format. */
export function isPhoneLikeDisplayName(name: string): boolean {
  return /^\+?[\d\s\-().]+$/.test(name.trim()) && formatPhoneDisplay(name) !== '';
}

// A stored name is only a display name when it could plausibly be one.
// Pushnames like "0"/"1"/"2", short digit strings, and symbol-only names
// are not identities — the phone (when the JID has one) says more
// (chats-list audit §4.1). A stored name that is itself a full JID
// (`123456789012345@lid`, `966500000001@s.whatsapp.net`, any server) is
// the identifier leaking in as a name, never a display name — it falls
// back to the normalized phone, or the unnamed label for @lid
// (wasla PR #99 retest).
function plausibleDisplayName(
  name: string | null | undefined,
  jid: string,
): string {
  const trimmed = name?.trim() ?? '';
  if (trimmed.length < 2) return '';
  if (/^[^\s@]+@[^\s@]+$/.test(trimmed)) return '';
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return '';
  if (isPhoneLikeDisplayName(trimmed)) {
    // A digit string equal to an @lid local part is the linked identity
    // leaking in as a "name" — never present it as a phone number.
    const digits = trimmed.replace(/\D/g, '');
    if (digits === formatJidPhone(jid) && !phoneFromJid(jid)) return '';
    return formatPhoneDisplay(trimmed);
  }
  if (/^\+?[\d\s\-().]+$/.test(trimmed)) return '';
  return trimmed;
}

// `unnamed` is the localized label for an identity with no plausible
// name and no phone (an @lid chat/sender): every surface passes it so
// the fallback reads the same in the row, header, panel and forward
// dialog instead of blank or the raw linked-identity id.
export function chatDisplayName(chat: ChatIdentity, unnamed = ''): string {
  return (
    plausibleDisplayName(chat.name, chat.jid) ||
    displayPhoneFromJid(chat.jid) ||
    unnamed
  );
}

export function senderDisplayName(message: SenderIdentity, unnamed = ''): string {
  return (
    plausibleDisplayName(message.sender_display_name, message.sender_jid) ||
    displayPhoneFromJid(message.sender_jid) ||
    unnamed
  );
}
