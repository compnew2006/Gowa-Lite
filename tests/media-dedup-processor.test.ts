import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, it} from 'node:test';

/**
 * Task 4 (media dedup) — the periodic processor wiring.
 *
 * `startMediaDedupProcessor` mirrors `startDailyChatResetProcessor`: a
 * safeTick that runs the Task 3 sweep inside try/catch, a setTimeout
 * first tick after `startupDelayMs`, a setInterval tick every
 * `intervalMs`, both unref()-ed, returning a stop function that clears
 * both. `dir` defaults to `MEDIA_DEDUP_DIR` (else
 * `/opt/gowa-ui/uploads`); `dryRun` defaults to `MEDIA_DEDUP_DRY_RUN
 * === 'true'`. A missing dir logs `[media-dedup] dir missing,
 * skipping` and the tick returns without throwing.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 *
 * One DB is shared by all tests in this file, so each test must use
 * file content no other test uses: identical bytes share one SHA-256,
 * and the sweep would merge the tests' files into a single dedup group.
 */
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-media-dedup-processor-'));
const dbPath = path.join(tmpRoot, 'dedup.db');
process.env.GOWA_LITE_DB_PATH = dbPath;

// Files are backdated so the sweep does not treat them as recently
// modified (still being written).
const OLD_AGE_MS = 10 * 60_000;

let dbMod: typeof import('../server/db.ts');
let startMediaDedupProcessor: typeof import('../server/services/media-dedup.ts').startMediaDedupProcessor;
let hashFile: typeof import('../server/services/media-dedup.ts').hashFile;
let findDedupFileByPath: typeof import('../server/db/media-dedup-repo.ts').findDedupFileByPath;
let findDedupFilesByHash: typeof import('../server/db/media-dedup-repo.ts').findDedupFilesByHash;

before(async () => {
  dbMod = await import('../server/db.ts');
  dbMod.bootstrapSchema();
  const service = await import('../server/services/media-dedup.ts');
  startMediaDedupProcessor = service.startMediaDedupProcessor;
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
  const dir = fs.mkdtempSync(path.join(tmpRoot, `proc-${dirCounter++}-`));
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(dir, name);
    fs.mkdirSync(path.dirname(filePath), {recursive: true});
    fs.writeFileSync(filePath, content);
    const old = new Date(Date.now() - OLD_AGE_MS);
    fs.utimesSync(filePath, old, old);
  }
  return dir;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

it('runs the first tick after the startup delay and then on the interval', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'same', 'b.jpg': 'same'});
  const stop = startMediaDedupProcessor({dir, intervalMs: 50, startupDelayMs: 10});
  await sleep(120);
  stop();
  assert.equal(findDedupFilesByHash(await hashFile(path.join(dir, 'a.jpg'))).length, 2);
});

it('a missing dir skips cleanly without throwing', async () => {
  const logged: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  };
  try {
    const stop = startMediaDedupProcessor({dir: '/no/such/dir', intervalMs: 50, startupDelayMs: 10});
    await sleep(120);
    stop(); // no throw
  } finally {
    console.log = originalLog;
  }
  assert.ok(
    logged.some((line) => line.includes('[media-dedup] dir missing, skipping')),
    `expected the dir-missing skip log, got: ${logged.join(' | ')}`,
  );
});

it('stop() prevents further ticks', async () => {
  const dir = makeTempDirWithFiles({'a.jpg': 'x'});
  const stop = startMediaDedupProcessor({dir, intervalMs: 20, startupDelayMs: 10});
  stop();
  await sleep(100); // would have ticked twice if not stopped
  // Ruling P-4: assert an observable effect — the file was never
  // indexed, so no tick ran after stop().
  assert.equal(findDedupFileByPath(path.join(dir, 'a.jpg')), undefined);
});
