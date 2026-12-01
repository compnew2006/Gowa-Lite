import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

/**
 * Task 4.7 (R9) — every @font-face in the built CSS must carry a
 * unicode-range (Arabic/Latin subsets), so weights 500/600/700 load
 * only the needed glyph subsets instead of the full WOFF2 files —
 * and font-display: swap must stay (non-blocking load).
 *
 * Run `npm run build` first — this test reads dist/assets/*.css.
 */
describe('Task 4.7 (R9) — font subsets', () => {
  it('every @font-face in the built CSS has unicode-range and font-display: swap', () => {
    const assetsDir = path.resolve(process.cwd(), 'dist', 'assets');
    assert.equal(fs.existsSync(assetsDir), true, 'dist/assets is missing — run "npm run build" first');
    const cssFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.css'));
    assert.ok(cssFiles.length > 0, 'no built CSS found in dist/assets');
    const faces: string[] = [];
    for (const file of cssFiles) {
      const css = fs.readFileSync(path.join(assetsDir, file), 'utf8');
      for (const match of css.matchAll(/@font-face\s*\{[^}]*\}/g)) faces.push(match[0]);
    }
    assert.ok(faces.length >= 9, `expected at least 9 @font-face rules, found ${faces.length}`);
    for (const face of faces) {
      const src = /src:\s*url\(([^)]+)\)/.exec(face)?.[1] ?? face.slice(0, 80);
      assert.ok(face.includes('unicode-range:'), `@font-face without unicode-range: ${src}`);
      assert.ok(face.includes('font-display:swap'), `@font-face without font-display: swap: ${src}`);
    }
    // The subsets must match the file they gate: Arabic faces carry the
    // Arabic range, Latin faces the Latin range. (The built CSS is
    // minified: U+0600-06FF becomes U+6?? and U+0000-00FF becomes U+??.)
    const arabicFaces = faces.filter((f) => f.includes('-arabic-arabic-'));
    const latinFaces = faces.filter((f) => f.includes('-arabic-latin-') || f.includes('jetbrains-mono-latin'));
    assert.ok(arabicFaces.length >= 4, `expected >= 4 Arabic faces, found ${arabicFaces.length}`);
    assert.ok(latinFaces.length >= 4, `expected >= 4 Latin faces, found ${latinFaces.length}`);
    for (const face of arabicFaces) {
      assert.ok(face.includes('U+0600') || face.includes('U+6??'), `Arabic face without the Arabic range: ${face.slice(0, 120)}`);
    }
    for (const face of latinFaces) {
      assert.ok(face.includes('U+0000') || face.includes('U+??'), `Latin face without the Latin range: ${face.slice(0, 120)}`);
    }
  });
});
