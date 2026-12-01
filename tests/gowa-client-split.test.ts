import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 5، مهمة 5.5 (A5) — حارس تقسيم `server/gowa-client.ts`.
// الواجهة `server/gowa-client.ts` رفيعة تعيد التصدير فقط؛ التنفيذ في
// `server/gowa/` حسب المسؤولية، ولا استيراد مباشر من `server/gowa/*`
// خارج المجلد نفسه والواجهة.

const repoRoot = process.cwd();

// صادرات داخلية لمجلد `server/gowa/` فقط — تُصدَّر ليعبر بها بين
// وحداته، ولا تنتمي إلى السطح العام للواجهة.
const INTERNAL_ONLY = new Map<string, Set<string>>([
  ['config.ts', new Set(['FetchConfigOptions', 'resolveFetchConfig', 'stampConnectionId'])],
  ['url-validation.ts', new Set(['isMetadataOrLinkLocalHost', 'isPrivateIpAddress'])],
  ['auth.ts', new Set(['buildAuthHeader'])],
]);

// السطح العام الأصلي لـ `server/gowa-client.ts` قبل التقسيم —
// تثبيت صريح: حذف صادر عام دون حذف تصدير وحدته لا يكشفه اختبار
// إعادة التصدير وحده.
const EXPECTED_PUBLIC = [
  'GowaError',
  'GowaEnvelope',
  'GowaDeviceState',
  'GowaDevice',
  'GowaAppInfo',
  'GowaChatInfo',
  'GowaReactionInfo',
  'GowaMessageInfo',
  'GowaPagination',
  'GowaLoginQr',
  'GowaPairCode',
  'GowaDeviceStatus',
  'GowaDownloadedMedia',
  'GowaAvatarInfo',
  'validateGowaUrl',
  'resolveSafeGowaConfig',
  'resolveConnectionConfig',
  'gowaFetch',
  'gowaFetchRaw',
  'gowaFetchBinary',
  'probeGowa',
  'fetchPublicAvatarImage',
];

const DIRECT_GOWA_IMPORT =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](?:\.{1,2}\/)+gowa\/[^'"]+['"]/g;

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** أسماء الصادرات المعلنة مباشرة في مصدر وحدة (`export function X` ...). */
function moduleExports(source: string): string[] {
  const names: string[] = [];
  for (const m of source.matchAll(
    /export\s+(?:function|interface|type|const|class|enum|abstract\s+class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  )) {
    names.push(m[1]);
  }
  return names;
}

/** أسماء إعادة التصدير في الواجهة: الاسم → ملف المصدر. */
function facadeReExports(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(
    /export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]\.\/gowa\/([a-z0-9-]+\.ts)['"]/g,
  )) {
    for (const raw of m[1].split(',')) {
      const name = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
      if (name) out.set(name, m[2]);
    }
  }
  const gowaError = source.match(/export\s+\{GowaError\}\s+from\s+['"]\.\/errors\.ts['"]/);
  if (gowaError) out.set('GowaError', 'errors.ts');
  return out;
}

describe('gowa-client split (phase 5, task 5.5 / A5)', () => {
  it('facade re-exports every module export except the documented internal-only set', () => {
    const facade = fs.readFileSync(path.join(repoRoot, 'server', 'gowa-client.ts'), 'utf8');
    const reExports = facadeReExports(facade);
    const missing: string[] = [];
    const leaked: string[] = [];
    for (const entry of fs.readdirSync(path.join(repoRoot, 'server', 'gowa'))) {
      if (!entry.endsWith('.ts')) continue;
      const source = fs.readFileSync(path.join(repoRoot, 'server', 'gowa', entry), 'utf8');
      const internal = INTERNAL_ONLY.get(entry) ?? new Set<string>();
      for (const name of moduleExports(source)) {
        if (internal.has(name)) {
          if (reExports.has(name)) leaked.push(`${entry}: ${name}`);
          continue;
        }
        if (!reExports.has(name) || reExports.get(name) !== entry) {
          missing.push(`${entry}: ${name}`);
        }
      }
    }
    assert.deepEqual(missing, [], 'module exports missing from the gowa-client facade');
    assert.deepEqual(leaked, [], 'internal-only exports must not leak into the facade');
  });

  it('keeps the original public surface', () => {
    const facade = fs.readFileSync(path.join(repoRoot, 'server', 'gowa-client.ts'), 'utf8');
    const reExports = facadeReExports(facade);
    const missing = EXPECTED_PUBLIC.filter((name) => !reExports.has(name));
    assert.deepEqual(missing, [], 'public names lost in the split');
    assert.equal(reExports.size, EXPECTED_PUBLIC.length, 'no extra public names added by the split');
  });

  it('has no direct server/gowa/* import outside server/gowa/ and the facade', () => {
    const offenders: string[] = [];
    const roots = [
      path.join(repoRoot, 'server'),
      path.join(repoRoot, 'src'),
      path.join(repoRoot, 'shared'),
      path.join(repoRoot, 'tests'),
    ];
    for (const root of roots) {
      for (const file of collectFiles(root)) {
        if (file.startsWith(path.join(repoRoot, 'server', 'gowa') + path.sep)) continue;
        if (file === path.join(repoRoot, 'server', 'gowa-client.ts')) continue;
        const source = fs.readFileSync(file, 'utf8');
        for (const match of source.matchAll(DIRECT_GOWA_IMPORT)) {
          offenders.push(`${path.relative(repoRoot, file)}: ${match[0]}`);
        }
      }
    }
    assert.deepEqual(offenders, [], 'direct server/gowa/* imports bypassing server/gowa-client.ts');
  });

  it('facade is thin: re-exports only, no imports and no function bodies', () => {
    const facade = fs.readFileSync(path.join(repoRoot, 'server', 'gowa-client.ts'), 'utf8');
    assert.ok(!/^import\s/m.test(facade), 'facade must not import anything');
    assert.ok(!/\bfunction\s+[A-Za-z_$]/.test(facade), 'facade must not define functions');
    assert.ok(!/\bconst\s+[A-Za-z_$]+\s*=/.test(facade), 'facade must not define values');
  });
});
