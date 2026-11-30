import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 1 (arch-simplify): حارس نظافة الاعتماديات — يمنع عودة الحزم الأربع
// المحذوفة لعدم وجود أي استيراد لها:
//   @google/genai, motion, vite-plugin-singlefile, autoprefixer
// شرط على تحديثات الاعتماديات المستقبلية: أي تحديث يعيد إحداها — أو يضيف
// استيراداً لها في src/ أو server/ أو shared/ — يُسقِط هذا الاختبار.
// ملاحظة: المطابقة بالاسم الكامل فقط، فـ framer-motion و motion-dom و
// motion-utils حزم مختلفة ولا تُحتسَب عودةً لـ motion.

const FORBIDDEN = ['@google/genai', 'motion', 'vite-plugin-singlefile', 'autoprefixer'];

const repoRoot = process.cwd();

function isForbiddenSpecifier(specifier: string): boolean {
  return FORBIDDEN.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('dependency hygiene (arch-simplify phase 1)', () => {
  it('does not list any forbidden package in package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const declared = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]);
    for (const name of FORBIDDEN) {
      assert.ok(!declared.has(name), `forbidden package ${name} is back in package.json`);
    }
  });

  it('does not list any forbidden package in package-lock.json', () => {
    const lock = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'),
    ) as {
      packages?: Record<string, {dependencies?: Record<string, string>; devDependencies?: Record<string, string>}>;
      dependencies?: Record<string, unknown>;
    };
    const installed = new Set<string>();
    for (const [key, entry] of Object.entries(lock.packages ?? {})) {
      if (key === '') {
        for (const dep of Object.keys(entry.dependencies ?? {})) installed.add(dep);
        for (const dep of Object.keys(entry.devDependencies ?? {})) installed.add(dep);
      } else if (key.startsWith('node_modules/')) {
        installed.add(key.slice('node_modules/'.length));
      }
    }
    for (const dep of Object.keys(lock.dependencies ?? {})) installed.add(dep);
    for (const name of FORBIDDEN) {
      assert.ok(!installed.has(name), `forbidden package ${name} is back in package-lock.json`);
    }
  });

  it('has no import of a forbidden package in src/, server/ or shared/', () => {
    const specifierPattern = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
    const offenders: string[] = [];
    for (const dir of ['src', 'server', 'shared']) {
      for (const file of collectFiles(path.join(repoRoot, dir))) {
        const source = fs.readFileSync(file, 'utf8');
        for (const match of source.matchAll(specifierPattern)) {
          if (isForbiddenSpecifier(match[1])) {
            offenders.push(`${path.relative(repoRoot, file)} imports '${match[1]}'`);
          }
        }
      }
    }
    assert.deepEqual(offenders, []);
  });
});
