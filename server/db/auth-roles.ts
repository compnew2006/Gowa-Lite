/**
 * Roles (phase 5, task 5.4 / A4).
 *
 * Split from `server/db/auth-users.ts`: role rows and role CRUD.
 * `auth-users.ts` imports the role lookups from here (one direction:
 * roles need nothing from users), and `auth-repo.ts` stays the
 * re-export facade for both.
 */

import crypto from 'node:crypto';
import { GowaError } from '../errors.ts';
import { ALL_PERMISSION_KEYS, normalizePermissionsInput } from '../rbac.ts';
import {db, queryAll, queryOne} from './connection.ts';
import {bumpUserCacheVersion} from './auth-cache-version.ts';

export interface RoleRecord {
  id: number;
  slug: string;
  name: string;
  description: string;
  is_system: boolean;
  is_default: boolean;
  permissions: string[];
  user_count: number;
  created_at: string;
  updated_at: string;
}

export interface RoleRow {
  id: number;
  slug: string;
  name: string;
  description: string;
  is_system: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export function getRolePermissions(roleId: number | null): string[] {
  if (!roleId) return [];
  const rows = queryAll<{permission_key: string}>(
    'SELECT permission_key FROM role_permissions WHERE role_id = ?',
    roleId,
  );
  const set = new Set(rows.map((r) => r.permission_key));
  return ALL_PERMISSION_KEYS.filter((key) => set.has(key));
}

export function loadRolePermissionsMap(): Map<number, string[]> {
  const rows = queryAll<{role_id: number; permission_key: string}>(
    'SELECT role_id, permission_key FROM role_permissions',
  );
  const byRole = new Map<number, Set<string>>();
  for (const row of rows) {
    let set = byRole.get(row.role_id);
    if (!set) {
      set = new Set<string>();
      byRole.set(row.role_id, set);
    }
    set.add(row.permission_key);
  }
  const ordered = new Map<number, string[]>();
  for (const [roleId, set] of byRole.entries()) {
    ordered.set(
      roleId,
      ALL_PERMISSION_KEYS.filter((key) => set.has(key)),
    );
  }
  return ordered;
}

export function getRoleRowById(id: number): RoleRow | undefined {
  return queryOne<RoleRow>(
    'SELECT id, slug, name, description, is_system, is_default, created_at, updated_at FROM roles WHERE id = ?',
    id,
  );
}

export function getRoleRowBySlug(slug: string): RoleRow | undefined {
  return queryOne<RoleRow>(
    'SELECT id, slug, name, description, is_system, is_default, created_at, updated_at FROM roles WHERE slug = ?',
    slug,
  );
}

export function getDefaultRoleRow(): RoleRow | undefined {
  return (
    queryOne<RoleRow>(
      'SELECT id, slug, name, description, is_system, is_default, created_at, updated_at FROM roles WHERE is_default = 1 ORDER BY id ASC LIMIT 1',
    ) ?? getRoleRowBySlug('agent')
  );
}

export function toRoleRecord(
  row: RoleRow,
  permissions?: string[],
  userCount?: number,
): RoleRecord {
  const count =
    userCount ??
    (queryOne<{count: number}>('SELECT COUNT(*) AS count FROM users WHERE role_id = ?', row.id)
      ?.count ?? 0);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    is_system: row.is_system === 1,
    is_default: row.is_default === 1,
    permissions: permissions ?? getRolePermissions(row.id),
    user_count: Number(count),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listRoles(): RoleRecord[] {
  const rows = queryAll<RoleRow & {user_count: number}>(
    `SELECT r.id, r.slug, r.name, r.description, r.is_system, r.is_default, r.created_at, r.updated_at,
            COUNT(u.id) AS user_count
     FROM roles r
     LEFT JOIN users u ON u.role_id = r.id
     GROUP BY r.id
     ORDER BY r.is_system DESC, r.id ASC`,
  );
  const permsMap = loadRolePermissionsMap();
  return rows.map((row) => toRoleRecord(row, permsMap.get(row.id) ?? [], row.user_count));
}

export function getRoleById(id: number): RoleRecord | null {
  const row = getRoleRowById(id);
  return row ? toRoleRecord(row) : null;
}

export function getRoleBySlug(slug: string): RoleRecord | null {
  const row = getRoleRowBySlug(slug);
  return row ? toRoleRecord(row) : null;
}

export function generateCustomRoleSlug(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const base = ascii ? `custom-${ascii}` : `role-${crypto.randomBytes(3).toString('hex')}`;
  let candidate = base;
  let counter = 2;
  while (getRoleRowBySlug(candidate)) {
    candidate = `${base}-${counter++}`;
  }
  return candidate;
}

export function createRole(input: {
  name: string;
  description?: string;
  permissions: unknown;
  is_default?: boolean;
}): RoleRecord {
  const cleanName = input.name.trim();
  const cleanDescription = (input.description ?? '').trim();
  if (cleanName.length < 2 || cleanName.length > 60) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'اسم الدور يجب أن يكون بين 2 و 60 حرفًا');
  }
  if (cleanDescription.length > 250) {
    throw new GowaError(400, 'VALIDATION_ERROR', 'وصف الدور يجب ألا يتجاوز 250 حرفًا');
  }

  const normalizedPermissions = normalizePermissionsInput(input.permissions);
  const duplicate = queryOne<{id: number}>('SELECT id FROM roles WHERE name = ?', cleanName);
  if (duplicate) {
    throw new GowaError(409, 'ROLE_NAME_TAKEN', 'يوجد دور آخر بنفس الاسم بالفعل');
  }

  const slug = generateCustomRoleSlug(cleanName);
  const isDefault = input.is_default === true;
  const sp = 'gowa_create_role';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    if (isDefault) {
      db.prepare('UPDATE roles SET is_default = 0').run();
    }
    const info = db
      .prepare(
        `INSERT INTO roles (slug, name, description, is_system, is_default)
         VALUES (?, ?, ?, 0, ?)`,
      )
      .run(slug, cleanName, cleanDescription, isDefault ? 1 : 0);
    const roleId = Number(info.lastInsertRowid);
    const insertPerm = db.prepare(
      'INSERT INTO role_permissions (role_id, permission_key) VALUES (?, ?)',
    );
    for (const permKey of normalizedPermissions) {
      insertPerm.run(roleId, permKey);
    }
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    const created = getRoleById(roleId);
    if (!created) throw new Error('Failed to load newly created role');
    return created;
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}

export function updateRole(
  id: number,
  patch: {
    name?: string;
    description?: string;
    permissions?: unknown;
    is_default?: boolean;
  },
): RoleRecord | null {
  const existing = getRoleRowById(id);
  if (!existing) return null;
  if (existing.is_system === 1) {
    throw new GowaError(
      403,
      'SYSTEM_ROLE_PROTECTED',
      'لا يمكن تعديل الأدوار النظامية الأساسية، يمكنك استنساخ الدور إلى دور مخصص',
    );
  }

  let nextName = existing.name;
  if (patch.name !== undefined) {
    const cleanName = patch.name.trim();
    if (cleanName.length < 2 || cleanName.length > 60) {
      throw new GowaError(400, 'VALIDATION_ERROR', 'اسم الدور يجب أن يكون بين 2 و 60 حرفًا');
    }
    const duplicate = queryOne<{id: number}>(
      'SELECT id FROM roles WHERE name = ? AND id != ?',
      cleanName,
      id,
    );
    if (duplicate) {
      throw new GowaError(409, 'ROLE_NAME_TAKEN', 'يوجد دور آخر بنفس الاسم بالفعل');
    }
    nextName = cleanName;
  }

  let nextDescription = existing.description;
  if (patch.description !== undefined) {
    const cleanDesc = patch.description.trim();
    if (cleanDesc.length > 250) {
      throw new GowaError(400, 'VALIDATION_ERROR', 'وصف الدور يجب ألا يتجاوز 250 حرفًا');
    }
    nextDescription = cleanDesc;
  }

  const nextPermissions =
    patch.permissions !== undefined ? normalizePermissionsInput(patch.permissions) : undefined;

  const nextDefault =
    patch.is_default === undefined ? existing.is_default === 1 : patch.is_default;

  const sp = 'gowa_update_role';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    if (patch.is_default === true) {
      db.prepare('UPDATE roles SET is_default = 0 WHERE id != ?').run(id);
    } else if (patch.is_default === false && existing.is_default === 1) {
      const agentRole = getRoleRowBySlug('agent');
      if (agentRole && agentRole.id !== id) {
        db.prepare('UPDATE roles SET is_default = 1 WHERE id = ?').run(agentRole.id);
      }
    }

    db.prepare(
      `UPDATE roles
       SET name = ?, description = ?, is_default = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(nextName, nextDescription, nextDefault ? 1 : 0, id);

    if (nextPermissions) {
      db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(id);
      const insertPerm = db.prepare(
        'INSERT INTO role_permissions (role_id, permission_key) VALUES (?, ?)',
      );
      for (const permKey of nextPermissions) {
        insertPerm.run(id, permKey);
      }
    }

    db.exec(`RELEASE SAVEPOINT ${sp}`);
    bumpUserCacheVersion();
    return getRoleById(id);
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}

export function deleteRole(id: number): boolean {
  const existing = getRoleRowById(id);
  if (!existing) return false;
  if (existing.is_system === 1) {
    throw new GowaError(403, 'SYSTEM_ROLE_PROTECTED', 'لا يمكن حذف الأدوار النظامية الأساسية');
  }
  const usage = queryOne<{count: number}>(
    'SELECT COUNT(*) AS count FROM users WHERE role_id = ?',
    id,
  );
  if ((usage?.count ?? 0) > 0) {
    throw new GowaError(409, 'ROLE_IN_USE', 'لا يمكن حذف دور مرتبط بمستخدمين حاليين');
  }

  const sp = 'gowa_delete_role';
  db.exec(`SAVEPOINT ${sp}`);
  try {
    if (existing.is_default === 1) {
      const agentRole = getRoleRowBySlug('agent');
      if (agentRole && agentRole.id !== id) {
        db.prepare('UPDATE roles SET is_default = 1 WHERE id = ?').run(agentRole.id);
      }
    }
    const result = db.prepare('DELETE FROM roles WHERE id = ?').run(id);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    if (result.changes > 0) bumpUserCacheVersion();
    return result.changes > 0;
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}
