import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {accountErrorMessage} from '../src/features/accounts/account-display.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';

/**
 * Account user/* routes (contacts, push name, avatar, lookups): the
 * server answers Arabic messages, so the UI must never render them
 * raw — known codes map to localized copy in both languages and
 * everything else falls back to the caller's localized action error
 * (the privacy card's pattern).
 */
describe('account user route error localization', () => {
  it('maps DEVICE_NOT_READY / DEVICE_FORBIDDEN in Arabic and English', async () => {
    const en = await loadEnglishTranslations();
    for (const t of [arabicTranslations, en]) {
      assert.equal(
        accountErrorMessage(
          {status: 409, code: 'DEVICE_NOT_READY', message: 'الحساب لسه مش مربوط بواتساب'},
          t,
          t.account.lookupError,
        ),
        t.account.deviceNotReady,
      );
      assert.equal(
        accountErrorMessage(
          {status: 403, code: 'DEVICE_FORBIDDEN', message: 'غير مصرح لك بالوصول إلى حساب واتساب هذا'},
          t,
          t.account.lookupError,
        ),
        t.account.deviceForbidden,
      );
    }
    assert.match(en.account.deviceNotReady, /isn't linked to WhatsApp/);
  });

  it('never renders the raw server message for other failures', async () => {
    const en = await loadEnglishTranslations();
    const raw = {status: 500, code: 'INTERNAL_ERROR', message: 'حدث خطأ داخلي في الخادم'};
    assert.equal(
      accountErrorMessage(raw, en, en.account.pushNameUpdateError),
      en.account.pushNameUpdateError,
    );
    assert.equal(
      accountErrorMessage(raw, arabicTranslations, arabicTranslations.account.contactsLoadError),
      arabicTranslations.account.contactsLoadError,
    );
  });

  it('shows localized validation copy only when the caller supplies it', async () => {
    const en = await loadEnglishTranslations();
    const raw = {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'حجم الصورة يجب ألا يتجاوز 5 ميجابايت',
    };
    assert.equal(
      accountErrorMessage(raw, en, en.account.avatarUpdateError, en.account.avatarInvalid),
      en.account.avatarInvalid,
    );
    assert.equal(
      accountErrorMessage(raw, en, en.account.lookupError),
      en.account.lookupError,
    );
  });
});
