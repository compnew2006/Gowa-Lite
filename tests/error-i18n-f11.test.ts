import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {SERVER_ERROR_CODES, localizedErrorMessage} from '../src/lib/error-codes.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';

// F-11: server errors are localized by code in the UI; the raw
// server message (Arabic from some layers, English from others,
// dynamic text embedding names/ids) is never shown. This suite
// enumerates every known code and asserts untranslated = 0.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('error i18n by code (F-11)', () => {
  it('every enumerated code has AR and EN strings (untranslated=0)', async () => {
    const en = await loadEnglishTranslations();
    const untranslated: string[] = [];
    for (const code of SERVER_ERROR_CODES) {
      const ar = arabicTranslations.errors[code];
      const enText = en.errors[code];
      if (!ar?.trim() || !enText?.trim() || ar === enText) untranslated.push(code);
    }
    assert.deepEqual(untranslated, []);
    assert.ok(arabicTranslations.errors.generic.trim());
    assert.ok(en.errors.generic.trim());
  });

  it('inventory covers the fixed, dynamic and auth code families', () => {
    for (const code of [
      'RATE_LIMITED', 'TRIAL_DISABLED', 'NOT_FOUND', 'CHAT_DELETED', 'CHAT_CLOSED',
      'ALREADY_CLAIMED', 'UNSUPPORTED_CHAT_TYPE', 'CHAT_CONTENT_REDACTED',
      'QUOTA_EXCEEDED', 'TENANT_EXPIRED', 'NO_PLAN', 'VALIDATION_ERROR',
      'INVALID_PERMISSION', 'ROLE_NAME_TAKEN', 'ROLE_IN_USE', 'USERNAME_TAKEN',
      'PLAN_IN_USE', 'PLAN_NAME_TAKEN', 'CHAT_LIST_NAME_TAKEN', 'DEVICE_ID_TAKEN',
      'SYSTEM_ROLE_PROTECTED', 'PRIVILEGE_ESCALATION_FORBIDDEN', 'INVALID_ROLE',
      'CANNOT_DELETE_SELF', 'LAST_ADMIN_PROTECTED', 'LAST_SUPER_ADMIN_PROTECTED',
      'FORBIDDEN', 'DEVICE_FORBIDDEN', 'SEND_ALREADY_IN_PROGRESS',
      'DEVICE_NOT_READY', 'BUSINESS_PROFILE_NOT_FOUND', 'NOT_AVAILABLE',
      'IDEMPOTENCY_KEY_CONFLICT', 'INTERNAL_ERROR',
      'CHAT_ASSIGNED_TO_OTHER', 'CLAIM_REQUIRED', 'GOWA_UNREACHABLE',
      'NOT_GOWA_SERVER', 'RESCHEDULE_ROLLBACK_FAILED', 'RESCHEDULE_CANCEL_FAILED',
      'UNAUTHORIZED', 'SESSION_EXPIRED', 'INVALID_CREDENTIALS', 'INVALID_PASSCODE',
      'SETUP_DISABLED', 'ALREADY_INITIALIZED', 'CSRF_CHECK_FAILED',
      'PAYLOAD_TOO_LARGE', 'CONNECTION_NOT_FOUND',
    ]) {
      assert.ok(
        (SERVER_ERROR_CODES as readonly string[]).includes(code),
        `missing from inventory: ${code}`,
      );
    }
  });

  it('unknown codes fall back to the generic localized message', async () => {
    const en = await loadEnglishTranslations();
    assert.equal(
      localizedErrorMessage(arabicTranslations.errors, 'SOME_FUTURE_CODE'),
      arabicTranslations.errors.generic,
    );
    assert.equal(
      localizedErrorMessage(en.errors, 'SOME_FUTURE_CODE'),
      en.errors.generic,
    );
    assert.equal(
      localizedErrorMessage(en.errors, 'DEVICE_FORBIDDEN'),
      en.errors.DEVICE_FORBIDDEN,
    );
  });

  it('http interceptor localizes by code and ignores the raw message', () => {
    const http = read('src/lib/http.ts');
    assert.doesNotMatch(http, /data\?\.message/);
    assert.doesNotMatch(http, /localized429Message/);
    assert.match(http, /localizedErrorMessage\(code\)/);
  });

  it('direct link to an ungranted device shows DEVICE_FORBIDDEN', () => {
    const chats = read('src/pages/chats.tsx');
    assert.match(chats, /toast\.error\(t\.errors\.DEVICE_FORBIDDEN\)/);
  });

  it('bulk lifecycle failures localize by code, not raw message', () => {
    const controller = read('src/features/chat/use-inbox-controller.ts');
    assert.doesNotMatch(controller, /failed\[0\]\?\.message/);
    assert.match(controller, /localizedErrorMessage\(t\.errors, res\.failed\[0\]\.code\)/);
  });
});
