import {countActiveAdmins} from './db/auth-repo.ts';

/**
 * Boot guards (audit fixes Phase 1) — checks that refuse (or warn about)
 * a startup configuration that would silently weaken security. Called
 * from startServer() in server.ts BEFORE the integrity check, so a bad
 * configuration fails loudly instead of booting into an unsafe state.
 * Every guard is a pure exported function so tests can call it directly
 * against a temp DB.
 */

/**
 * Task 1.4 (S7, decision و) — ADMIN_PASSCODE is a first-admin bootstrap
 * credential only. Production refuses to boot while it stays set with
 * an active admin (a leaked passcode would be a second admin login);
 * development only warns. With no active admin the passcode is the only
 * way back in, so boot proceeds.
 */
export function assertPasscodeBootstrapSafe(): void {
  const passcode = (process.env.ADMIN_PASSCODE ?? '').trim();
  if (!passcode) return;
  if (countActiveAdmins() === 0) return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'ADMIN_PASSCODE is set while an active admin exists — refusing to boot in production. ' +
        'Clear ADMIN_PASSCODE (the first admin already has a DB password).',
    );
  }
  console.warn(
    '[boot-guard] ADMIN_PASSCODE is set while an active admin exists — ' +
      'the passcode login is disabled; clear it (development warning only; production refuses to boot).',
  );
}

/**
 * Task 1.6 (S10, decision د) — GOWA_SETTINGS_SECRET is enforced from
 * the environment in production: boot fails loudly when it is absent.
 * The <db>.key file key remains for development only (it auto-generates
 * on first use there). Migration path (plan): generate a secret, set it
 * in the environment, verify decryption still works, then delete the
 * .key file — never delete the file before verifying.
 */
export function assertSettingsSecretConfigured(): void {
  const envSecret = (process.env.GOWA_SETTINGS_SECRET ?? '').trim();
  if (envSecret) return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'GOWA_SETTINGS_SECRET is not set — refusing to boot in production. ' +
        'Set it in the environment (the <db>.key file key is development-only). ' +
        'Migration: generate a secret, set it, verify decryption still works, then delete the .key file — never delete the file before verifying.',
    );
  }
  console.warn(
    '[boot-guard] GOWA_SETTINGS_SECRET is not set — using the <db>.key file key ' +
      '(development only; production refuses to boot without the env secret).',
  );
}
