/**
 * Auth routes — thin wiring only (phase 5, task 5.3 / A2).
 *
 * Handler implementations live in `server/services/auth-session-handlers.ts`
 * (status / setup / login / logout / me / preferences / WS ticket),
 * `server/services/auth-users-handlers.ts` (user CRUD + ratings) and
 * `server/services/auth-settings-handlers.ts` (legacy single-gateway
 * settings). This file only maps method + path + guards to a handler.
 * No behaviour change.
 */
import type {Router} from 'express';
import {
  createApiRouter,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {makeAuthSessionHandlers} from '../services/auth-session-handlers.ts';
import {makeAuthUsersHandlers} from '../services/auth-users-handlers.ts';
import {makeAuthSettingsHandlers} from '../services/auth-settings-handlers.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export function registerAuthRoutes(wsBridge: GowaWsBridge): Router {
  const router = createApiRouter();
  const session = makeAuthSessionHandlers({wsBridge});
  const users = makeAuthUsersHandlers({wsBridge});
  const settings = makeAuthSettingsHandlers({wsBridge});

  router.get('/api/auth/status', session.getAuthStatus);
  router.post('/api/auth/setup', session.setupFirstAdmin);
  router.post('/api/auth/login', session.login);
  router.post('/api/auth/logout', requireAuth, session.logout);
  router.post('/api/auth/logout-everywhere', requireAuth, session.logoutEverywhere);
  router.get('/api/auth/me', requireAuth, session.getMe);
  router.put('/api/me/preferences', requireAuth, session.updatePreferences);
  router.post('/api/auth/ws-ticket', requireAuth, session.issueWsTicketHandler);
  router.get('/api/me/ratings', requireAuth, session.getMyRatings);
  router.get('/api/users', requireAuth, requirePermission('users', 'read'), users.listUsersHandler);
  router.get('/api/users/ratings', requireAuth, requirePermission('users', 'read'), users.listUsersRatings);
  router.get('/api/users/:id/ratings', requireAuth, requirePermission('users', 'read'), users.getUserRatings);
  router.post('/api/users', requireAuth, requirePermission('users', 'write'), users.createUser);
  router.patch('/api/users/:id', requireAuth, requirePermission('users', 'write'), users.updateUser);
  router.delete('/api/users/:id', requireAuth, requirePermission('users', 'delete'), users.deleteUserHandler);
  // @deprecated Single-gateway routes — use /api/settings/gateways.
  // Kept for compatibility; removed in a later cleanup once no caller
  // remains (specs/migration.md).
  router.get('/api/settings/gowa', requireAuth, requirePermission('settings', 'read'), settings.getGowaSettings);
  router.put('/api/settings/gowa', requireAuth, requirePermission('settings', 'write'), settings.putGowaSettings);
  router.post('/api/settings/gowa/test', requireAuth, requirePermission('settings', 'write'), settings.testGowaSettings);

  return router;
}
