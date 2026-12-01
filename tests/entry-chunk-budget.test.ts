import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
import path from 'node:path';
import {describe, it} from 'node:test';

/**
 * Task 4.6 (R3) — entry-chunk budget guard.
 *
 * Baseline measured 2026-12-01 on main@efc844c + phases 0–3 (production
 * build, same machine): the entry chunk `dist/assets/index-*.js` is
 * 65,484 bytes raw / 18,492 bytes gzip — already under the 120 kB raw /
 * 40 kB gzip budget. (18,494 before the phase-4 review-fix round; the
 * dynamic i18n import in src/lib/http.ts moved it by 2 bytes.) So this task is the guard only (no lazy(AppShell)
 * split — the plan's step 2 says exactly that when the baseline is
 * under budget). The numbers are recorded here so a future regression
 * is visible in the test output, not just as pass/fail.
 *
 * Run `npm run build` first — this test reads dist/.
 */
export const ENTRY_CHUNK_BUDGET_RAW_BYTES = 120 * 1024;
export const ENTRY_CHUNK_BUDGET_GZIP_BYTES = 40 * 1024;

describe('Task 4.6 (R3) — entry chunk budget', () => {
  it('the entry chunk stays under 120 kB raw / 40 kB gzip', () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    assert.equal(
      fs.existsSync(indexHtml),
      true,
      'dist/index.html is missing — run "npm run build" before the entry-chunk budget test',
    );
    const html = fs.readFileSync(indexHtml, 'utf8');
    const match = /<script[^>]+src="([^"]+\.js)"/.exec(html);
    assert.ok(match, 'index.html must reference the entry script');
    const entryPath = path.join(distDir, match[1].replace(/^\//, ''));
    assert.equal(fs.existsSync(entryPath), true, `entry chunk missing: ${entryPath}`);
    const raw = fs.readFileSync(entryPath);
    const gzipped = gzipSync(raw);
    // The baseline is printed on every run so a creeping chunk is
    // visible before it trips the budget.
    console.log(`[entry-chunk] ${path.basename(entryPath)}: ${raw.length} bytes raw / ${gzipped.length} bytes gzip (budget ${ENTRY_CHUNK_BUDGET_RAW_BYTES} / ${ENTRY_CHUNK_BUDGET_GZIP_BYTES})`);
    assert.ok(
      raw.length <= ENTRY_CHUNK_BUDGET_RAW_BYTES,
      `entry chunk ${raw.length} bytes raw exceeds the ${ENTRY_CHUNK_BUDGET_RAW_BYTES} byte budget`,
    );
    assert.ok(
      gzipped.length <= ENTRY_CHUNK_BUDGET_GZIP_BYTES,
      `entry chunk ${gzipped.length} bytes gzip exceeds the ${ENTRY_CHUNK_BUDGET_GZIP_BYTES} byte budget`,
    );
  });
});
