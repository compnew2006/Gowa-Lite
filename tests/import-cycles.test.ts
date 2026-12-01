import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

// المرحلة 5، مهمة 5.9 (A3) — حارس دورتَي الاستيراد الساكنتين.
// قاعدة: صفر دورات قيمة على حواف `import` — حافة `import type`
// (بما فيها `import {type X}` داخل الأقواس) لا تُغلق دورة، لأنها
// تُمحى زمن التشغيل مع `isolatedModules: true`.
//
// حواف إعادة التصدير (`export ... from`) تُتتبع منفصلة: هي تمرير
// لا يقرأ ربطاً أثناء تقييم الوحدة، فلا تسبب خطر TDZ — لكنها
// تُغلق دورتين شكلياً عبر واجهات إعادة تصدير نقية، وهما مثبّتتان
// في اللقطة أدناه؛ أي دورة ثالثة أو عضو جديد = مراجعة.
//
// الحافتان المثبّتتان صراحةً (إحداهما تغلق كل دورة):
// - `messages-unread.ts` ← `auth-repo.ts` كنوع فقط (`PublicUser`)
// - `chat-sync.ts` ← `ws-bridge.ts` كنوع فقط (`GowaUpstreamEvent`)
// إن صارت إحداهما استيراد قيمة، عادت الدورة التشغيلية.

const repoRoot = process.cwd();

type EdgeKind = 'import-value' | 'import-type' | 'export-value' | 'export-type';

interface Graph {
  valueImports: Map<string, Set<string>>;
  allValue: Map<string, Set<string>>;
  kinds: Map<string, EdgeKind>;
}

const IMPORT_STMT =
  /^[ \t]*import[ \t]+(type[ \t]+)?([\s\S]*?)[ \t]*from[ \t]*['"]([^'"]+)['"]/gm;
const EXPORT_FROM =
  /^[ \t]*export[ \t]+(type[ \t]+)?(?:\*[ \t]*from[ \t]*|\{([^}]*)\}[ \t]*from[ \t]*)['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORT = /\bimport[ \t]*\([ \t]*['"]([^'"]+)['"][ \t]*\)/g;

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function resolveImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.normalize(path.join(path.dirname(fromFile), specifier));
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    base,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(repoRoot, candidate);
    }
  }
  return null;
}

/** `import {type A, type B}` كله أنواع؛ أي اسم قيمة يجعله استيراد قيمة. */
function namedImportsAreAllType(clause: string): boolean {
  const trimmed = clause.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('{')) {
    const inner = trimmed.slice(1, trimmed.lastIndexOf('}')).trim();
    if (!inner) return true;
    return inner
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .every((part) => part.startsWith('type '));
  }
  if (trimmed.startsWith('*')) return false;
  return false;
}

function buildGraph(): Graph {
  const files = [
    ...collectFiles(path.join(repoRoot, 'server')),
    ...collectFiles(path.join(repoRoot, 'shared')),
    path.join(repoRoot, 'server.ts'),
  ];
  const valueImports = new Map<string, Set<string>>();
  const allValue = new Map<string, Set<string>>();
  const kinds = new Map<string, EdgeKind>();
  const add = (map: Map<string, Set<string>>, from: string, to: string) => {
    if (!map.has(from)) map.set(from, new Set());
    map.get(from)!.add(to);
  };
  for (const file of files) {
    const rel = path.relative(repoRoot, file);
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(IMPORT_STMT)) {
      const target = resolveImport(file, match[3]);
      if (!target) continue;
      const isType = Boolean(match[1]) || namedImportsAreAllType(match[2]);
      kinds.set(`${rel} -> ${target}`, isType ? 'import-type' : 'import-value');
      if (!isType) {
        add(valueImports, rel, target);
        add(allValue, rel, target);
      }
    }
    for (const match of source.matchAll(EXPORT_FROM)) {
      const target = resolveImport(file, match[3]);
      if (!target) continue;
      let isType = Boolean(match[1]);
      if (match[2] !== undefined) {
        const names = match[2]
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean);
        if (names.length > 0 && names.every((name) => name.startsWith('type '))) {
          isType = true;
        }
      }
      kinds.set(`${rel} -> ${target}`, isType ? 'export-type' : 'export-value');
      if (!isType) add(allValue, rel, target);
    }
    for (const match of source.matchAll(DYNAMIC_IMPORT)) {
      const target = resolveImport(file, match[1]);
      if (!target) continue;
      kinds.set(`${rel} -> ${target}`, 'import-value');
      add(valueImports, rel, target);
      add(allValue, rel, target);
    }
  }
  return {valueImports, allValue, kinds};
}

/** Tarjan SCC — يعيد المكونات ذات أكثر من عقدة (دورة). */
function findCycles(graph: Map<string, Set<string>>): string[][] {
  const nodes = new Set<string>();
  for (const [from, tos] of graph) {
    nodes.add(from);
    for (const to of tos) nodes.add(to);
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;
  const strongconnect = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of [...(graph.get(v) ?? [])].sort()) {
      if (!index.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const component: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1) cycles.push(component.sort());
    }
  };
  for (const v of [...nodes].sort()) {
    if (!index.has(v)) strongconnect(v);
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

// لقطة الدورتين الشكليتين المغلقتين بإعادة تصدير فقط (مهمة 5.9).
// أي عضو جديد أو دورة ثالثة = مراجعة قبل الدمج.
const KNOWN_REEXPORT_CYCLES: string[][] = [
  [
    'server/db/chat-device-states.ts',
    'server/db/chat-lists.ts',
    'server/db/chat-preferences.ts',
    'server/db/chat-states-repo.ts',
    'server/db/config-repo.ts',
    'server/db/gateway-registry-repo.ts',
    'server/db/messages-cached.ts',
    'server/db/messages-previews.ts',
    'server/db/messages-read-repo.ts',
    'server/db/messages-repo.ts',
    'server/db/messages-unread.ts',
    'server/db/messages-watermarks.ts',
    'server/db/scoped-read.ts',
  ],
  ['server/services/unified-chats-list.ts', 'server/services/unified-chats-service.ts'],
];

describe('import cycles (phase 5, task 5.9 / A3)', () => {
  it('has zero value-import cycles (import type edges do not close a cycle)', () => {
    const {valueImports} = buildGraph();
    const cycles = findCycles(valueImports);
    assert.deepEqual(cycles, [], 'a value-import cycle is a runtime (TDZ) hazard — break it by moving the shared type to shared/ or server/types.ts');
  });

  it('pins the two import type edges that close the known cycles', () => {
    const {kinds} = buildGraph();
    assert.equal(
      kinds.get('server/db/messages-unread.ts -> server/db/auth-repo.ts'),
      'import-type',
      'messages-unread must import PublicUser from auth-repo as a type only — a value import reopens the repo cycle',
    );
    assert.equal(
      kinds.get('server/services/chat-sync.ts -> server/ws-bridge.ts'),
      'import-type',
      'chat-sync must import GowaUpstreamEvent from ws-bridge as a type only — a value import reopens the bridge cycle',
    );
  });

  it('re-export-closed cycles are exactly the two known facade cycles', () => {
    const {allValue} = buildGraph();
    const cycles = findCycles(allValue);
    assert.deepEqual(
      cycles,
      KNOWN_REEXPORT_CYCLES,
      'a new re-export-closed cycle (or a new member) needs a review — the cycle must close through a pure re-export facade only',
    );
  });

  it('AGENTS.md documents the repository import rule', () => {
    const agents = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
    assert.ok(
      agents.includes('tests/import-cycles.test.ts'),
      'AGENTS.md must point at the import-cycles guard',
    );
    assert.ok(
      agents.replace(/`/g, '').replace(/\s+/g, ' ').toLowerCase().includes('repositories depend on connection.ts'),
      'AGENTS.md must state the repository import rule',
    );
  });
});
