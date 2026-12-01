import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 5، مهمة 5.7 (A9) — حارس الصادرات الميتة المحذوفة.
// كل اسم هنا حُذف بعد تحقق `grep` (مرجع واحد = سطر تعريفه).
// استثناءان مدققان قبل الحذف:
// - `requireAdmin` و`requireInboxDeviceAccess` حارسان ميّتان استُبدلا
//   بـ `requirePermission` (مسارات المستخدمين/الأدوار/الإعدادات) ونمط
//   `assertInbox*` داخل معالجات البريد — وكل المسارات الخمسة بلا
//   حارس هي عامة قصداً (status/setup/login + ويبهوك gowa الموقّع).
//   لا متابعة أمنية منفصلة.
// - `listUnifiedAccounts` و`getMyRatings` اسمان مزدوجان: حُذف
//   نسخة الواجهة الأمامية فقط (`src/api/requests/*`)، ومعالج
//   الخادم بالاسم نفسه حيّ — الاختبار يفرّق بين الملفين.

const repoRoot = process.cwd();

// اسم → نطاق البحث عن بقاياه (ملفات/مجلدات). `exact` يعني تطابق
// الاسم الكامل بحدود كلمة — حتى لا يطابق `authenticateUserAsync`.
const DEAD: Array<{name: string; roots: string[]; exact?: boolean}> = [
  {name: 'deviceIdsOfPairs', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'requireAdmin', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'requireInboxDeviceAccess', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'isValidPermissionKey', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'setAccountCloseRatingEnabled', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'getCachedMediaDimensions', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'toSafeImageUrl', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'hasUserDeviceAccess', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'refreshChatViewing', roots: ['server', 'src', 'shared', 'tests'], exact: true},
  {name: 'authenticateUser', roots: ['server', 'src', 'shared', 'tests'], exact: true},
];

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function findRefs(name: string, roots: string[], exact: boolean): string[] {
  const pattern = exact
    ? new RegExp(`\\b${name}\\b`, 'g')
    : new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
  const refs: string[] = [];
  for (const root of roots) {
    const full = path.join(repoRoot, root);
    const files = fs.existsSync(full) && fs.statSync(full).isFile() ? [full] : collectFiles(full);
    for (const file of files) {
      // This guard file itself names every deleted export — never count it.
      if (path.relative(repoRoot, file) === path.join('tests', 'dead-exports.test.ts')) continue;
      const source = fs.readFileSync(file, 'utf8');
      if (pattern.test(source)) refs.push(path.relative(repoRoot, file));
    }
  }
  return refs;
}

describe('dead exports removed (phase 5, task 5.7 / A9)', () => {
  it('no reference remains to any deleted export', () => {
    const leftovers: string[] = [];
    for (const {name, roots, exact} of DEAD) {
      for (const ref of findRefs(name, roots, exact ?? false)) {
        leftovers.push(`${name}: ${ref}`);
      }
    }
    assert.deepEqual(leftovers, [], 'deleted exports must have zero references');
  });

  it('the frontend copies are gone but the same-named server handlers stay', () => {
    const accounts = fs.readFileSync(path.join(repoRoot, 'src', 'api', 'requests', 'accounts.ts'), 'utf8');
    assert.ok(!accounts.includes('listUnifiedAccounts'), 'frontend listUnifiedAccounts must be gone');
    const users = fs.readFileSync(path.join(repoRoot, 'src', 'api', 'requests', 'users.ts'), 'utf8');
    assert.ok(!users.includes('getMyRatings'), 'frontend getMyRatings must be gone');
    const deviceHandlers = fs.readFileSync(
      path.join(repoRoot, 'server', 'services', 'device-accounts-handlers.ts'),
      'utf8',
    );
    assert.ok(
      deviceHandlers.includes('export async function listUnifiedAccounts'),
      'server listUnifiedAccounts handler must stay',
    );
    const sessionHandlers = fs.readFileSync(
      path.join(repoRoot, 'server', 'services', 'auth-session-handlers.ts'),
      'utf8',
    );
    assert.ok(sessionHandlers.includes('getMyRatings'), 'server getMyRatings handler must stay');
  });

  it('the dead alias is gone but the original stays, and the guards were replaced not removed', () => {
    const presence = fs.readFileSync(path.join(repoRoot, 'shared', 'presence.ts'), 'utf8');
    assert.ok(!presence.includes('refreshChatViewing'), 'dead alias refreshChatViewing must be gone');
    assert.ok(
      presence.includes('export function registerChatViewing'),
      'the original registerChatViewing must stay',
    );
    assert.ok(
      !fs.existsSync(path.join(repoRoot, 'src', 'lib', 'url.ts')),
      'src/lib/url.ts held only toSafeImageUrl — the file goes with it',
    );
    // الحارسان الميّتان استُبدلا لا أُزيلا: بديلاهما ما زالا حيّين.
    const auth = fs.readFileSync(path.join(repoRoot, 'server', 'middleware', 'auth.ts'), 'utf8');
    assert.ok(auth.includes('export function requirePermission'), 'requirePermission must stay');
    const inboxGuard = fs.readFileSync(path.join(repoRoot, 'server', 'middleware', 'inbox-guard.ts'), 'utf8');
    assert.ok(
      inboxGuard.includes('export function assertInboxDeviceAccess'),
      'assertInboxDeviceAccess must stay',
    );
    const authUsers = fs.readFileSync(path.join(repoRoot, 'server', 'db', 'auth-users.ts'), 'utf8');
    assert.ok(
      authUsers.includes('export async function authenticateUserAsync'),
      'authenticateUserAsync must stay',
    );
  });
});
