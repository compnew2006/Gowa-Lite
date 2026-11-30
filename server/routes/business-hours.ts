import type {Router} from 'express';
import {getBusinessHoursSettings, upsertBusinessHoursSettings} from '../db.ts';
import {
  assertDeviceAccess,
  createApiRouter,
  handleRouteError,
  readRequestConnectionId,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {resolveWriteConnectionIdStrict} from '../services/gateway-binding.ts';
import type {AuthedRequest} from '../types.ts';
import {businessHoursUpdateSchema, parseSchema} from '../validation/schemas.ts';

/**
 * Track E1: business hours + auto-reply settings, per device.
 *
 * GET and PUT both require accounts:write (admin-only): the settings are
 * an admin-managed device configuration, like the close-rating prompt.
 * GET returns the library defaults for a device with no saved row.
 *
 * Stage 6 convergence: settings are per (connection, device) — the
 * route resolves the connection strictly (?connection_id= on GET, body
 * or query on PUT; 400 when the device is known on several connections
 * and none was given) and scopes both the access check and the repo
 * calls to it, so the same device on A and B keeps different hours.
 */
export function registerBusinessHoursRoutes(): Router {
  const router = createApiRouter();

  router.get(
    '/api/accounts/:deviceId/business-hours',
    requireAuth,
    requirePermission('accounts', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const connectionId = resolveWriteConnectionIdStrict(
          deviceId,
          readRequestConnectionId(req),
        );
        assertDeviceAccess(req.user, deviceId, connectionId);
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: getBusinessHoursSettings(deviceId, connectionId),
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.put(
    '/api/accounts/:deviceId/business-hours',
    requireAuth,
    requirePermission('accounts', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const connectionId = resolveWriteConnectionIdStrict(
          deviceId,
          readRequestConnectionId(req),
        );
        assertDeviceAccess(req.user, deviceId, connectionId);
        const body = parseSchema(businessHoursUpdateSchema, req.body ?? {});
        const updated = upsertBusinessHoursSettings(deviceId, body, connectionId);
        res.json({
          code: 'SUCCESS',
          message: 'تم حفظ إعدادات ساعات العمل والرد التلقائي',
          results: updated,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
