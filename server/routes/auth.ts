import crypto from 'node:crypto';
import type {Router} from 'express';
import {GowaError} from '../errors.ts';
import {
  authenticateUserAsync,
  countActiveAdmins,
  createSession,
  createUserAsync,
  deleteAllSessionsForUser,
  deleteSession,
  deleteUser,
  getGowaConfig,
  getRoleById,
  getRoleBySlug,
  getSessionUser,
  getUserById,
  hasAnyUsers,
  hashPasswordAsync,
  hashSessionToken,
  initializeFirstAdmin,
  listUsers,
  setGowaConfig,
  setUserPreferences,
  updateUserAsync,
  type LanguagePreference,
  type ThemePreference,
  type UserRole,
} from '../db.ts';
import {probeGowa, validateGowaUrl} from '../gowa-client.ts';
import {resolveDefaultConnectionId} from '../services/gateway-binding.ts';
import {
  getUserCloseRatings,
  listUsersCloseRatingSummaries,
} from '../services/chat-close-rating.ts';
import {
  clearSessionCookie,
  createApiRouter,
  extractAuthToken,
  handleRouteError,
  requireAuth,
  requirePermission,
  safeComparePasscode,
  setSessionCookie,
} from '../middleware/auth.ts';
import {
  hasDeviceAccess,
  hasPermission,
  hasPermissionKey,
  isAdminSubject,
  normalizeDeviceIdsInput,
  parseDeviceAccessEntry,
} from '../rbac.ts';
import {AuthRateLimiter, canReuseSavedGowaCredentials, getClientIp} from '../security.ts';
import type {AuthedRequest} from '../types.ts';
import {
  createUserSchema,
  loginAuthSchema,
  parsePositiveIntId,
  parseSchema,
  setupAuthSchema,
  testGowaSettingsSchema,
  updateGowaSettingsSchema,
  updatePreferencesSchema,
  updateUserSchema,
} from '../validation/schemas.ts';
import {issueWsTicket, type GowaWsBridge} from '../ws-bridge.ts';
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

export function registerAuthRoutes(wsBridge: GowaWsBridge): Router {
  const router = createApiRouter();
  const authRateLimiter = new AuthRateLimiter();

  router.get('/api/auth/status', (req: AuthedRequest, res) => {
    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    const initialized = hasAnyUsers() || envPasscode.length > 0;
    const {token, source} = extractAuthToken(req);
    const user = token ? getSessionUser(token) : null;
    if (token && !user && source === 'cookie') {
      clearSessionCookie(req, res);
    }
    const gowa = getGowaConfig();
    res.json({
      code: 'SUCCESS',
      message: 'ok',
      results: {
        initialized,
        authenticated: Boolean(user),
        user,
        gowaConfigured: Boolean(gowa.url),
      },
    });
  });

  router.post('/api/auth/setup', async (req, res) => {
    const clientIp = getClientIp(req);
    const limitStatus = authRateLimiter.check(clientIp);
    if (!limitStatus.allowed) {
      res.setHeader('Retry-After', String(limitStatus.retryAfterSec));
      res.status(429).json({
        code: 'RATE_LIMITED',
        message: 'تم تجاوز عدد المحاولات المسموح به، يرجى المحاولة لاحقًا',
      });
      return;
    }

    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    if (envPasscode.length > 0) {
      authRateLimiter.recordFailure(clientIp);
      res.status(403).json({
        code: 'SETUP_LOCKED',
        message: 'تم تعطيل الإعداد الأولي لأن رمز المسؤول محدد في إعدادات البيئة',
      });
      return;
    }

    let parsedSetup;
    try {
      parsedSetup = parseSchema(setupAuthSchema, req.body ?? {});
      if (parsedSetup.gowa_url) {
        validateGowaUrl(parsedSetup.gowa_url);
      }
    } catch (err) {
      handleRouteError(res, err);
      return;
    }

    const {
      display_name: displayName,
      username,
      password,
      gowa_url: gowaUrl,
      gowa_name: gowaName,
      gowa_username: gowaUsername,
      gowa_password: gowaPassword,
    } = parsedSetup;

    const passwordHashOverride = await hashPasswordAsync(password);

    try {
      const session = initializeFirstAdmin({
        username, displayName, password, passwordHashOverride, gowaUrl, gowaName, gowaUsername, gowaPassword,
      });
      if (!session) {
        authRateLimiter.recordFailure(clientIp);
        res.status(409).json({
          code: 'ALREADY_INITIALIZED',
          message: 'تم إعداد النظام مسبقًا، يرجى تسجيل الدخول',
        });
        return;
      }

      authRateLimiter.clearSuccess(clientIp, username);
      setSessionCookie(req, res, session.token);

      if (gowaUrl) {
        // Phase 4: setup creates the first connection — reset that one
        // connection only, never the (empty) global relay set.
        wsBridge.resetConnection(resolveDefaultConnectionId());
      }

      res.status(201).json({
        code: 'SUCCESS',
        message: 'تم إنشاء حساب المسؤول الأول بنجاح',
        results: session,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/api/auth/login', async (req, res) => {
    const rawBody = (req.body ?? {}) as {username?: unknown};
    const rawUsername = typeof rawBody.username === 'string' ? rawBody.username.trim() : '';
    const clientIp = getClientIp(req);

    const limitStatus = authRateLimiter.check(clientIp, rawUsername);
    if (!limitStatus.allowed) {
      res.setHeader('Retry-After', String(limitStatus.retryAfterSec));
      res.status(429).json({
        code: 'RATE_LIMITED',
        message: 'محاولات دخول فاشلة متكررة، يرجى الانتظار والمحاولة لاحقًا',
      });
      return;
    }

    let username: string;
    let password: string;
    try {
      const parsed = parseSchema(loginAuthSchema, req.body ?? {});
      username = parsed.username;
      password = parsed.password;
    } catch (err) {
      handleRouteError(res, err);
      return;
    }

    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    if (
      envPasscode.length > 0 &&
      username.toLowerCase() === 'admin' &&
      safeComparePasscode(password, envPasscode) &&
      // Task 1.4 (S7, decision و): the passcode is a FIRST-ADMIN
      // bootstrap credential only — dead the moment an active admin
      // exists, so a leaked passcode is never a second admin login.
      countActiveAdmins() === 0
    ) {
      try {
        // Warn on every use while allowed (decision و): the passcode
        // must be cleared right after bootstrap.
        console.warn(
          '[auth] ADMIN_PASSCODE login used — clear ADMIN_PASSCODE now that an admin exists; ' +
            'the passcode is a bootstrap-only credential.',
        );
        const existingUsers = listUsers();
        // Review fix 5: the passcode may only bootstrap/reactivate an
        // ADMIN-role account. Matching on the username alone would hand
        // a session to an ordinary agent literally named `admin` (and
        // reactivate one that was deactivated).
        if (
          existingUsers.some((u) => u.username.toLowerCase() === 'admin' && u.role_slug !== 'admin')
        ) {
          // A non-admin account already owns the `admin` username: the
          // passcode cannot mint an admin under that name, and must not
          // hand the owner a session (nor crash on the UNIQUE
          // constraint). Answer as invalid credentials — the same
          // answer a wrong password gets.
          throw new GowaError(401, 'INVALID_CREDENTIALS', 'اسم الدخول أو كلمة المرور غير صحيحة');
        }
        let admin = existingUsers.find((u) => u.username.toLowerCase() === 'admin' && u.role_slug === 'admin');
        if (admin && !admin.is_active) {
          // Recovery after every admin was deactivated: reactivate the
          // existing admin row instead of creating a duplicate 'admin'
          // (which used to throw inside this branch and hang the
          // request — Express 4 does not catch async handler errors).
          const reactivated = await updateUserAsync(admin.id, {is_active: true});
          if (!reactivated) {
            throw new GowaError(500, 'USER_NOT_FOUND', 'تعذر استعادة حساب المسؤول');
          }
          admin = reactivated;
        }
        if (!admin) {
          admin = await createUserAsync({
            username: 'admin',
            display_name: 'المسؤول',
            role: 'admin',
            password: crypto.randomBytes(24).toString('hex'),
          });
        }
        const token = createSession(admin.id);
        authRateLimiter.clearSuccess(clientIp, username);
        setSessionCookie(req, res, token);
        res.json({code: 'SUCCESS', message: 'تم تسجيل الدخول بنجاح', results: {token, user: admin}});
      } catch (err) {
        // Any failure inside the bootstrap branch (duplicate admin,
        // DB error) must answer — never hang the request. A deliberate
        // GowaError (e.g. the 401 above) keeps its own status; anything
        // else answers 500 through handleRouteError.
        handleRouteError(res, err);
      }
      return;
    }

    const user = await authenticateUserAsync(username, password);
    if (!user) {
      authRateLimiter.recordFailure(clientIp, username);
      res.status(401).json({code: 'INVALID_CREDENTIALS', message: 'اسم الدخول أو كلمة المرور غير صحيحة'});
      return;
    }

    const token = createSession(user.id);
    authRateLimiter.clearSuccess(clientIp, username);
    setSessionCookie(req, res, token);
    res.json({code: 'SUCCESS', message: 'تم تسجيل الدخول بنجاح', results: {token, user}});
  });

  router.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.authToken) {
      deleteSession(req.authToken);
      wsBridge.disconnectSession(req.authToken);
    }
    clearSessionCookie(req, res);
    res.json({code: 'SUCCESS', message: 'تم تسجيل الخروج'});
  });

  // Task 1.1 (S4) — "sign out everywhere else": revokes every session of
  // the caller except the one making this call. The caller's live WS
  // sockets for the revoked sessions close lazily: the bridge drops a
  // socket at its next authenticated action once its session row is gone
  // (hasActiveSession in client-hub.ts).
  router.post('/api/auth/logout-everywhere', requireAuth, (req: AuthedRequest, res) => {
    const revokedCount = req.authToken
      ? deleteAllSessionsForUser(req.user!.id, hashSessionToken(req.authToken))
      : deleteAllSessionsForUser(req.user!.id);
    res.json({
      code: 'SUCCESS',
      message: 'تم تسجيل الخروج من كل الأجهزة الأخرى',
      results: {revokedCount},
    });
  });

  router.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({code: 'SUCCESS', message: 'ok', results: req.user});
  });

  router.put('/api/me/preferences', requireAuth, (req: AuthedRequest, res) => {
    try {
      const parsed = parseSchema(updatePreferencesSchema, req.body ?? {});
      const patch: {theme?: ThemePreference; language?: LanguagePreference} = {};
      if (parsed.theme !== undefined) patch.theme = parsed.theme;
      if (parsed.language !== undefined) patch.language = parsed.language;

      setUserPreferences(req.user!.id, patch);
      const updated = getUserById(req.user!.id);
      res.json({code: 'SUCCESS', message: 'تم حفظ التفضيلات', results: updated});
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/api/auth/ws-ticket', requireAuth, (req: AuthedRequest, res) => {
    const ticket = issueWsTicket(req.user!, req.authToken!);
    res.json({code: 'SUCCESS', message: 'ok', results: {ticket}});
  });

  router.get('/api/me/ratings', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json({code: 'SUCCESS', message: 'ok', results: getUserCloseRatings(req.user!.id)});
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/api/users', requireAuth, requirePermission('users', 'read'), (_req, res) => {
    res.json({code: 'SUCCESS', message: 'ok', results: listUsers()});
  });

  router.get('/api/users/ratings', requireAuth, requirePermission('users', 'read'), (_req, res) => {
    try {
      res.json({code: 'SUCCESS', message: 'ok', results: listUsersCloseRatingSummaries()});
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/api/users/:id/ratings', requireAuth, requirePermission('users', 'read'), (req, res) => {
    try {
      const userId = parsePositiveIntId(req.params.id, 'معرّف المستخدم');
      res.json({code: 'SUCCESS', message: 'ok', results: getUserCloseRatings(userId)});
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post(
    '/api/users',
    requireAuth,
    requirePermission('users', 'write'),
    async (req: AuthedRequest, res) => {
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
    },
  );

  router.patch(
    '/api/users/:id',
    requireAuth,
    requirePermission('users', 'write'),
    async (req: AuthedRequest, res) => {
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
    },
  );

  router.delete(
    '/api/users/:id',
    requireAuth,
    requirePermission('users', 'delete'),
    (req: AuthedRequest, res) => {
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
    },
  );

  // @deprecated Single-gateway route — use GET /api/settings/gateways.
  // Kept for compatibility; removed in a later cleanup once no caller
  // remains (specs/migration.md).
  router.get('/api/settings/gowa', requireAuth, requirePermission('settings', 'read'), (_req, res) => {
    const config = getGowaConfig();
    res.json({
      code: 'SUCCESS',
      message: 'ok',
      results: {
        gowa_url: config.url,
        gowa_username: config.username,
        has_password: Boolean(config.password),
      },
    });
  });

  // @deprecated Single-gateway route — use POST/PATCH /api/settings/gateways.
  // Kept for compatibility; removed in a later cleanup once no caller
  // remains (specs/migration.md).
  router.put('/api/settings/gowa', requireAuth, requirePermission('settings', 'write'), (req, res) => {
    try {
      const body = parseSchema(updateGowaSettingsSchema, req.body ?? {});
      const rawUrl = body.gowa_url;
      const username = body.gowa_username;
      const clearPassword = body.clear_password === true;
      const password =
        clearPassword
          ? ''
          : typeof body.gowa_password === 'string' && body.gowa_password.length > 0
            ? body.gowa_password
            : undefined;

      if (rawUrl) {
        validateGowaUrl(rawUrl);
      }

      setGowaConfig({
        url: rawUrl,
        username,
        password,
      });
      // Phase 4: the legacy single-gateway settings edit the first
      // (migrated) connection — reset that connection only.
      wsBridge.resetConnection(resolveDefaultConnectionId());

      const updated = getGowaConfig();
      res.json({
        code: 'SUCCESS',
        message: 'تم حفظ إعدادات خادم gowa',
        results: {
          gowa_url: updated.url,
          gowa_username: updated.username,
          has_password: Boolean(updated.password),
        },
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // @deprecated Single-gateway route — use POST /api/settings/gateways/test
  // (no id) or POST /api/settings/gateways/:id/test. Kept for
  // compatibility; removed in a later cleanup once no caller remains.
  router.post(
    '/api/settings/gowa/test',
    requireAuth,
    requirePermission('settings', 'write'),
    async (req, res) => {
      try {
        const body = parseSchema(testGowaSettingsSchema, req.body ?? {});
        const saved = getGowaConfig();
        const url = body.gowa_url && body.gowa_url.length > 0 ? body.gowa_url : saved.url;
        const canReuseCreds = canReuseSavedGowaCredentials(url, saved.url);
        const username =
          body.gowa_username !== undefined
            ? body.gowa_username
            : canReuseCreds
              ? saved.username
              : '';
        const password =
          typeof body.gowa_password === 'string' && body.gowa_password.length > 0
            ? body.gowa_password
            : canReuseCreds
              ? saved.password
              : '';

        const result = await probeGowa({url, username, password});
        res.json({
          code: result.ok ? 'SUCCESS' : result.code || 'FAILED',
          message: result.ok
            ? `تم الاتصال بنجاح (${result.devicesCount} حساب)`
            : result.error || 'فشل الاتصال',
          results: result,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
