import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

/**
 * F-12 password change/reset + signup email removal (source
 * contract; the Go handler tests prove the server behavior).
 */

const read = (rel: string) =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('F-12 password surfaces', () => {
  it('self-change posts to /auth/change-password and swaps the token', () => {
    const api = read('src/api/requests/auth.ts');
    assert.match(api, /changeMyPassword/);
    assert.match(api, /\/auth\/change-password/);
    const dialog = read('src/components/layout/change-password-dialog.tsx');
    // Rotation: the returned token replaces the stored one and the
    // WS client restarts off the revoked session.
    assert.match(dialog, /setSession\(token, user\)/);
    assert.match(dialog, /wsClient\.stop\(\)/);
    assert.match(dialog, /wsClient\.sync\(\)/);
    // Reachable only from the unified account menu (owner 2026-12-15):
    // no duplicate button on the platform-admin page.
    assert.match(read('src/components/layout/avatar-menu.tsx'), /ChangePasswordDialog/);
    assert.doesNotMatch(read('src/pages/platform-admin.tsx'), /ChangePasswordDialog/);
  });

  it('super-admin reset targets the tenant-admin route, admins only', () => {
    const api = read('src/api/requests/platform-admin.ts');
    assert.match(api, /resetPlatformTenantAdminPassword/);
    assert.match(api, /\/admin\/tenants\/\$\{tenantId\}\/users\/\$\{userId\}\/reset-password/);
    const panel = read('src/features/platform-admin/reset-tenant-admin-password.tsx');
    assert.match(panel, /user\.role === 'admin'/);
    assert.match(read('src/pages/platform-admin.tsx'), /ResetTenantAdminPassword/);
  });

  it('signup no longer collects an email anywhere', () => {
    for (const rel of [
      'src/pages/landing.tsx',
      'src/features/landing/landing-copy.ts',
    ]) {
      assert.doesNotMatch(read(rel), /email/i, rel);
    }
    assert.doesNotMatch(read('src/api/contracts/public.ts'), /email\?:/);
  });

  it('change/reset copy exists in Arabic and English', () => {
    for (const rel of ['src/lib/i18n.ts', 'src/lib/i18n-en.ts']) {
      const src = read(rel);
      assert.match(src, /changePassword: \{/, rel);
      assert.match(src, /resetAdminPassword:/, rel);
      assert.match(src, /resetSuccessToast:/, rel);
    }
  });
});
