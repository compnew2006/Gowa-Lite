import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {landingCopy} from '../src/features/landing/landing-copy.ts';

/**
 * F-13 landing/boot failure states (source contract; the Go handler
 * tests prove the session_expired signal). Failures must be explicit
 * with a retry — never silently rendered as "no plans", a live
 * signup form, or the marketing landing.
 */

const read = (rel: string) =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('F-13 landing failure states', () => {
  it('plans/trial load failures are explicit errors with retry, not empty/live states', () => {
    const landing = read('src/pages/landing.tsx');
    // Distinct error states, refetchable.
    assert.match(landing, /plansError/);
    assert.match(landing, /trialError/);
    assert.match(landing, /loadPlans/);
    assert.match(landing, /loadTrial/);
    // The old silent swallows are gone.
    assert.doesNotMatch(landing, /setPlans\(\[\]\)/);
    assert.doesNotMatch(landing, /\.catch\(\(\) => \{\s*if \(active\) setTrial\(null\)/);
    // Error copy + retry in both languages.
    for (const lang of ['ar', 'en'] as const) {
      assert.ok(landingCopy[lang].pricingError.length > 0, lang);
      assert.ok(landingCopy[lang].trialLoadError.length > 0, lang);
      assert.ok(landingCopy[lang].retry.length > 0, lang);
    }
    assert.match(landing, /copy\.pricingError/);
    assert.match(landing, /copy\.trialLoadError/);
    assert.match(landing, /role="alert"/);
  });

  it('every trial CTA is disabled while trial is disabled, loading, or failed', () => {
    const landing = read('src/pages/landing.tsx');
    assert.match(landing, /const trialUnavailable =/);
    // Header, hero, and plan-card CTAs all gate on it.
    const gated = landing.match(/disabled=\{trialUnavailable\}/g) ?? [];
    assert.ok(gated.length >= 3, `expected >=3 gated CTAs, got ${gated.length}`);
    // Signup form only renders once trial terms loaded enabled.
    assert.match(landing, /trialError \?/);
    assert.match(landing, /trial === null \?/);
  });

  it('boot failure shows an explicit error with retry, not the landing', () => {
    const app = read('src/App.tsx');
    assert.match(app, /'boot_error'/);
    assert.match(app, /BootError/);
    assert.doesNotMatch(
      app,
      /\.catch\(\(\) => \{\s*if \(!active\) return;\s*setBootState\(\{status: 'unauthenticated'/,
    );
    const i18n = read('src/lib/i18n.ts');
    assert.match(i18n, /bootErrorLabels/);
  });

  it('expired session routes to login with a reason, not marketing', () => {
    const app = read('src/App.tsx');
    assert.match(app, /session_expired/);
    assert.match(app, /sessionExpiredNotice/);
    const store = read('src/stores/auth.ts');
    assert.match(store, /sessionExpiredNotice/);
    assert.match(store, /clearSessionExpiredNotice/);
    const login = read('src/pages/login.tsx');
    assert.match(login, /sessionExpiredNotice/);
    assert.match(login, /t\.errors\.SESSION_EXPIRED/);
    // Mid-session: only session-invalid codes clear the session (a
    // wrong current password 401 must not log the user out), and
    // clearing carries the expired reason to the login screen.
    const http = read('src/lib/http.ts');
    assert.match(http, /SESSION_EXPIRED/);
    assert.match(http, /clearSession\(false, true\)/);
    assert.doesNotMatch(http, /if \(status === 401 && useAuthStore\.getState\(\)\.status === 'authenticated'\) \{\s*useAuthStore\.getState\(\)\.clearSession\(false\);/);
  });
});
