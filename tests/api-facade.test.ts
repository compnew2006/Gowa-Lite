import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 5، مهمة 5.2 (A6، A7) — حارس واجهتَي الواجهة الأمامية.
// كل طلبات وعقود API تُستورد عبر `src/api/client.ts` / `src/api/types.ts`؛
// لا استيراد مباشر من `@/api/requests/*` أو `@/api/contracts/*` خارج
// `src/api/` نفسه. وتنسيق قائمة المحادثات الموحدة يُعاد تصديره من واجهة
// خدمته `server/services/unified-chats-service.ts` لا من الـ route مباشرة.

const repoRoot = process.cwd();

const DIRECT_API_IMPORT =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]@\/api\/(requests|contracts)\/[^'"]+['"]/g;

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('api facades (phase 5, task 5.2 / A6, A7)', () => {
  it('has no direct @/api/requests/* or @/api/contracts/* import outside src/api/', () => {
    const offenders: string[] = [];
    for (const file of collectFiles(path.join(repoRoot, 'src'))) {
      if (file.startsWith(path.join(repoRoot, 'src', 'api') + path.sep)) continue;
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(DIRECT_API_IMPORT)) {
        offenders.push(`${path.relative(repoRoot, file)}: @/api/${match[1]}/...`);
      }
    }
    assert.deepEqual(offenders, [], 'direct @/api/requests|contracts imports bypassing the facades');
  });

  it('client.ts re-exports every module in src/api/requests/', () => {
    const facade = fs.readFileSync(path.join(repoRoot, 'src', 'api', 'client.ts'), 'utf8');
    const missing: string[] = [];
    for (const entry of fs.readdirSync(path.join(repoRoot, 'src', 'api', 'requests'))) {
      if (!entry.endsWith('.ts')) continue;
      const name = entry.slice(0, -3);
      if (!facade.includes(`from '@/api/requests/${name}'`)) missing.push(entry);
    }
    assert.deepEqual(missing, [], 'requests modules missing from src/api/client.ts');
  });

  it('types.ts re-exports every module in src/api/contracts/', () => {
    const facade = fs.readFileSync(path.join(repoRoot, 'src', 'api', 'types.ts'), 'utf8');
    const missing: string[] = [];
    for (const entry of fs.readdirSync(path.join(repoRoot, 'src', 'api', 'contracts'))) {
      if (!entry.endsWith('.ts')) continue;
      const name = entry.slice(0, -3);
      if (!facade.includes(`from '@/api/contracts/${name}'`)) missing.push(entry);
    }
    assert.deepEqual(missing, [], 'contracts modules missing from src/api/types.ts');
  });

  it('unified-chats-service.ts re-exports unified-chats-list.ts and no route imports it directly', () => {
    const facade = fs.readFileSync(
      path.join(repoRoot, 'server', 'services', 'unified-chats-service.ts'),
      'utf8',
    );
    assert.ok(
      facade.includes(`from './unified-chats-list.ts'`),
      'unified-chats-service.ts must re-export unified-chats-list.ts',
    );
    const offenders: string[] = [];
    for (const file of collectFiles(path.join(repoRoot, 'server'))) {
      if (file.endsWith('unified-chats-service.ts')) continue;
      const source = fs.readFileSync(file, 'utf8');
      if (/from\s+['"][^'"]*unified-chats-list\.ts['"]/.test(source)) {
        offenders.push(path.relative(repoRoot, file));
      }
    }
    assert.deepEqual(offenders, [], 'direct unified-chats-list.ts imports bypassing the service facade');
  });
});
