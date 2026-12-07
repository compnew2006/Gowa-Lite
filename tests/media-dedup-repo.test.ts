import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, it} from 'node:test';

/**
 * Task 1 (media dedup) — the `media_dedup` table + index repo.
 *
 * One row per media file path, keyed by path, with its SHA-256 so the
 * periodic dedup job can find every file sharing a hash. `firstSeenAt`
 * is set on insert and kept on update; `updatedAt` is set on every
 * upsert.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-media-dedup-'));
const dbPath = path.join(tmpDir, 'dedup.db');
process.env.GOWA_LITE_DB_PATH = dbPath;

let dbMod: typeof import('../server/db.ts');
let upsertDedupFile: typeof import('../server/db/media-dedup-repo.ts').upsertDedupFile;
let findDedupFileByPath: typeof import('../server/db/media-dedup-repo.ts').findDedupFileByPath;
let findDedupFilesByHash: typeof import('../server/db/media-dedup-repo.ts').findDedupFilesByHash;
let findAllDedupFiles: typeof import('../server/db/media-dedup-repo.ts').findAllDedupFiles;
let deleteDedupFileByPath: typeof import('../server/db/media-dedup-repo.ts').deleteDedupFileByPath;
let setDedupCanonical: typeof import('../server/db/media-dedup-repo.ts').setDedupCanonical;

before(async () => {
  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();
  const repo = await import('../server/db/media-dedup-repo.ts');
  upsertDedupFile = repo.upsertDedupFile;
  findDedupFileByPath = repo.findDedupFileByPath;
  findDedupFilesByHash = repo.findDedupFilesByHash;
  findAllDedupFiles = repo.findAllDedupFiles;
  deleteDedupFileByPath = repo.deleteDedupFileByPath;
  setDedupCanonical = repo.setDedupCanonical;
});

after(() => {
  dbMod.closeDatabaseSafely();
  fs.rmSync(tmpDir, {recursive: true, force: true});
});

it('upserts by path and finds by hash', () => {
  upsertDedupFile({path: '/u/images/a.jpg', sha256: 'aa', sizeBytes: 10, mtimeMs: 1, isCanonical: 1});
  upsertDedupFile({path: '/u/images/b.jpg', sha256: 'aa', sizeBytes: 10, mtimeMs: 2, isCanonical: 0});
  assert.equal(findDedupFilesByHash('aa').length, 2);
  assert.equal(findDedupFileByPath('/u/images/a.jpg')?.isCanonical, 1);
});

it('re-upserting the same path updates it instead of duplicating', () => {
  upsertDedupFile({path: '/u/images/a.jpg', sha256: 'bb', sizeBytes: 20, mtimeMs: 3, isCanonical: 1});
  assert.equal(findDedupFilesByHash('bb').length, 1);
  assert.equal(findDedupFileByPath('/u/images/a.jpg')?.sha256, 'bb');
});

it('setDedupCanonical flips the canonical flag, delete removes the row', () => {
  setDedupCanonical('/u/images/a.jpg', false);
  assert.equal(findDedupFileByPath('/u/images/a.jpg')?.isCanonical, 0);
  setDedupCanonical('/u/images/a.jpg', true);
  assert.equal(findDedupFileByPath('/u/images/a.jpg')?.isCanonical, 1);
  deleteDedupFileByPath('/u/images/a.jpg');
  assert.equal(findDedupFileByPath('/u/images/a.jpg'), undefined);
  assert.equal(findDedupFilesByHash('bb').length, 0);
});

it('findAllDedupFiles lists every indexed row', () => {
  upsertDedupFile({path: '/u/images/c.jpg', sha256: 'cc', sizeBytes: 5, mtimeMs: 4, isCanonical: 1});
  upsertDedupFile({path: '/u/images/d.jpg', sha256: 'cc', sizeBytes: 5, mtimeMs: 5, isCanonical: 0});
  const all = findAllDedupFiles();
  assert.ok(all.some((row) => row.path === '/u/images/c.jpg'));
  assert.ok(all.some((row) => row.path === '/u/images/d.jpg'));
  // The 'aa' row for b.jpg from the first test is still indexed.
  assert.ok(all.some((row) => row.path === '/u/images/b.jpg'));
});
