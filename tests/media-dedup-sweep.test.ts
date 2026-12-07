import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, it} from 'node:test';

/**
 * Task 3 (media dedup) — the periodic sweep.
 *
 * Walks an uploads dir, hashes new/changed files, links duplicates to
 * the canonical copy, and promotes a surviving copy when the canonical
 * was pruned. Skips files modified within 60 seconds (still being
 * written) and never throws: per-file errors are counted and logged.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 *
 * One DB is shared by all tests in this file, so each test must use
 * file content no other test uses: identical bytes share one SHA-256,
 * and the sweep would merge the tests' files into a single dedup group
 * (linking across the tests' temp dirs, and promoting across them).
 */
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-media-dedup-sweep-'));
const dbPath = path.join(tmpRoot, 'dedup.db');
process.env.GOWA_LITE_DB_PATH = dbPath;

// Files are backdated so the sweep does not treat them as recently
// modified; `touchRecent` undoes that for one file.
const OLD_AGE_MS = 10 * 60_000;

let dbMod: typeof import('../server/db.ts');
let runMediaDedupSweep: typeof import('../server/services/media-dedup.ts').runMediaDedupSweep;
let hashFile: typeof import('../server/services/media-dedup.ts').hashFile;
let findDedupFileByPath: typeof import('../server/db/media-dedup-repo.ts').findDedupFileByPath;
let findDedupFilesByHash: typeof import('../server/db/media-dedup-repo.ts').findDedupFilesByHash;

before(async () => {
  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();
  const service = await import('../server/services/media-dedup.ts');
  runMediaDedupSweep = service.runMediaDedupSweep;
  hashFile = service.hashFile;
  const repo = await import('../server/db/media-dedup-repo.ts');
  findDedupFileByPath = repo.findDedupFileByPath;
  findDedupFilesByHash = repo.findDedupFilesByHash;
});

after(() => {
  dbMod.closeDatabaseSafely();
  fs.rmSync(tmpRoot, {recursive: true, force: true});
});

let dirCounter = 0;

function makeTempDirWithFiles(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmpRoot, `sweep-${dirCounter++}-`));
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(dir, name);
    fs.mkdirSync(path.dirname(filePath), {recursive: true});
    fs.writeFileSync(filePath, content);
    touchOld(filePath);
  }
  return dir;
}

function touchOld(filePath: string): void {
  const old = new Date(Date.now() - OLD_AGE_MS);
  fs.utimesSync(filePath, old, old);
}

function touchRecent(filePath: string): void {
  const now = new Date();
  fs.utimesSync(filePath, now, now);
}

it('links duplicates and reports bytes freed', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'same', 'b.jpg': 'same', 'c.jpg': 'other'});
  const r = await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(r.linked, 1);
  assert.equal(r.bytesFreed, 4);
  assert.equal(fs.statSync(path.join(dir, 'a.jpg')).ino, fs.statSync(path.join(dir, 'b.jpg')).ino);
});

it('dry-run links nothing and reports zero linked/freed', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'pair', 'b.jpg': 'pair'});
  const r = await runMediaDedupSweep({dir, dryRun: true});
  assert.equal(r.linked, 0);
  assert.equal(r.bytesFreed, 0);
  assert.notEqual(fs.statSync(path.join(dir, 'a.jpg')).ino, fs.statSync(path.join(dir, 'b.jpg')).ino);
});

it('skips files modified within 60 seconds', async () => {
  const dir = makeTempDirWithFiles({'fresh.jpg': 'skip', 'old.jpg': 'skip'});
  touchRecent(path.join(dir, 'fresh.jpg'));
  const r = await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(r.skippedRecent, 1);
  assert.equal(r.linked, 0);
});

it('re-hashes a file whose content changed under the same path', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'v1'});
  await runMediaDedupSweep({dir, dryRun: false});
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'v2-content');
  touchOld(path.join(dir, 'a.jpg'));
  const r = await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(r.hashed, 1);
  assert.equal(findDedupFileByPath(path.join(dir, 'a.jpg'))?.sha256, await hashFile(path.join(dir, 'a.jpg')));
});

it('promotes the next copy when the canonical was pruned', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'prmo', 'b.jpg': 'prmo'});
  await runMediaDedupSweep({dir, dryRun: false});
  fs.unlinkSync(path.join(dir, 'a.jpg')); // canonical gone
  await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(findDedupFileByPath(path.join(dir, 'b.jpg'))?.isCanonical, 1);
});

it('a concurrent sweep is a no-op', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'conc', 'b.jpg': 'conc'});
  const [r1, r2] = await Promise.all([
    runMediaDedupSweep({dir, dryRun: false}),
    runMediaDedupSweep({dir, dryRun: false}),
  ]);
  assert.equal([r1.linked, r2.linked].sort()[1], 1);
  assert.equal([r1.linked, r2.linked].sort()[0], 0);
});

it('prunes an orphan row whose sole copy was deleted', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'orphan'});
  await runMediaDedupSweep({dir, dryRun: false});
  assert.notEqual(findDedupFileByPath(path.join(dir, 'a.jpg')), undefined);
  fs.unlinkSync(path.join(dir, 'a.jpg')); // sole copy gone; no file of that hash reappears
  await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(findDedupFileByPath(path.join(dir, 'a.jpg')), undefined);
});

it('keeps a canonical for the old hash after content changes under the same path', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'chg-old', 'b.jpg': 'chg-old'});
  await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(findDedupFileByPath(path.join(dir, 'a.jpg'))?.isCanonical, 1);
  const oldHash = await hashFile(path.join(dir, 'b.jpg'));
  // Replace a.jpg's content via unlink + rewrite: after the first sweep
  // a.jpg and b.jpg share one inode, so an in-place write would change
  // b.jpg's bytes too.
  fs.unlinkSync(path.join(dir, 'a.jpg'));
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'chg-new-content');
  touchOld(path.join(dir, 'a.jpg'));
  await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(
    findDedupFileByPath(path.join(dir, 'a.jpg'))?.sha256,
    await hashFile(path.join(dir, 'a.jpg')),
  );
  const oldRows = findDedupFilesByHash(oldHash);
  assert.equal(oldRows.length, 1);
  assert.equal(oldRows[0].path, path.join(dir, 'b.jpg'));
  assert.equal(oldRows[0].isCanonical, 1);
});

it('leaves no dangling canonical row for the old hash when no copy survives', async () => {
  const dir = makeTempDirWithFiles({'solo.jpg': 'solo-old'});
  await runMediaDedupSweep({dir, dryRun: false});
  const oldHash = await hashFile(path.join(dir, 'solo.jpg'));
  fs.unlinkSync(path.join(dir, 'solo.jpg'));
  fs.writeFileSync(path.join(dir, 'solo.jpg'), 'solo-new-content');
  touchOld(path.join(dir, 'solo.jpg'));
  await runMediaDedupSweep({dir, dryRun: false});
  assert.equal(findDedupFilesByHash(oldHash).length, 0);
});
