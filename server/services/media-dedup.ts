import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  deleteDedupFileByPath,
  findAllDedupFiles,
  findDedupFileByPath,
  findDedupFilesByHash,
  setDedupCanonical,
  upsertDedupFile,
  type DedupFileRow,
} from '../db.ts';

/**
 * Task 2 — Hash + link core for the media dedup sweep (Task 3).
 * The core is pure filesystem: no DB, no GOWA, no settings.
 * Task 3 — the sweep below it — indexes files through the Task 1 repo
 * (`server/db/media-dedup-repo.ts`, via the `server/db.ts` facade).
 */

export function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function hashFileSync(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function linkDuplicateToCanonical(
  duplicatePath: string,
  canonicalPath: string,
): {linked: boolean; reason?: string} {
  let canonicalStat: fs.Stats;
  try {
    canonicalStat = fs.statSync(canonicalPath);
  } catch (error) {
    return {linked: false, reason: `canonical not found: ${errorMessage(error)}`};
  }
  let duplicateStat: fs.Stats;
  try {
    duplicateStat = fs.statSync(duplicatePath);
  } catch (error) {
    return {linked: false, reason: `duplicate not found: ${errorMessage(error)}`};
  }
  if (canonicalStat.dev === duplicateStat.dev && canonicalStat.ino === duplicateStat.ino) {
    return {linked: true};
  }
  if (canonicalStat.size !== duplicateStat.size) {
    return {linked: false, reason: 'size mismatch'};
  }
  let expectedHash: string;
  try {
    expectedHash = hashFileSync(duplicatePath);
  } catch (error) {
    return {linked: false, reason: `cannot hash duplicate: ${errorMessage(error)}`};
  }
  // Verify the canonical's content BEFORE unlinking anything: size alone
  // does not prove the bytes match. On mismatch return untouched — the
  // duplicate is still the sole copy of its own bytes.
  let canonicalHash: string;
  try {
    canonicalHash = hashFileSync(canonicalPath);
  } catch (error) {
    return {linked: false, reason: `cannot hash canonical: ${errorMessage(error)}`};
  }
  if (canonicalHash !== expectedHash) {
    return {linked: false, reason: 'hash mismatch'};
  }
  // Re-verify the duplicate's hash immediately before unlinking: if the
  // file changed since the hash was captured, abort and leave it untouched.
  try {
    if (hashFileSync(duplicatePath) !== expectedHash) {
      return {linked: false, reason: 'duplicate hash changed before unlink'};
    }
  } catch (error) {
    return {linked: false, reason: `cannot re-hash duplicate: ${errorMessage(error)}`};
  }
  // Rename the duplicate to a same-directory backup before linking, so a
  // failed link can never destroy the sole copy of its bytes (ruling P-7:
  // the brief's unlink-then-link is superseded by the anti-goal "never
  // delete a file that is the last copy of its content").
  const backupPath = path.join(
    path.dirname(duplicatePath),
    `.dedup-bak-${process.pid}-${crypto.randomBytes(8).toString('hex')}`,
  );
  try {
    fs.renameSync(duplicatePath, backupPath);
  } catch (error) {
    return {linked: false, reason: `cannot back up duplicate: ${errorMessage(error)}`};
  }
  try {
    fs.linkSync(canonicalPath, duplicatePath);
  } catch (error) {
    try {
      fs.renameSync(backupPath, duplicatePath);
    } catch (restoreError) {
      console.error(
        `[media-dedup] link failed for ${duplicatePath} -> ${canonicalPath} AND ` +
          `backup restore failed: original bytes survive only at ${backupPath}: ` +
          `${errorMessage(restoreError)}`,
      );
    }
    return {linked: false, reason: `link failed: ${errorMessage(error)}`};
  }
  let linkedHash: string;
  try {
    linkedHash = hashFileSync(duplicatePath);
  } catch (error) {
    // The link exists but cannot be read: remove it and restore the backup.
    try {
      fs.unlinkSync(duplicatePath);
      fs.renameSync(backupPath, duplicatePath);
    } catch {
      console.error(
        `[media-dedup] cannot re-hash linked file ${duplicatePath}; ` +
          `original bytes may survive only at ${backupPath}.`,
      );
    }
    return {linked: false, reason: `cannot re-hash linked file: ${errorMessage(error)}`};
  }
  if (linkedHash !== expectedHash) {
    // Defensive-only now: the canonical hash was already verified before
    // linking. Never copy bytes over the link: after link the duplicate
    // path IS the canonical inode, so writing through it would corrupt the
    // canonical. Unlink the bad link and restore the duplicate from backup.
    try {
      fs.unlinkSync(duplicatePath);
      fs.renameSync(backupPath, duplicatePath);
    } catch {
      console.error(
        `[media-dedup] post-link hash mismatch for ${duplicatePath} -> ${canonicalPath}: ` +
          `could not restore the duplicate; original bytes may survive only at ${backupPath}.`,
      );
    }
    console.error(
      `[media-dedup] post-link hash mismatch for ${duplicatePath} -> ${canonicalPath}: ` +
        'unlinked the bad link; canonical untouched.',
    );
    return {linked: false, reason: 'hash mismatch after link'};
  }
  try {
    fs.unlinkSync(backupPath);
  } catch (error) {
    // The link succeeded; the leftover backup is a wasted copy, not data loss.
    console.error(`[media-dedup] could not delete backup ${backupPath}: ${errorMessage(error)}`);
  }
  return {linked: true};
}

/**
 * Task 3 — Periodic sweep: walk an uploads dir, hash new/changed files,
 * link duplicates to the canonical copy, and promote a surviving copy
 * when the canonical was pruned. Never throws: per-file errors are
 * counted, logged, and the sweep continues.
 */

// Files modified within this window are still being written: leave them alone.
const RECENT_MS = 60_000;

export type MediaDedupSweepResult = {
  hashed: number;
  linked: number;
  bytesFreed: number;
  skippedRecent: number;
  errors: number;
};

function emptySweepResult(): MediaDedupSweepResult {
  return {hashed: 0, linked: 0, bytesFreed: 0, skippedRecent: 0, errors: 0};
}

// Overlap guard: while a sweep is running, a concurrent call is a no-op.
let sweepRunning = false;

export async function runMediaDedupSweep(options: {
  dir: string;
  dryRun: boolean;
  now?: Date;
}): Promise<MediaDedupSweepResult> {
  if (sweepRunning) {
    return emptySweepResult();
  }
  // Ruling P-6: set synchronously at entry, before the first await, so a
  // concurrent call deterministically sees the flag.
  sweepRunning = true;
  try {
    return await sweepMediaDedup(options);
  } finally {
    sweepRunning = false;
  }
}

type IndexedFile = {path: string; sha256: string; sizeBytes: number};

function compareOldestFirst(a: DedupFileRow, b: DedupFileRow): number {
  if (a.firstSeenAt !== b.firstSeenAt) {
    return a.firstSeenAt < b.firstSeenAt ? -1 : 1;
  }
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

async function sweepMediaDedup(options: {
  dir: string;
  dryRun: boolean;
  now?: Date;
}): Promise<MediaDedupSweepResult> {
  const nowMs = (options.now ?? new Date()).getTime();
  const result = emptySweepResult();
  const indexed: IndexedFile[] = [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(options.dir, {recursive: true, withFileTypes: true});
  } catch (error) {
    result.errors += 1;
    console.error(`[media-dedup] sweep failed: cannot read ${options.dir}: ${errorMessage(error)}`);
    return result;
  }
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();

  // Pass 1 — index: hash new/changed files; skip re-hashing when the
  // indexed row's mtime and size still match the file on disk.
  for (const filePath of files) {
    try {
      const stat = fs.statSync(filePath);
      if (nowMs - stat.mtimeMs < RECENT_MS) {
        result.skippedRecent += 1;
        continue;
      }
      const existing = findDedupFileByPath(filePath);
      if (existing && existing.mtimeMs === stat.mtimeMs && existing.sizeBytes === stat.size) {
        indexed.push({path: filePath, sha256: existing.sha256, sizeBytes: existing.sizeBytes});
        continue;
      }
      const sha256 = await hashFile(filePath);
      result.hashed += 1;
      const siblings = findDedupFilesByHash(sha256);
      const wasCanonical =
        existing !== undefined && existing.sha256 === sha256 && existing.isCanonical === 1;
      const hasCanonical = siblings.some((row) => row.path !== filePath && row.isCanonical === 1);
      upsertDedupFile({
        path: filePath,
        sha256,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        isCanonical: wasCanonical || !hasCanonical ? 1 : 0,
      });
      indexed.push({path: filePath, sha256, sizeBytes: stat.size});
    } catch (error) {
      result.errors += 1;
      console.error(`[media-dedup] ${filePath}: ${errorMessage(error)}`);
    }
  }

  // Pass 2 — prune: drop every row whose file no longer exists, whether
  // or not its hash appeared in this walk — a row whose sole copy was
  // deleted is an orphan no later walk would ever discover. When the
  // pruned row was canonical, promote the oldest surviving copy.
  let allRows: DedupFileRow[];
  try {
    allRows = findAllDedupFiles();
  } catch (error) {
    result.errors += 1;
    console.error(`[media-dedup] prune: cannot list indexed files: ${errorMessage(error)}`);
    allRows = [];
  }
  const rowsByHash = new Map<string, DedupFileRow[]>();
  for (const row of allRows) {
    const rows = rowsByHash.get(row.sha256) ?? [];
    rows.push(row);
    rowsByHash.set(row.sha256, rows);
  }
  for (const [sha256, rows] of rowsByHash) {
    try {
      let prunedCanonical = false;
      const survivors: DedupFileRow[] = [];
      for (const row of rows) {
        if (fs.existsSync(row.path)) {
          survivors.push(row);
        } else {
          deleteDedupFileByPath(row.path);
          if (row.isCanonical === 1) {
            prunedCanonical = true;
          }
        }
      }
      if (prunedCanonical && survivors.length > 0) {
        const oldest = [...survivors].sort(compareOldestFirst)[0];
        if (oldest.isCanonical !== 1) {
          setDedupCanonical(oldest.path, true);
        }
      }
    } catch (error) {
      result.errors += 1;
      console.error(`[media-dedup] prune ${sha256}: ${errorMessage(error)}`);
    }
  }

  // Repair: exactly one canonical per hash. Returns the canonical row,
  // or undefined when the hash has no rows left. Runs for every indexed
  // group, including singletons: when a file's content changes under the
  // same path, its row moves to the new hash and the old hash's surviving
  // copy is left non-canonical — without this the invariant breaks until
  // another copy of the old hash arrives.
  function ensureCanonicalForHash(sha256: string): DedupFileRow | undefined {
    const rows = findDedupFilesByHash(sha256);
    if (rows.length === 0) {
      return undefined;
    }
    let canonical = rows.find((row) => row.isCanonical === 1);
    if (!canonical) {
      canonical = [...rows].sort(compareOldestFirst)[0];
      setDedupCanonical(canonical.path, true);
    }
    for (const row of rows) {
      if (row.path !== canonical.path && row.isCanonical === 1) {
        setDedupCanonical(row.path, false);
      }
    }
    return canonical;
  }

  // Pass 3 — link: within each group of files indexed this sweep, link
  // every copy to the canonical one. A group whose canonical was not
  // indexed this sweep (still being written) waits for the next sweep.
  let wouldLink = 0;
  let wouldFree = 0;
  const groups = new Map<string, IndexedFile[]>();
  for (const file of indexed) {
    const group = groups.get(file.sha256) ?? [];
    group.push(file);
    groups.set(file.sha256, group);
  }
  for (const [sha256, group] of groups) {
    try {
      const canonical = ensureCanonicalForHash(sha256);
      if (!canonical) {
        continue;
      }
      if (group.length < 2) {
        continue;
      }
      if (!group.some((file) => file.path === canonical.path)) {
        continue;
      }
      const canonicalStat = fs.statSync(canonical.path);
      for (const file of group) {
        if (file.path === canonical.path) {
          continue;
        }
        try {
          const dupStat = fs.statSync(file.path);
          if (dupStat.dev === canonicalStat.dev && dupStat.ino === canonicalStat.ino) {
            continue; // already linked: do not count it again
          }
        } catch (error) {
          result.errors += 1;
          console.error(`[media-dedup] ${file.path}: ${errorMessage(error)}`);
          continue;
        }
        if (options.dryRun) {
          wouldLink += 1;
          wouldFree += file.sizeBytes;
          continue;
        }
        const outcome = linkDuplicateToCanonical(file.path, canonical.path);
        if (outcome.linked) {
          result.linked += 1;
          result.bytesFreed += file.sizeBytes;
        } else {
          result.errors += 1;
          console.error(
            `[media-dedup] could not link ${file.path} -> ${canonical.path}: ` +
              `${outcome.reason ?? 'unknown'}`,
          );
        }
      }
    } catch (error) {
      result.errors += 1;
      console.error(`[media-dedup] link group ${sha256}: ${errorMessage(error)}`);
    }
  }

  if (options.dryRun) {
    // Ruling P-3: dry-run reports zero linked/freed (nothing actually
    // happened) but the log line still states the would-be counts, so the
    // first live dry-run previews the savings.
    console.log(
      `[media-dedup] dry-run: would link ${wouldLink}, would free ${wouldFree} bytes ` +
        `(hashed=${result.hashed} skippedRecent=${result.skippedRecent} errors=${result.errors})`,
    );
  } else {
    console.log(
      `[media-dedup] hashed=${result.hashed} linked=${result.linked} freed=${result.bytesFreed} ` +
        `skippedRecent=${result.skippedRecent} errors=${result.errors}`,
    );
  }
  return result;
}

/**
 * Task 4 — Periodic processor: runs the sweep on a timer, mirroring
 * `startDailyChatResetProcessor` (safeTick with try/catch + log,
 * setTimeout first tick, setInterval ticks, both unref()-ed, returns a
 * stop function clearing both).
 *
 * `dir` defaults to `MEDIA_DEDUP_DIR` (else `/opt/gowa-ui/uploads`);
 * `dryRun` defaults to `MEDIA_DEDUP_DRY_RUN === 'true'`. When the dir
 * does not exist, the tick logs `[media-dedup] dir missing, skipping`
 * and returns without throwing.
 */
const MEDIA_DEDUP_DEFAULT_DIR = '/opt/gowa-ui/uploads';
const MEDIA_DEDUP_DEFAULT_INTERVAL_MS = 15 * 60_000;
const MEDIA_DEDUP_DEFAULT_STARTUP_DELAY_MS = 5 * 60_000;

export function startMediaDedupProcessor(options?: {
  dir?: string;
  dryRun?: boolean;
  intervalMs?: number;
  startupDelayMs?: number;
}): () => void {
  const dir = options?.dir ?? process.env.MEDIA_DEDUP_DIR ?? MEDIA_DEDUP_DEFAULT_DIR;
  const dryRun = options?.dryRun ?? process.env.MEDIA_DEDUP_DRY_RUN === 'true';
  const intervalMs = options?.intervalMs ?? MEDIA_DEDUP_DEFAULT_INTERVAL_MS;
  const startupDelayMs = options?.startupDelayMs ?? MEDIA_DEDUP_DEFAULT_STARTUP_DELAY_MS;

  const safeTick = () => {
    try {
      if (!fs.existsSync(dir)) {
        console.log('[media-dedup] dir missing, skipping');
        return;
      }
      // The sweep never throws by design, but a rejection must still
      // land in the log rather than an unhandled rejection.
      void runMediaDedupSweep({dir, dryRun}).catch((err) => {
        console.error('[media-dedup] tick failed', err);
      });
    } catch (err) {
      console.error('[media-dedup] tick failed', err);
    }
  };

  const startupTimer = setTimeout(safeTick, startupDelayMs);
  startupTimer.unref?.();

  const pollTimer = setInterval(safeTick, intervalMs);
  pollTimer.unref?.();

  return () => {
    clearTimeout(startupTimer);
    clearInterval(pollTimer);
  };
}
