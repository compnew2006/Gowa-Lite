import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 5، مهمة 5.6 (A8) — حارس عزل المسار الأحادي القديم.
// امتداد لمهمة 0.3: أي كاتب `''` جديد يفشل هنا. المسار الأحادي معزول
// لا محذوف — قرار المالك (ج): الإسقاط بعد استقرار بوابتين، والتاريخ
// موثق على الثابت نفسه في `shared/gateway-identity.ts`.
//
// اللقطات أدناه هي المواقع المعروفة الوحيدة؛ أي موقع جديد = تراجع
// يعيد فتح الكتابة الأحادية. العدّ لكل ملف (لا أرقام الأسطر) حتى لا
// يكسر الاختبارَ إعادةُ تنسيق لا علاقة لها بالمسار.

const repoRoot = process.cwd();

// المعاملات الافتراضية `= TRANSITIONAL_CONNECTION_ID` المعروفة —
// ملف → عدد. أي ملف آخر أو عدد مختلف = معامل افتراضي جديد.
const KNOWN_DEFAULT_PARAMS = new Map<string, number>([
  ['server/media-access.ts', 2],
  ['server/services/group-directory.ts', 3],
  ['server/services/inbox-media.ts', 3],
]);

// مواقع `connection_id: ''` / `connectionId: ''` (أو الثابت) في
// `server/` — كلها بدائل قراءة في الذاكرة (parse fallback / كائن
// افتراضي / قائمة استعلام)، لا كتابة في قاعدة البيانات. ملف → عدد.
const KNOWN_SERVER_EMPTY_LITERALS = new Map<string, number>([
  ['server/db/config-repo.ts', 1],
  ['server/db/scoped-read.ts', 1],
  ['server/db/lifecycle-assignments.ts', 1],
  ['server/rbac.ts', 1],
]);

const DEFAULT_PARAM =
  /\b[A-Za-z_$][A-Za-z0-9_$]*:\s*string\s*=\s*TRANSITIONAL_CONNECTION_ID\b/g;
const EMPTY_CONNECTION_LITERAL =
  /\bconnection(?:_id|Id):\s*(?:''|TRANSITIONAL_CONNECTION_ID)/g;

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function countPerFile(pattern: RegExp, roots: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const root of roots) {
    for (const file of collectFiles(root)) {
      const source = fs.readFileSync(file, 'utf8');
      const n = [...source.matchAll(pattern)].length;
      if (n > 0) counts.set(path.relative(repoRoot, file), n);
    }
  }
  return counts;
}

describe('legacy path isolation (phase 5, task 5.6 / A8)', () => {
  it('TRANSITIONAL_CONNECTION_ID is defined once, in the isolated deprecated module', () => {
    const definitions: string[] = [];
    for (const root of [
      path.join(repoRoot, 'server'),
      path.join(repoRoot, 'src'),
      path.join(repoRoot, 'shared'),
    ]) {
      for (const file of collectFiles(root)) {
        const source = fs.readFileSync(file, 'utf8');
        if (/TRANSITIONAL_CONNECTION_ID\s*=/.test(source)) {
          definitions.push(path.relative(repoRoot, file));
        }
      }
    }
    assert.deepEqual(definitions, ['shared/gateway-identity.ts']);
    const identity = fs.readFileSync(path.join(repoRoot, 'shared', 'gateway-identity.ts'), 'utf8');
    assert.ok(identity.includes('@deprecated'), 'the constant must carry a @deprecated marker');
    assert.ok(
      identity.replace(/\s+/g, ' ').replace(/\/\/\s*/g, '').includes('after two gateways stabilize'),
      'the constant must document the drop date (owner decision ج)',
    );
  });

  it('no new = TRANSITIONAL_CONNECTION_ID default parameter outside the snapshot', () => {
    const counts = countPerFile(DEFAULT_PARAM, [
      path.join(repoRoot, 'server'),
      path.join(repoRoot, 'src'),
      path.join(repoRoot, 'shared'),
    ]);
    assert.deepEqual(
      Object.fromEntries(counts),
      Object.fromEntries(KNOWN_DEFAULT_PARAMS),
      'a new default parameter keeps the legacy path alive — add it to the snapshot only with a review',
    );
  });

  it('no new server-side empty-connection literal outside the snapshot', () => {
    const counts = countPerFile(EMPTY_CONNECTION_LITERAL, [path.join(repoRoot, 'server')]);
    assert.deepEqual(
      Object.fromEntries(counts),
      Object.fromEntries(KNOWN_SERVER_EMPTY_LITERALS),
      'a new server-side \'\' connection literal is a new legacy writer — add it to the snapshot only with a review',
    );
  });

  it('no SQL statement writes an empty connection id', () => {
    const offenders: string[] = [];
    for (const file of collectFiles(path.join(repoRoot, 'server'))) {
      const source = fs.readFileSync(file, 'utf8');
      if (/SET\s+connection_id\s*=\s*''/.test(source)) {
        offenders.push(`${path.relative(repoRoot, file)}: SET connection_id = ''`);
      }
      // INSERT column/value positions: a '' (or the constant) in the
      // connection_id slot is a new legacy writer. Other columns may
      // legitimately hold '' — only the connection_id slot counts.
      for (const m of source.matchAll(
        /INSERT\s+INTO\s+\S+\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)/gs,
      )) {
        const cols = m[1].split(',').map((c) => c.trim());
        const vals = m[2].split(',').map((v) => v.trim());
        if (cols.length !== vals.length) {
          offenders.push(
            `${path.relative(repoRoot, file)}: unparseable INSERT — review manually: ${m[0].slice(0, 80)}`,
          );
          continue;
        }
        for (let i = 0; i < cols.length; i += 1) {
          if (cols[i] === 'connection_id' && (vals[i] === "''" || vals[i] === 'TRANSITIONAL_CONNECTION_ID')) {
            offenders.push(`${path.relative(repoRoot, file)}: INSERT writes '' into connection_id`);
          }
        }
      }
    }
    assert.deepEqual(offenders, [], 'a SQL write of an empty connection id creates new legacy rows');
  });

  it('the boot migration is gated on single-gateway state, else skipped with a log line', () => {
    const serverTs = fs.readFileSync(path.join(repoRoot, 'server.ts'), 'utf8');
    const gateAt = serverTs.indexOf('hasSingleGatewayState()');
    const migrateAt = serverTs.indexOf('migrateSingleGatewayToFirstConnection()');
    assert.ok(gateAt !== -1, 'server.ts must gate the migration on hasSingleGatewayState()');
    assert.ok(migrateAt !== -1, 'server.ts must still call migrateSingleGatewayToFirstConnection()');
    assert.ok(gateAt < migrateAt, 'the gate must run before the migration call');
    assert.ok(
      serverTs.includes('[migration] skipped — no single-gateway state'),
      'the gate must log the skip',
    );
    const migrate = fs.readFileSync(
      path.join(repoRoot, 'server', 'db', 'migrate-multi-gateway.ts'),
      'utf8',
    );
    assert.ok(
      migrate.includes('export function hasSingleGatewayState()'),
      'the gate helper must exist in migrate-multi-gateway.ts',
    );
  });
});
