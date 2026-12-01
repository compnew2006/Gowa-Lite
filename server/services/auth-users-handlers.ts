/**
 * Auth user-management route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/auth.ts` — the register function
 * there only wires these handlers now. No behaviour change. The handlers
 * close over the WS bridge (user create/update/delete broadcast), so
 * they are built by `makeAuthUsersHandlers`.
 */
import type {Response} from 'express';
import {
  countActiveAdmins,
  createUserAsync,
  deleteUser,
  getRoleById,
  getRoleBySlug,
  getUserById,
  listUsers,
  updateUserAsync,
  type UserRole,
} from '../db.ts';
import {listUsersCloseRatingSummaries, getUserCloseRatings} from './chat-close-rating.ts';
import {handleRouteError} from '../middleware/auth.ts';
import {
  hasPermission,
  hasPermissionKey,
  isAdminSubject,
  normalizeDeviceIdsInput,
  parseDeviceAccessEntry,
  hasDeviceAccess,
} from '../rbac.ts';
import type {AuthedRequest} from '../types.ts';
import {
  createUserSchema,
  parsePositiveIntId,
  parseSchema,
  updateUserSchema,
} from '../validation/schemas.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';
import type {PublicUser} from '../db.ts';

/**
 * Stage 6 convergence (3c): a non-admin grant of device access is
 * pair-based. A bare device id would be stamped to the FIRST connection
 * by createUser/updateUser, so a granter holding (B,d1) only could hand
 * out (A,d1) — an escalation across connections. Every granted id must
 * therefore carry its connection (`connection::device`, else 400), and
 * a device-restricted granter must hold the exact pair (else 403).
 * Unrestricted granters pass the hold check by construction
 * (hasDeviceAccess is true for them) — only the pair requirement bites.
 */
function nonAdminDeviceGrantError(
  granter: PublicUser,
  deviceIds: string[],
): {status: number; code: string; message: string} | null {
  for (const id of deviceIds) {
    const pair = parseDeviceAccessEntry(id);
    if (!pair.connectionId) {
      return {
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'حدد الاتصال لكل حساب واتساب (بصيغة connection::device)',
      };
    }
    if (!hasDeviceAccess(granter, pair.deviceId, pair.connectionId)) {
      return {
        status: 403,
        code: 'DEVICE_FORBIDDEN',
        message: 'لا يمكنك منح وصول لحسابات واتساب غير مصرح لك بها',
      };
    }
  }
  return null;
}

export interface AuthUsersDeps {
  wsBridge: GowaWsBridge;
}

export function makeAuthUsersHandlers({wsBridge}: AuthUsersDeps) {
  function listUsersHandler(_req: AuthedRequest, res: Response): void {
    res.json({code: 'SUCCESS', message: 'ok', results: listUsers()});
  }

  function listUsersRatings(_req: AuthedRequest, res: Response): void {
    try {
      res.json({code: 'SUCCESS', message: 'ok', results: listUsersCloseRatingSummaries()});
    } catch (err) {
      handleRouteError(res, err);
    }
  }

  function getUserRatings(req: AuthedRequest, res: Response): void {
    try {
      const userId = parsePositiveIntId(req.params.id, 'معرّف المستخدم');
      res.json({code: 'SUCCESS', message: 'ok', results: getUserCloseRatings(userId)});
    } catch (err) {
      handleRouteError(res, err);
    }
  }

  async function createUser(req: AuthedRequest, res: Response): Promise<void> {
    let body;
    try {
      body = parseSchema(createUserSchema, req.body ?? {});
    } catch (err) {
      handleRouteError(res, err);
      return;
    }
    const {username, display_name: displayName, password} = body;

    let targetRoleId: number | undefined;
    if (body.role_id !== undefined) {
      const parsedId = Number(body.role_id);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف الدور غير صالح'});
        return;
      }
      targetRoleId = parsedId;
    }
    const legacyRole: UserRole = body.role === 'admin' ? 'admin' : 'agent';
    const targetRole =
      targetRoleId !== undefined
        ? getRoleById(targetRoleId)
        : getRoleBySlug(legacyRole);
    if (!targetRole) {
      res.status(400).json({code: 'INVALID_ROLE', message: 'الدور المحدد غير موجود'});
      return;
    }

    let allowedDeviceIds: string[] = [];
    if (body.allowed_device_ids !== undefined) {
      try {
        allowedDeviceIds = normalizeDeviceIdsInput(body.allowed_device_ids);
      } catch (err) {
        handleRouteError(res, err);
        return;
      }
    }

    if (allowedDeviceIds.length > 0 && !hasPermission(req.user!, 'accounts', 'assign')) {
      res.status(403).json({
        code: 'FORBIDDEN',
        message: 'ليس لديك صلاحية تخصيص حسابات واتساب للمستخدمين',
      });
      return;
    }

    if (!isAdminSubject(req.user!)) {
      if (
        targetRole.slug === 'admin' ||
        targetRole.permissions.some((key) => !hasPermissionKey(req.user!, key))
      ) {
        res.status(403).json({
          code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
          message: 'لا يمكنك تعيين دور يحتوي على صلاحيات لا تملكها',
        });
        return;
      }
      if (allowedDeviceIds.length > 0) {
        const grantError = nonAdminDeviceGrantError(req.user!, allowedDeviceIds);
        if (grantError) {
          res.status(grantError.status).json({code: grantError.code, message: grantError.message});
          return;
        }
      }
      if (req.user!.allowed_device_ids.length > 0 && allowedDeviceIds.length === 0) {
        res.status(403).json({
          code: 'DEVICE_FORBIDDEN',
          message: 'لا يمكنك منح وصول لحسابات واتساب غير مصرح لك بها',
        });
        return;
      }
    }

    try {
      const created = await createUserAsync({
        username,
        display_name: displayName,
        role_id: targetRole.id,
        allowed_device_ids: allowedDeviceIds,
        password,
      });
      wsBridge.broadcast({code: 'USERS_UPDATED', message: '', result: null});
      res.status(201).json({code: 'SUCCESS', message: 'تم إضافة المستخدم بنجاح', results: created});
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        res.status(409).json({code: 'USERNAME_TAKEN', message: 'اسم الدخول مستخدم بالفعل'});
        return;
      }
      handleRouteError(res, err);
    }
  }

  async function updateUser(req: AuthedRequest, res: Response): Promise<void> {
    let targetId: number;
    let body;
    try {
      targetId = parsePositiveIntId(req.params.id, 'معرّف المستخدم');
      body = parseSchema(updateUserSchema, req.body ?? {});
    } catch (err) {
      handleRouteError(res, err);
      return;
    }
    const existing = getUserById(targetId);
    if (!existing) {
      res.status(404).json({code: 'NOT_FOUND', message: 'المستخدم غير موجود'});
      return;
    }

    if (!isAdminSubject(req.user!) && existing.role_slug === 'admin') {
      res.status(403).json({
        code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
        message: 'لا يمكنك تعديل حساب مسؤول النظام',
      });
      return;
    }

    let nextRoleId: number | undefined;
    let nextRoleSlug = existing.role_slug;
    if (body.role_id !== undefined) {
      const parsedId = Number(body.role_id);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف الدور غير صالح'});
        return;
      }
      const targetRole = getRoleById(parsedId);
      if (!targetRole) {
        res.status(400).json({code: 'INVALID_ROLE', message: 'الدور المحدد غير موجود'});
        return;
      }
      if (
        !isAdminSubject(req.user!) &&
        (targetRole.slug === 'admin' ||
          targetRole.permissions.some((key) => !hasPermissionKey(req.user!, key)))
      ) {
        res.status(403).json({
          code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
          message: 'لا يمكنك تعيين دور يحتوي على صلاحيات لا تملكها',
        });
        return;
      }
      nextRoleId = targetRole.id;
      nextRoleSlug = targetRole.slug;
    } else if (body.role === 'admin' || body.role === 'agent') {
      const targetRole = getRoleBySlug(body.role);
      if (targetRole) {
        if (
          !isAdminSubject(req.user!) &&
          (targetRole.slug === 'admin' ||
            targetRole.permissions.some((key) => !hasPermissionKey(req.user!, key)))
        ) {
          res.status(403).json({
            code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
            message: 'لا يمكنك تعيين دور يحتوي على صلاحيات لا تملكها',
          });
          return;
        }
        nextRoleId = targetRole.id;
        nextRoleSlug = targetRole.slug;
      }
    }

    let nextAllowedDeviceIds: string[] | undefined;
    if (body.allowed_device_ids !== undefined) {
      if (!hasPermission(req.user!, 'accounts', 'assign')) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'ليس لديك صلاحية تعديل حسابات واتساب المسموحة للمستخدمين',
        });
        return;
      }
      try {
        nextAllowedDeviceIds = normalizeDeviceIdsInput(body.allowed_device_ids);
      } catch (err) {
        handleRouteError(res, err);
        return;
      }
      if (!isAdminSubject(req.user!)) {
        if (nextAllowedDeviceIds.length > 0) {
          const grantError = nonAdminDeviceGrantError(req.user!, nextAllowedDeviceIds);
          if (grantError) {
            res.status(grantError.status).json({code: grantError.code, message: grantError.message});
            return;
          }
        }
        if (
          req.user!.allowed_device_ids.length > 0 &&
          nextAllowedDeviceIds.length === 0
        ) {
          res.status(403).json({
            code: 'DEVICE_FORBIDDEN',
            message: 'لا يمكنك منح وصول لحسابات واتساب غير مصرح لك بها',
          });
          return;
        }
      }
    }

    const nextActive =
      typeof body.is_active === 'boolean' ? body.is_active : existing.is_active;

    if (
      existing.role_slug === 'admin' &&
      existing.is_active &&
      (nextRoleSlug !== 'admin' || !nextActive) &&
      countActiveAdmins() <= 1
    ) {
      res.status(400).json({
        code: 'LAST_ADMIN_PROTECTED',
        message: 'لا يمكن تعطيل أو تخفيض صلاحية آخر مسؤول نشط في النظام',
      });
      return;
    }

    const password =
      typeof body.password === 'string' && body.password.length > 0 ? body.password : undefined;
    if (password !== undefined && password.length < 8) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'كلمة المرور الجديدة يجب أن لا تقل عن 8 أحرف',
      });
      return;
    }

    let displayName: string | undefined;
    if (body.display_name !== undefined) {
      if (typeof body.display_name !== 'string' || body.display_name.trim().length < 2) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'الاسم الكامل مطلوب'});
        return;
      }
      displayName = body.display_name.trim();
    }

    const updated = await updateUserAsync(targetId, {
      display_name: displayName,
      role_id: nextRoleId,
      allowed_device_ids: nextAllowedDeviceIds,
      is_active: nextActive,
      password,
    });
    if (updated) {
      wsBridge.sendToUser(targetId, {
        code: 'USER_ACCESS_UPDATED',
        message: 'updated',
        result: {user: updated},
      });
      wsBridge.broadcast({code: 'USERS_UPDATED', message: '', result: null});
    }
    res.json({code: 'SUCCESS', message: 'تم تحديث بيانات المستخدم', results: updated});
  }

  function deleteUserHandler(req: AuthedRequest, res: Response): void {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف المستخدم غير صالح'});
      return;
    }
    if (targetId === req.user!.id) {
      res.status(400).json({code: 'CANNOT_DELETE_SELF', message: 'لا يمكنك حذف حسابك الحالي'});
      return;
    }
    const existing = getUserById(targetId);
    if (!existing) {
      res.status(404).json({code: 'NOT_FOUND', message: 'المستخدم غير موجود'});
      return;
    }
    if (!isAdminSubject(req.user!) && existing.role_slug === 'admin') {
      res.status(403).json({
        code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
        message: 'لا يمكنك حذف حساب مسؤول النظام',
      });
      return;
    }
    if (existing.role_slug === 'admin' && existing.is_active && countActiveAdmins() <= 1) {
      res.status(400).json({
        code: 'LAST_ADMIN_PROTECTED',
        message: 'لا يمكن حذف آخر مسؤول نشط في النظام',
      });
      return;
    }
    deleteUser(targetId);
    wsBridge.broadcast({code: 'USERS_UPDATED', message: '', result: null});
    res.json({code: 'SUCCESS', message: 'تم حذف المستخدم'});
  }

  return {
    listUsersHandler,
    listUsersRatings,
    getUserRatings,
    createUser,
    updateUser,
    deleteUserHandler,
  };
}
