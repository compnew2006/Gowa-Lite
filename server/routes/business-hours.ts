import type {Router} from 'express';
import {getBusinessHoursSettings, upsertBusinessHoursSettings} from '../db.ts';
import {
  assertDeviceAccess,
  createApiRouter,
  handleRouteError,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import type {AuthedRequest} from '../types.ts';
import {businessHoursUpdateSchema, parseSchema} from '../validation/schemas.ts';

/**
 * Track E1: business hours + auto-reply settings, per device.
 *
 * GET and PUT both require accounts:write (admin-only): the settings are
 * an admin-managed device configuration, like the close-rating prompt.
 * GET returns the library defaults for a device with no saved row.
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
        assertDeviceAccess(req.user, deviceId);
        res.json({code: 'SUCCESS', message: 'ok', results: getBusinessHoursSettings(deviceId)});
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
        assertDeviceAccess(req.user, deviceId);
        const body = parseSchema(businessHoursUpdateSchema, req.body ?? {});
        const updated = upsertBusinessHoursSettings(deviceId, body);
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
