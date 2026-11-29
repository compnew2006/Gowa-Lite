import {db, queryAll, queryOne} from './connection.ts';

// =========================================================================
// Canned Responses (track A2)
// =========================================================================
// Global responses for the whole team, managed by admins only. All writes
// use parameterized SQL. Timestamps are ISO strings set in code, matching
// the conversation-notes repo.

export interface CannedResponse {
  id: number;
  title: string;
  body: string;
  created_by: number | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

interface CannedResponseRow {
  id: number;
  title: string;
  body: string;
  created_by: number | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

function toPublicResponse(row: CannedResponseRow): CannedResponse {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const SELECT_COLUMNS = `id, title, body, created_by, created_by_name, created_at, updated_at`;

export function listCannedResponses(): CannedResponse[] {
  const rows = queryAll<CannedResponseRow>(
    `SELECT ${SELECT_COLUMNS} FROM canned_responses ORDER BY id ASC`,
  );
  return rows.map(toPublicResponse);
}

export function getCannedResponseById(id: number): CannedResponse | undefined {
  const row = queryOne<CannedResponseRow>(
    `SELECT ${SELECT_COLUMNS} FROM canned_responses WHERE id = ?`,
    id,
  );
  return row ? toPublicResponse(row) : undefined;
}

export function createCannedResponse(input: {
  title: string;
  body: string;
  createdById: number;
  createdByName: string;
}): CannedResponse {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO canned_responses
         (title, body, created_by, created_by_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(input.title, input.body, input.createdById, input.createdByName, now, now);
  const created = getCannedResponseById(Number(info.lastInsertRowid));
  if (!created) throw new Error('Failed to create canned response');
  return created;
}

export function updateCannedResponse(
  id: number,
  patch: {title?: string; body?: string},
): CannedResponse | null {
  if (patch.title === undefined && patch.body === undefined) return null;
  const existing = getCannedResponseById(id);
  if (!existing) return null;
  const nextTitle = patch.title !== undefined ? patch.title : existing.title;
  const nextBody = patch.body !== undefined ? patch.body : existing.body;
  db.prepare(
    `UPDATE canned_responses
     SET title = ?, body = ?, updated_at = ?
     WHERE id = ?`,
  ).run(nextTitle, nextBody, new Date().toISOString(), id);
  return getCannedResponseById(id) ?? null;
}

export function deleteCannedResponse(id: number): boolean {
  const info = db.prepare('DELETE FROM canned_responses WHERE id = ?').run(id);
  return info.changes > 0;
}
