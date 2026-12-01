import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 5، مهمة 5.1 (A1) — حارس واجهة قاعدة البيانات.
// كل مستودع يُستورد عبر واجهة `server/db.ts` الواحدة؛ لا استيراد مباشر
// من `server/db/*` خارج `server/db/` نفسه.
//
// الاستثناء الوحيد الموثق: `server/db/migrate-multi-gateway.ts` لا يُعاد
// تصديره من الواجهة، لأنه يستورد `../gowa-client.ts` الذي يستورد بدوره
// `./db.ts` — إعادة تصديره كانت ستصنع دورة استيراد قيمة
// (db.ts ← migrate-multi-gateway.ts ← gowa-client.ts ← db.ts) يمنعها
// اختبار `tests/import-cycles.test.ts` (مهمة 5.9). موضعه موثق في
// `server/db.ts` نفسه؛ مهمة 5.4 قررت التوثيق بدل النقل إلى مجلد
// ترحيلات (النقل كان سيغيّر ~9 مستوردين دون فائدة حجم).

const repoRoot = process.cwd();

// الملفات المستثناة من إعادة التصدير عبر الواجهة، مع السبب الموثق.
const FACADE_EXCLUSIONS = new Map<string, string>([
  [
    'migrate-multi-gateway.ts',
    'value import cycle: imports ../gowa-client.ts which imports ./db.ts',
  ],
]);

const DIRECT_DB_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.\.\/db\/[^'"]+)['"]/g;
const DIRECT_SERVER_DB_IMPORT =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.\/server\/db\/[^'"]+)['"]/g;

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('db facade (phase 5, task 5.1 / A1)', () => {
  it('has no direct ../db/* import outside server/db/', () => {
    const offenders: string[] = [];
    for (const file of collectFiles(path.join(repoRoot, 'server'))) {
      if (file.startsWith(path.join(repoRoot, 'server', 'db') + path.sep)) continue;
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(DIRECT_DB_IMPORT)) {
        offenders.push(`${path.relative(repoRoot, file)}: ${match[1]}`);
      }
    }
    assert.deepEqual(offenders, [], 'direct ../db/* imports bypassing server/db.ts');
  });

  it('re-exports every module in server/db/ except the documented exclusions', () => {
    const facade = fs.readFileSync(path.join(repoRoot, 'server', 'db.ts'), 'utf8');
    // المرحلة 5، مهمة 5.4 (A4) — تغطية متعدية: وحدات التقسيم الفرعية
    // (مثل `lifecycle-assignments.ts`) لا تُعاد تصديرها من `server/db.ts`
    // مباشرة، بل من واجهة المستودع الأم (مثل `lifecycle-repo.ts`) التي
    // تُعاد تصديرها هي من `server/db.ts`. الوصول عبر الرسم البياني
    // لإعادة التصدير كله يعدّ تغطية.
    const facadeModules = new Set<string>();
    for (const entry of fs.readdirSync(path.join(repoRoot, 'server', 'db'))) {
      if (!entry.endsWith('.ts')) continue;
      if (FACADE_EXCLUSIONS.has(entry)) continue;
      if (facade.includes(`from './db/${entry}'`)) facadeModules.add(entry);
    }
    // إغلاق متعدٍ: كرر التوسع حتى الثبات، فالوحدات الفرعية قد تستورد
    // بعضها بعضاً (مثل `lifecycle-events.ts` ← `lifecycle-assignments.ts`).
    let grew = true;
    while (grew) {
      grew = false;
      for (const module of [...facadeModules]) {
        const source = fs.readFileSync(path.join(repoRoot, 'server', 'db', module), 'utf8');
        for (const match of source.matchAll(/from '\.\/([a-z0-9-]+\.ts)'/g)) {
          if (!facadeModules.has(match[1])) {
            facadeModules.add(match[1]);
            grew = true;
          }
        }
      }
    }
    const missing: string[] = [];
    for (const entry of fs.readdirSync(path.join(repoRoot, 'server', 'db'))) {
      if (!entry.endsWith('.ts')) continue;
      if (FACADE_EXCLUSIONS.has(entry)) continue;
      if (!facadeModules.has(entry)) missing.push(entry);
    }
    assert.deepEqual(missing, [], 'modules in server/db/ missing from the server/db.ts facade (directly or transitively)');
    // الاستثناءات نفسها يجب أن تبقى موثقة في الواجهة، لا صامتة
    // (المقارنة بعد توحيد المسافات البيضاء وإزالة علامات التعليق، لأن
    // التعليق قد يكسر السطر).
    const flatFacade = facade.replace(/\s+/g, ' ').replace(/\/\/\s*/g, '');
    for (const [file, reason] of FACADE_EXCLUSIONS) {
      assert.ok(
        flatFacade.includes(file) && flatFacade.includes(reason.split(':')[0]),
        `facade must document the exclusion of ${file} (${reason})`,
      );
    }
  });

  it('has no direct ./server/db/* import in server.ts except migrate-multi-gateway', () => {
    const source = fs.readFileSync(path.join(repoRoot, 'server.ts'), 'utf8');
    const offenders: string[] = [];
    for (const match of source.matchAll(DIRECT_SERVER_DB_IMPORT)) {
      if (match[1] === './server/db/migrate-multi-gateway.ts') continue;
      offenders.push(match[1]);
    }
    assert.deepEqual(offenders, [], 'direct ./server/db/* imports in server.ts bypassing the facade');
  });
});
