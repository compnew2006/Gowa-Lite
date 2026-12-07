import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Task 2 — Hash + link core for the media dedup sweep (Task 3).
 * Pure filesystem: no DB, no GOWA, no settings.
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
