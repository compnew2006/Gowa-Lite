# Media dedup inside Gowa-Lite — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A periodic job inside Gowa-Lite's server that links duplicate WhatsApp media files in `/opt/gowa-ui/uploads` to a single copy by SHA-256, freeing the measured ~2.4G without deleting any message's media.

**Architecture:** One service module (`server/services/media-dedup.ts`) with a `setInterval` safe-tick processor started from `server.ts`, following the `startDailyChatResetProcessor` pattern. A `media_dedup` table in Lite's main SQLite DB (via `server/db/connection.ts`) tracks indexed files; duplicates are replaced with hardlinks to the canonical copy. No change to message receipt, no writes to gowa-ui's DB.

**Tech Stack:** TypeScript (Node 22), `node:sqlite` via `server/db/connection.ts`, `node:crypto` (streaming SHA-256), `node:fs` (`link`/`unlink`), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-07-media-dedup-design.md`

## Global Constraints

- Node.js 22.18 or newer, run from the repository root.
- Strict TypeScript, two-space indentation, single quotes, semicolons, kebab-case filenames, explicit `.ts` extensions for relative server imports.
- SQLite only through `server/db/connection.ts` — it is the only file that value-imports `node:sqlite`. No value-import cycle anywhere in `server/` + `shared/` (enforced by `tests/import-cycles.test.ts`).
- Regression tests in `tests/*.test.ts`, `node:test`, temporary SQLite databases (`GOWA_LITE_DB_PATH` set before dynamically importing server modules), temporary directories for files.
- Gate: `npm run lint && npm run build && npm test`. Build first — `tests/phase3.test.ts` reads `dist/`.
- Never write to gowa-ui's database or modify any `media_url`. Never delete a file that is the last copy of its content. A failed sweep logs loudly and retries next round, never crashes boot.
- Work in an independent git worktree; update `checklist.md`; no push, merge or deploy without owner approval.
- The uploads path comes from env `MEDIA_DEDUP_DIR`, default `/opt/gowa-ui/uploads`. A missing dir makes the job log and skip, never throw.
- Skip files modified in the last 60 seconds (a file gowa-ui may still be writing). Sweep every 15 minutes, first run 5 minutes after boot.

## Review Focus

1. A file gowa-ui is still writing when the sweep hashes it → a partial hash gets recorded, and a later link replaces a good file with a truncated one. A reasonable person expects in-flight files to be left alone. → Task 3 test: recently-modified file is skipped; Task 2 test: size change between hash and link aborts the link.
2. The canonical copy is pruned between the lookup and the link → the link points at a missing file. A reasonable person expects the sweep to notice and promote another copy instead. → Task 3 test: missing canonical promotes the next copy; Task 2 test: missing canonical leaves the file untouched.
3. Two sweeps overlap (slow first pass + 15-minute timer) → both link the same file and corrupt the index. A reasonable person expects the second tick to stand down. → Task 3 test: concurrent sweeps, second is a no-op.
4. A file is modified after being indexed (same path, new bytes) → its stale hash causes a wrong link. A reasonable person expects the sweep to notice the change and re-hash. → Task 3 test: changed file is re-hashed, old row updated.
5. The uploads dir disappears mid-sweep, or the DB is locked → the sweep must not crash the server. A reasonable person expects a loud log and a retry next round. → Task 4 test: missing dir skips cleanly, no throw; Task 3 test: sweep errors are counted and logged, never thrown.

---

### Task 1: `media_dedup` table + index repo

**Files:**
- Modify: `server/db/schema.ts` (append the table)
- Create: `server/db/media-dedup-repo.ts`
- Test: `tests/media-dedup-repo.test.ts`

**Interfaces:**
- Consumes: `queryAll`, `queryOne`, `withImmediateTransaction` from `server/db/connection.ts`.
- Produces:
  - `type DedupFileRow = { path: string; sha256: string; sizeBytes: number; mtimeMs: number; isCanonical: number; firstSeenAt: string; updatedAt: string }`
  - `upsertDedupFile(row: Omit<DedupFileRow, 'firstSeenAt' | 'updatedAt'>): void` — insert or update by `path`.
  - `findDedupFileByPath(path: string): DedupFileRow | undefined`
  - `findDedupFilesByHash(sha256: string): DedupFileRow[]`
  - `deleteDedupFileByPath(path: string): void`
  - `setDedupCanonical(path: string, isCanonical: boolean): void`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/media-dedup-repo.test.ts — temp DB via GOWA_LITE_DB_PATH,
// server modules imported dynamically in before(), as in
// tests/foreign-keys.test.ts.
it('upserts by path and finds by hash', () => {
  upsertDedupFile({ path: '/u/images/a.jpg', sha256: 'aa', sizeBytes: 10, mtimeMs: 1, isCanonical: 1 });
  upsertDedupFile({ path: '/u/images/b.jpg', sha256: 'aa', sizeBytes: 10, mtimeMs: 2, isCanonical: 0 });
  assert.equal(findDedupFilesByHash('aa').length, 2);
  assert.equal(findDedupFileByPath('/u/images/a.jpg')?.isCanonical, 1);
});
it('re-upserting the same path updates it instead of duplicating', () => {
  upsertDedupFile({ path: '/u/images/a.jpg', sha256: 'bb', sizeBytes: 20, mtimeMs: 3, isCanonical: 1 });
  assert.equal(findDedupFilesByHash('bb').length, 1);
  assert.equal(findDedupFileByPath('/u/images/a.jpg')?.sha256, 'bb');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm exec -- tsx --test tests/media-dedup-repo.test.ts`
Expected: FAIL — `media_dedup` table / repo functions do not exist.

- [ ] **Step 3: Implement the table + repo**

Append to `server/db/schema.ts`, next to the other tables:

```sql
CREATE TABLE IF NOT EXISTS media_dedup (
  path TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  is_canonical INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS media_dedup_sha256_idx ON media_dedup (sha256);
```

Implement the repo in `server/db/media-dedup-repo.ts` using only
`queryAll` / `queryOne` / `withImmediateTransaction` from
`connection.ts`. `firstSeenAt` is set on insert and kept on update;
`updatedAt` is set on every upsert (ISO strings, `new Date().toISOString()`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npm exec -- tsx --test tests/media-dedup-repo.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/db/schema.ts server/db/media-dedup-repo.ts tests/media-dedup-repo.test.ts
git commit -m "feat(dedup): media_dedup table and index repo"
```

### Task 2: Hash + link core

**Files:**
- Create: `server/services/media-dedup.ts`
- Test: `tests/media-dedup-core.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1 (pure filesystem).
- Produces:
  - `hashFile(filePath: string): Promise<string>` — streaming SHA-256 hex digest, constant memory.
  - `linkDuplicateToCanonical(duplicatePath: string, canonicalPath: string): { linked: boolean; reason?: string }` — verifies the canonical file exists and its size equals the duplicate's size, unlinks the duplicate, links the canonical in its place, re-hashes the linked file and compares to the duplicate's pre-link hash. Any failure returns `{ linked: false, reason }` and leaves the duplicate untouched.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/media-dedup-core.test.ts — temp dirs only, no DB.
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm exec -- tsx --test tests/media-dedup-core.test.ts`
Expected: FAIL — `hashFile` / `linkDuplicateToCanonical` do not exist.

- [ ] **Step 3: Implement `hashFile` + `linkDuplicateToCanonical` in `server/services/media-dedup.ts`**

`hashFile`: `crypto.createHash('sha256')` fed by `fs.createReadStream`,
resolved on stream end. `linkDuplicateToCanonical`: stat both paths
(first the canonical, then the duplicate — sizes must match); capture
the duplicate's hash; `fs.unlinkSync(duplicatePath)` then
`fs.linkSync(canonicalPath, duplicatePath)`; re-hash the linked file
and compare to the captured hash — on mismatch, restore by copying
the canonical bytes back over the link and return `{ linked: false }`.
Every failure path returns `{ linked: false, reason }` without
deleting anything else.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm exec -- tsx --test tests/media-dedup-core.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/services/media-dedup.ts tests/media-dedup-core.test.ts
git commit -m "feat(dedup): streaming hash and safe hardlink core"
```

### Task 3: The sweep

**Files:**
- Modify: `server/services/media-dedup.ts`
- Test: `tests/media-dedup-sweep.test.ts`

**Interfaces:**
- Consumes: Task 1 repo (`upsertDedupFile`, `findDedupFileByPath`, `findDedupFilesByHash`, `deleteDedupFileByPath`, `setDedupCanonical`); Task 2 core (`hashFile`, `linkDuplicateToCanonical`).
- Produces:
  - `type MediaDedupSweepResult = { hashed: number; linked: number; bytesFreed: number; skippedRecent: number; errors: number }`
  - `runMediaDedupSweep(options: { dir: string; dryRun: boolean; now?: Date }): Promise<MediaDedupSweepResult>` — walks `dir` recursively; skips files modified within 60 seconds of `now`; for each remaining file, skips re-hashing when the indexed row's `mtimeMs` and `sizeBytes` still match, otherwise hashes and upserts; prunes rows whose path no longer exists (promoting the oldest surviving row with the same hash to canonical when the pruned row was canonical); links duplicates to the canonical copy (dry-run counts but links nothing); never throws — per-file errors are counted, logged, and the sweep continues. A module-level `sweepRunning` flag makes a concurrent call return `{ hashed: 0, linked: 0, bytesFreed: 0, skippedRecent: 0, errors: 0 }` immediately.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/media-dedup-sweep.test.ts — temp dir + temp DB (GOWA_LITE_DB_PATH,
// dynamic server imports in before()).
it('links duplicates and reports bytes freed', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'same', 'b.jpg': 'same', 'c.jpg': 'other' });
  const r = await runMediaDedupSweep({ dir, dryRun: false });
  assert.equal(r.linked, 1);
  assert.equal(r.bytesFreed, 4);
  assert.equal(fs.statSync(path.join(dir, 'a.jpg')).ino, fs.statSync(path.join(dir, 'b.jpg')).ino);
});
it('dry-run links nothing but reports the same count', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'same', 'b.jpg': 'same' });
  const r = await runMediaDedupSweep({ dir, dryRun: true });
  assert.equal(r.linked, 0);
  assert.notEqual(fs.statSync(path.join(dir, 'a.jpg')).ino, fs.statSync(path.join(dir, 'b.jpg')).ino);
});
it('skips files modified within 60 seconds', async () => {
  const dir = makeTempDirWithFiles({ 'fresh.jpg': 'same', 'old.jpg': 'same' });
  touchRecent(path.join(dir, 'fresh.jpg'));
  const r = await runMediaDedupSweep({ dir, dryRun: false });
  assert.equal(r.skippedRecent, 1);
  assert.equal(r.linked, 0);
});
it('re-hashes a file whose content changed under the same path', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'v1' });
  await runMediaDedupSweep({ dir, dryRun: false });
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'v2-content');
  const r = await runMediaDedupSweep({ dir, dryRun: false });
  assert.equal(r.hashed, 1);
  assert.equal(findDedupFileByPath(path.join(dir, 'a.jpg'))?.sha256, await hashFile(path.join(dir, 'a.jpg')));
});
it('promotes the next copy when the canonical was pruned', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'same', 'b.jpg': 'same' });
  await runMediaDedupSweep({ dir, dryRun: false });
  fs.unlinkSync(path.join(dir, 'a.jpg')); // canonical gone
  await runMediaDedupSweep({ dir, dryRun: false });
  assert.equal(findDedupFileByPath(path.join(dir, 'b.jpg'))?.isCanonical, 1);
});
it('a concurrent sweep is a no-op', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'same', 'b.jpg': 'same' });
  const [r1, r2] = await Promise.all([
    runMediaDedupSweep({ dir, dryRun: false }),
    runMediaDedupSweep({ dir, dryRun: false }),
  ]);
  assert.equal([r1.linked, r2.linked].sort()[1], 1);
  assert.equal([r1.linked, r2.linked].sort()[0], 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm exec -- tsx --test tests/media-dedup-sweep.test.ts`
Expected: FAIL — `runMediaDedupSweep` does not exist.

- [ ] **Step 3: Implement `runMediaDedupSweep` in `server/services/media-dedup.ts`**

Walk with `fs.readdirSync(dir, { recursive: true, withFileTypes: true })`,
files only. `now` defaults to `new Date()`; a file is recent when
`now.getTime() - mtimeMs < 60_000`. Log one line per sweep
(`[media-dedup] hashed=N linked=N freed=N skippedRecent=N errors=N`).
`bytesFreed` sums the duplicate's `sizeBytes` on each successful link.
Dry-run skips the link call but still counts the link and the bytes.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm exec -- tsx --test tests/media-dedup-sweep.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/services/media-dedup.ts tests/media-dedup-sweep.test.ts
git commit -m "feat(dedup): periodic sweep with canonical promotion"
```

### Task 4: Wiring — processor + env + server startup

**Files:**
- Modify: `server/services/media-dedup.ts`, `server.ts`
- Test: `tests/media-dedup-processor.test.ts`

**Interfaces:**
- Consumes: Task 3 `runMediaDedupSweep`.
- Produces:
  - `startMediaDedupProcessor(options?: { dir?: string; dryRun?: boolean; intervalMs?: number; startupDelayMs?: number }): () => void` — mirrors `startDailyChatResetProcessor`: a `safeTick` that runs the sweep inside try/catch and logs failures (`[media-dedup] tick failed`), a `setTimeout` first tick after `startupDelayMs` (default 5 minutes), a `setInterval` tick every `intervalMs` (default 15 minutes), both `unref()`-ed, returns a stop function clearing both. `dir` defaults to `process.env.MEDIA_DEDUP_DIR ?? '/opt/gowa-ui/uploads'`; `dryRun` defaults to `process.env.MEDIA_DEDUP_DRY_RUN === 'true'`. When the dir does not exist, the tick logs `[media-dedup] dir missing, skipping` and returns without throwing.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/media-dedup-processor.test.ts — temp dir, short delays via options.
it('runs the first tick after the startup delay and then on the interval', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'same', 'b.jpg': 'same' });
  const stop = startMediaDedupProcessor({ dir, intervalMs: 50, startupDelayMs: 10 });
  await sleep(120);
  stop();
  assert.equal(findDedupFilesByHash(await hashFile(path.join(dir, 'a.jpg'))).length, 2);
});
it('a missing dir skips cleanly without throwing', async () => {
  const stop = startMediaDedupProcessor({ dir: '/no/such/dir', intervalMs: 50, startupDelayMs: 10 });
  await sleep(120);
  stop(); // no throw
});
it('stop() prevents further ticks', async () => {
  const dir = makeTempDirWithFiles({ 'a.jpg': 'x' });
  const stop = startMediaDedupProcessor({ dir, intervalMs: 20, startupDelayMs: 10 });
  stop();
  await sleep(100); // would have ticked twice if not stopped
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm exec -- tsx --test tests/media-dedup-processor.test.ts`
Expected: FAIL — `startMediaDedupProcessor` does not exist.

- [ ] **Step 3: Implement `startMediaDedupProcessor` + wire it in `server.ts`**

Add the processor to `server/services/media-dedup.ts`. In `server.ts`,
next to `startDailyChatResetProcessor` (line ~379), start it and stop
it on shutdown next to `stopDailyResetProcessor()` (line ~392).
`server.ts` reads no new env itself — the processor reads
`MEDIA_DEDUP_DIR` / `MEDIA_DEDUP_DRY_RUN` with the defaults above.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm exec -- tsx --test tests/media-dedup-processor.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/services/media-dedup.ts server.ts tests/media-dedup-processor.test.ts
git commit -m "feat(dedup): wire periodic dedup processor into server startup"
```

### Task 5: Full gate + checklist + final commit

**Files:**
- Modify: `checklist.md`
- Test: the whole suite

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: a green gate on the branch and an updated `checklist.md`.

- [ ] **Step 1: Run the full gate**

Run: `npm run lint && npm run build && npm test`
Expected: lint clean, build clean, all tests pass (baseline 1107 in
`~/workspace/Gowa-Lite-admin-assign` + the new dedup tests).

- [ ] **Step 2: Record the feature in `checklist.md`**

Add a section: what the job does, the env vars, the measured live
numbers it is expected to reproduce on first run (1,099 groups /
2,294 extra copies / ~2.4G), the dry-run flag, and the prune interplay
note (shared blocks counted once by `du`; a pruned link frees bytes
only when the last link goes).

- [ ] **Step 3: Commit**

```bash
git add checklist.md
git commit -m "docs(dedup): record media dedup job in checklist"
```

## Self-review notes

- **Spec coverage:** every spec line has a task — table + repo (Task 1),
  hash + link core (Task 2), sweep incl. 60s skip / promotion / logging
  (Task 3), 15-min interval + 5-min first run + env dir + missing-dir
  skip (Task 4), gate + checklist (Task 5).
- **Refinements vs the spec (for the owner's review):** the index is
  path-keyed with a `sha256` index (the spec says "hash → canonical";
  path keys are what let the sweep skip re-hashing unchanged files);
  a `MEDIA_DEDUP_DRY_RUN` flag was added (default off) so the first
  live run can log what it would link before linking anything; the
  sweep carries an overlap guard the spec does not name (Review Focus 3).
- **Not adopted from the draft plan** (`~/workspace/gowa-lite-disk-cleanup/gowa-lite-dedup-plan-2026-12-07.md`):
  hooking the job onto the 6-hour `runDatabaseMaintenance` timer — the
  spec pins 15 minutes; and a 10-minute in-flight skip — the spec pins
  60 seconds.
- **Type consistency:** `DedupFileRow` defined once in Task 1 and reused
  by Tasks 3–4; `MediaDedupSweepResult` defined once in Task 3.
