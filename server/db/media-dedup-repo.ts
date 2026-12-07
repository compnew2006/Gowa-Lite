import {db, queryAll, queryOne} from './connection.ts';

// =========================================================================
// Media Dedup (Task 1)
// =========================================================================
// One row per media file path, keyed by path, with its SHA-256 so the
// periodic dedup job can find every file sharing a hash. `firstSeenAt`
// is set on insert and kept on update; `updatedAt` is set on every
// upsert. All writes use parameterized SQL.

export type DedupFileRow = {
  path: string;
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
  isCanonical: number;
  firstSeenAt: string;
  updatedAt: string;
};

type DedupFileDbRow = {
  path: string;
  sha256: string;
  size_bytes: number;
  mtime_ms: number;
  is_canonical: number;
  first_seen_at: string;
  updated_at: string;
};

function toDedupFileRow(row: DedupFileDbRow): DedupFileRow {
  return {
    path: row.path,
    sha256: row.sha256,
    sizeBytes: row.size_bytes,
    mtimeMs: row.mtime_ms,
    isCanonical: row.is_canonical,
    firstSeenAt: row.first_seen_at,
    updatedAt: row.updated_at,
  };
}

export function upsertDedupFile(row: Omit<DedupFileRow, 'firstSeenAt' | 'updatedAt'>): void {
  // ON CONFLICT keeps first_seen_at: the INSERT values carry it, but
  // the DO UPDATE clause deliberately does not touch it, so a
  // re-upsert refreshes everything except the first-seen time.
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO media_dedup
       (path, sha256, size_bytes, mtime_ms, is_canonical, first_seen_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       sha256 = excluded.sha256,
       size_bytes = excluded.size_bytes,
       mtime_ms = excluded.mtime_ms,
       is_canonical = excluded.is_canonical,
       updated_at = excluded.updated_at`,
  ).run(row.path, row.sha256, row.sizeBytes, row.mtimeMs, row.isCanonical, now, now);
}

export function findDedupFileByPath(path: string): DedupFileRow | undefined {
  const row = queryOne<DedupFileDbRow>(
    'SELECT path, sha256, size_bytes, mtime_ms, is_canonical, first_seen_at, updated_at FROM media_dedup WHERE path = ?',
    path,
  );
  return row ? toDedupFileRow(row) : undefined;
}

export function findDedupFilesByHash(sha256: string): DedupFileRow[] {
  return queryAll<DedupFileDbRow>(
    'SELECT path, sha256, size_bytes, mtime_ms, is_canonical, first_seen_at, updated_at FROM media_dedup WHERE sha256 = ? ORDER BY path ASC',
    sha256,
  ).map(toDedupFileRow);
}

export function findAllDedupFiles(): DedupFileRow[] {
  return queryAll<DedupFileDbRow>(
    'SELECT path, sha256, size_bytes, mtime_ms, is_canonical, first_seen_at, updated_at FROM media_dedup ORDER BY path ASC',
  ).map(toDedupFileRow);
}

export function deleteDedupFileByPath(path: string): void {
  db.prepare('DELETE FROM media_dedup WHERE path = ?').run(path);
}

export function setDedupCanonical(path: string, isCanonical: boolean): void {
  db.prepare('UPDATE media_dedup SET is_canonical = ?, updated_at = ? WHERE path = ?').run(
    isCanonical ? 1 : 0,
    new Date().toISOString(),
    path,
  );
}
