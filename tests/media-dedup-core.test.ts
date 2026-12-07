import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, it} from 'node:test';
import {hashFile, linkDuplicateToCanonical} from '../server/services/media-dedup.ts';

// Task 2 — Hash + link core. Temp dirs only, no DB.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-media-dedup-core-'));
after(() => fs.rmSync(tmpDir, {recursive: true, force: true}));

let counter = 0;
function writeTempFile(content: string): string {
  const filePath = path.join(tmpDir, `file-${counter++}.bin`);
  fs.writeFileSync(filePath, content);
  return filePath;
}

it('hashes a file to its known SHA-256', async () => {
  const f = writeTempFile('hello');
  assert.equal(await hashFile(f), '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
});
it('links a duplicate to the canonical copy (same inode, same bytes)', async () => {
  const a = writeTempFile('same-bytes'); const b = writeTempFile('same-bytes');
  const r = linkDuplicateToCanonical(b, a);
  assert.equal(r.linked, true);
  assert.equal(fs.statSync(a).ino, fs.statSync(b).ino);
  assert.equal(fs.readFileSync(b, 'utf8'), 'same-bytes');
});
it('missing canonical leaves the duplicate untouched', () => {
  const b = writeTempFile('keep-me');
  const r = linkDuplicateToCanonical(b, '/no/such/canonical.jpg');
  assert.equal(r.linked, false);
  assert.equal(fs.readFileSync(b, 'utf8'), 'keep-me');
});
it('size mismatch leaves the duplicate untouched', () => {
  const a = writeTempFile('short'); const b = writeTempFile('much-longer-content');
  assert.equal(linkDuplicateToCanonical(b, a).linked, false);
  assert.equal(fs.readFileSync(b, 'utf8'), 'much-longer-content');
});
it('same-size different-content leaves the duplicate untouched', () => {
  const a = writeTempFile('content-one'); const b = writeTempFile('content-two');
  const r = linkDuplicateToCanonical(b, a);
  assert.equal(r.linked, false);
  assert.equal(fs.readFileSync(b, 'utf8'), 'content-two');
  assert.equal(fs.readFileSync(a, 'utf8'), 'content-one');
  assert.notEqual(fs.statSync(a).ino, fs.statSync(b).ino);
});
it('same-inode early return: same path and already-linked file', () => {
  const f = writeTempFile('keep-me-intact');
  assert.equal(linkDuplicateToCanonical(f, f).linked, true);
  assert.equal(fs.readFileSync(f, 'utf8'), 'keep-me-intact');
  const a = writeTempFile('same-bytes'); const b = writeTempFile('same-bytes');
  assert.equal(linkDuplicateToCanonical(b, a).linked, true);
  assert.equal(linkDuplicateToCanonical(b, a).linked, true);
  assert.equal(fs.statSync(a).ino, fs.statSync(b).ino);
  assert.equal(fs.readFileSync(b, 'utf8'), 'same-bytes');
});
