/**
 * Auth session route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/auth.ts` — the register function
 * there only wires these handlers now. No behaviour change. The handlers
 * close over the WS bridge (setup/login reset/disconnect sessions) and a
 * per-register-call `AuthRateLimiter` (created in the factory, exactly
 * as `registerAuthRoutes` created it before).
 */
import crypto from 'node:crypto';
import type {Response} from 'express';
import {GowaError} from '../errors.ts';
import {
  authenticateUserAsync,
  countActiveAdmins,
  createSession,
  createUserAsync,
  deleteAllSessionsForUser,
  deleteSession,
  getGowaConfig,
  getSessionUser,
  getUserById,
  hasAnyUsers,
  hashPasswordAsync,
  hashSessionToken,
  initializeFirstAdmin,
  listUsers,
  setUserPreferences,
  updateUserAsync,
  type LanguagePreference,
  type ThemePreference,
} from '../db.ts';
import {validateGowaUrl} from '../gowa-client.ts';
import {resolveDefaultConnectionId} from './gateway-binding.ts';
import {getUserCloseRatings} from './chat-close-rating.ts';
import {
  clearSessionCookie,
  extractAuthToken,
  handleRouteError,
  setSessionCookie,
  safeComparePasscode,
} from '../middleware/auth.ts';
import {AuthRateLimiter, getClientIp} from '../security.ts';
import type {AuthedRequest} from '../types.ts';
import {loginAuthSchema, parseSchema, setupAuthSchema, updatePreferencesSchema} from '../validation/schemas.ts';
import {issueWsTicket, type GowaWsBridge} from '../ws-bridge.ts';

export interface AuthSessionDeps {
  wsBridge: GowaWsBridge;
}

export function makeAuthSessionHandlers({wsBridge}: AuthSessionDeps) {
  const authRateLimiter = new AuthRateLimiter();

  function getAuthStatus(req: AuthedRequest, res: Response): void {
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
  }

  async function setupFirstAdmin(req: AuthedRequest, res: Response): Promise<void> {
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
  }

  async function login(req: AuthedRequest, res: Response): Promise<void> {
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
  }

  function logout(req: AuthedRequest, res: Response): void {
    if (req.authToken) {
      deleteSession(req.authToken);
      wsBridge.disconnectSession(req.authToken);
    }
    clearSessionCookie(req, res);
    res.json({code: 'SUCCESS', message: 'تم تسجيل الخروج'});
  }

  // Task 1.1 (S4) — "sign out everywhere else": revokes every session of
  // the caller except the one making this call. The caller's live WS
  // sockets for the revoked sessions close lazily: the bridge drops a
  // socket at its next authenticated action once its session row is gone
  // (hasActiveSession in client-hub.ts).
  function logoutEverywhere(req: AuthedRequest, res: Response): void {
    const revokedCount = req.authToken
      ? deleteAllSessionsForUser(req.user!.id, hashSessionToken(req.authToken))
      : deleteAllSessionsForUser(req.user!.id);
    res.json({
      code: 'SUCCESS',
      message: 'تم تسجيل الخروج من كل الأجهزة الأخرى',
      results: {revokedCount},
    });
  }

  function getMe(req: AuthedRequest, res: Response): void {
    res.json({code: 'SUCCESS', message: 'ok', results: req.user});
  }

  function updatePreferences(req: AuthedRequest, res: Response): void {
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
  }

  function issueWsTicketHandler(req: AuthedRequest, res: Response): void {
    const ticket = issueWsTicket(req.user!, req.authToken!);
    res.json({code: 'SUCCESS', message: 'ok', results: {ticket}});
  }

  function getMyRatings(req: AuthedRequest, res: Response): void {
    try {
      res.json({code: 'SUCCESS', message: 'ok', results: getUserCloseRatings(req.user!.id)});
    } catch (err) {
      handleRouteError(res, err);
    }
  }

  return {
    getAuthStatus,
    setupFirstAdmin,
    login,
    logout,
    logoutEverywhere,
    getMe,
    updatePreferences,
    issueWsTicketHandler,
    getMyRatings,
  };
}
