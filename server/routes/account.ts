import type {Router} from 'express';
import {deleteCachedAvatars} from '../db.ts';
import {GowaError, gowaFetch} from '../gowa-client.ts';
import {
  assertDeviceAccess,
  createApiRouter,
  decodeImageUpload,
  handleRouteError,
  readRequestConnectionId,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {resolveOwnedDeviceConnection} from '../services/gateway-binding.ts';
import {
  getAccountCloseRatings,
  updateAccountCloseRatingSettings,
} from '../services/chat-close-rating.ts';
import {
  buildDailyResetWsPayload,
  getDailyResetSettings,
  resetAssignedChatsForDevice,
  updateDailyResetSettings,
} from '../services/chat-daily-reset.ts';
import {normalizeSearchQuery} from '../services/chat-sync.ts';
import type {AuthedRequest} from '../types.ts';
import {
  closeRatingSettingsSchema,
  dailyResetSettingsSchema,
  parseSchema,
} from '../validation/schemas.ts';
import {
  BUSINESS_PROFILE_NOT_FOUND_CODE,
  BUSINESS_PROFILE_NOT_FOUND_MESSAGE,
  isMissingBusinessProfileErrorMessage,
} from '../../shared/business-profile.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export function registerAccountRoutes(wsBridge?: GowaWsBridge): Router {
  const router = createApiRouter();

  router.get(
    '/api/devices/:deviceId/close-ratings',
    requireAuth,
    requirePermission('accounts', 'read'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        // Review re-check 1: the settings and the report are scoped to
        // the (connection, device) pair — the route resolves the pair
        // and passes it through, so an agent on B can neither read nor
        // change A's rating settings or report.
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        res.json({code: 'SUCCESS', message: 'ok', results: getAccountCloseRatings(deviceId, connectionId)});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.put(
    '/api/devices/:deviceId/close-ratings',
    requireAuth,
    requirePermission('accounts', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        // Review re-check 1: same pair resolution as the GET above.
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        const parsed = parseSchema(closeRatingSettingsSchema, req.body ?? {});
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: updateAccountCloseRatingSettings(deviceId, parsed, connectionId),
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/daily-reset',
    requireAuth,
    requirePermission('accounts', 'read'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        res.json({code: 'SUCCESS', message: 'ok', results: getDailyResetSettings(deviceId, connectionId)});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.put(
    '/api/devices/:deviceId/daily-reset',
    requireAuth,
    requirePermission('accounts', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        const body = parseSchema(dailyResetSettingsSchema, req.body ?? {});
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        const updated = updateDailyResetSettings(deviceId, body, new Date(), connectionId);
        res.json({code: 'SUCCESS', message: 'ok', results: updated});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/daily-reset/run',
    requireAuth,
    requirePermission('accounts', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        const result = resetAssignedChatsForDevice(deviceId, {
          actorUserId: req.user!.id,
          actorName: req.user!.display_name,
          trigger: 'manual',
          connectionId,
        });
        if (result && result.reset_count > 0) {
          wsBridge?.broadcast(buildDailyResetWsPayload(result));
        }
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/user/privacy',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      try {
        assertDeviceAccess(req.user, deviceId);
        const data = await gowaFetch('/user/my/privacy', {
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: data});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/user/contacts',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      try {
        assertDeviceAccess(req.user, deviceId);
        const data = await gowaFetch<{data?: unknown[]} | null>('/user/my/contacts', {
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
        });
        res.json({code: 'SUCCESS', message: 'ok', results: data?.data ?? []});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/user/pushname',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {push_name?: unknown};
      const pushName = typeof body.push_name === 'string' ? body.push_name.trim() : '';
      if (!pushName) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'الاسم مطلوب'});
        return;
      }
      try {
        assertDeviceAccess(req.user, deviceId);
        await gowaFetch('/user/pushname', {
          method: 'POST',
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
          body: {push_name: pushName},
        });
        res.json({code: 'SUCCESS', message: 'تم تحديث اسم الحساب'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/user/avatar',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const body = req.body as {filename?: unknown; mimeType?: unknown; dataBase64?: unknown};
      try {
        assertDeviceAccess(req.user, deviceId);
        const {filename, blob} = decodeImageUpload(body.filename, body.mimeType, body.dataBase64);
        const form = new FormData();
        form.append('avatar', blob, filename);
        await gowaFetch('/user/avatar', {
          method: 'POST',
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
          formData: form,
        });
        deleteCachedAvatars(deviceId);
        res.json({code: 'SUCCESS', message: 'تم تحديث الصورة الشخصية'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/user/avatar',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const rawPhone = typeof req.query.phone === 'string' ? req.query.phone : '';
      const phone = normalizeSearchQuery(rawPhone);
      const isPreview = req.query.is_preview === 'true';
      const isCommunity = req.query.is_community === 'true';
      if (!phone) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'الرقم أو المعرّف مطلوب'});
        return;
      }
      try {
        assertDeviceAccess(req.user, deviceId);
        const result = await gowaFetch('/user/avatar', {
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
          query: {
            phone,
            is_preview: isPreview ? true : undefined,
            is_community: isCommunity ? true : undefined,
          },
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/user/info',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const rawPhone = typeof req.query.phone === 'string' ? req.query.phone : '';
      const phone = normalizeSearchQuery(rawPhone);
      if (!phone) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'الرقم أو المعرّف مطلوب'});
        return;
      }
      try {
        assertDeviceAccess(req.user, deviceId);
        const result = await gowaFetch('/user/info', {
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
          query: {phone},
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/user/check',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const rawPhone = typeof req.query.phone === 'string' ? req.query.phone : '';
      const phone = normalizeSearchQuery(rawPhone);
      if (!phone) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'الرقم مطلوب'});
        return;
      }
      try {
        assertDeviceAccess(req.user, deviceId);
        const result = await gowaFetch('/user/check', {
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
          query: {phone},
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:deviceId/user/business-profile',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const rawPhone = typeof req.query.phone === 'string' ? req.query.phone : '';
      const phone = normalizeSearchQuery(rawPhone);
      if (!phone) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: 'الرقم مطلوب'});
        return;
      }
      try {
        assertDeviceAccess(req.user, deviceId);
        const result = await gowaFetch('/user/business-profile', {
          deviceId,
          connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
          query: {phone},
        });
        res.json({code: 'SUCCESS', message: 'ok', results: result});
      } catch (err) {
        // A personal (non-business) number has no business profile: the
        // gateway reports it as a 500 `missing jid in business profile`.
        // That case — and only that case — becomes a 404 so the UI can
        // show an informative empty state; real gateway failures stay 502.
        if (err instanceof GowaError && isMissingBusinessProfileErrorMessage(err.message)) {
          res.status(404).json({
            code: BUSINESS_PROFILE_NOT_FOUND_CODE,
            message: BUSINESS_PROFILE_NOT_FOUND_MESSAGE,
          });
          return;
        }
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
