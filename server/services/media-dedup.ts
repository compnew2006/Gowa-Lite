import crypto from 'node:crypto';
import fs from 'node:fs';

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
  // Re-verify the duplicate's hash immediately before unlinking: if the
  // file changed since the hash was captured, abort and leave it untouched.
  try {
    if (hashFileSync(duplicatePath) !== expectedHash) {
      return {linked: false, reason: 'duplicate hash changed before unlink'};
    }
  } catch (error) {
    return {linked: false, reason: `cannot re-hash duplicate: ${errorMessage(error)}`};
  }
  try {
    fs.unlinkSync(duplicatePath);
    fs.linkSync(canonicalPath, duplicatePath);
  } catch (error) {
    return {linked: false, reason: `link failed: ${errorMessage(error)}`};
  }
  let linkedHash: string;
  try {
    linkedHash = hashFileSync(duplicatePath);
  } catch (error) {
    return {linked: false, reason: `cannot re-hash linked file: ${errorMessage(error)}`};
  }
  if (linkedHash !== expectedHash) {
    // Never copy bytes over the link: after unlink+link the duplicate path
    // IS the canonical inode, so writing through it would corrupt the
    // canonical. Unlink the bad link and leave the canonical untouched.
    try {
      fs.unlinkSync(duplicatePath);
    } catch {
      // Best effort; the canonical bytes are intact either way.
    }
    console.error(
      `[media-dedup] post-link hash mismatch for ${duplicatePath} -> ${canonicalPath}: ` +
        'unlinked the bad link; canonical untouched.',
    );
    return {linked: false, reason: 'hash mismatch after link'};
  }
  return {linked: true};
}
