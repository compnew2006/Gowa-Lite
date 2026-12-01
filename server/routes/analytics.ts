import type {Router} from 'express';
import {
  createApiRouter,
  handleRouteError,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import type {AuthedRequest} from '../types.ts';
import {getAnalyticsAgents, getAnalyticsOverview} from '../services/analytics-service.ts';

/**
 * Track D1: read-only dashboard numbers (admin only, analytics:read).
 *
 * Both endpoints compute on demand from existing tables (no cache in v1)
 * and never write. The overview covers the current Riyadh day; the agents
 * endpoint lists one row per active non-admin user (admins never appear,
 * inactive users never appear).
 *
 * Task 1.6 (S8): both endpoints pass req.user so a device-restricted
 * caller sees only their own pairs' numbers (agents: only their own
 * row); an unrestricted caller still sees the totals as before.
 */
export function registerAnalyticsRoutes(): Router {
  const router = createApiRouter();

  router.get(
    '/api/analytics/overview',
    requireAuth,
    requirePermission('analytics', 'read'),
    (req: AuthedRequest, res) => {
      try {
        res.json({code: 'SUCCESS', message: 'ok', results: getAnalyticsOverview(Date.now(), req.user)});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/analytics/agents',
    requireAuth,
    requirePermission('analytics', 'read'),
    (req: AuthedRequest, res) => {
      try {
        res.json({code: 'SUCCESS', message: 'ok', results: getAnalyticsAgents(Date.now(), req.user)});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
