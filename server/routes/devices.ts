import type {Router} from 'express';
import {deleteDeviceLocalRows, getAccountAlias, getAccountAliases, getGowaConnection, listKnownDeviceIds, setAccountAlias} from '../db.ts';
import {GowaError} from '../errors.ts';
import {
  gowaFetch,
  type GowaDevice,
  type GowaDeviceStatus,
  type GowaLoginQr,
  type GowaPairCode,
} from '../gowa-client.ts';
import {buildGowaAssetUrl, sendGowaAsset} from '../media-access.ts';
import {
  assertDeviceAccess,
  createApiRouter,
  handleRouteError,
  readRequestConnectionId,
  requireAnyPermission,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {filterAllowedDevices} from '../rbac.ts';
import {decodeRouteParam} from '../security.ts';
import {resolveAccountDisplayName} from '../services/chat-sync.ts';
import {listDevicesForAllConnections} from '../services/connection-device-list.ts';
import {
  buildLiveDeviceIndex,
  getConnectionDisplayName,
  listEnabledConnectionTargets,
  resolveConnectionForDeviceDelete,
  resolveDefaultConnectionId,
  resolveRoutingConnectionId,
  resolveWriteConnectionIdStrict,
} from '../services/gateway-binding.ts';
import type {AuthedRequest} from '../types.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export function registerDeviceRoutes(wsBridge: GowaWsBridge): Router {
  const router = createApiRouter();

  router.get(
    '/api/unified/accounts',
    requireAuth,
    requireAnyPermission([
      'accounts:read',
      'accounts:assign',
      'chats:read',
      'schedules:read',
      'groups:read',
      'misc:status.read',
      'misc:channels.manage',
      'misc:calls.reject',
      'users:read',
      'users:write',
    ]),
    async (req: AuthedRequest, res) => {
      const aliases = getAccountAliases();
      try {
        // Phase 5: every enabled connection is listed live (Promise.allSettled
        // in listDevicesForAllConnections); a down connection falls back to
        // its cached devices, a disabled one contributes cached devices only.
        // The same device id on two connections appears twice, tagged.
        const {perConnection} = await listDevicesForAllConnections({includeDisabledCached: true});
        const summary = perConnection.flatMap((entry) =>
          filterAllowedDevices(req.user!, entry.devices).map((device) => ({
            id: device.id,
            display_name: resolveAccountDisplayName(device, aliases, entry.connectionId),
            phone_number: device.phone_number ?? null,
            state: device.state,
            jid: device.jid ?? null,
            connection_id: entry.connectionId,
            connection_name: entry.connectionName,
            source: entry.source,
            connection_status: entry.connection_status,
          })),
        );
        res.json({code: 'SUCCESS', message: 'ok', results: summary});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/users/assignable-accounts',
    requireAuth,
    requireAnyPermission(['users:read', 'users:write', 'accounts:assign']),
    async (req: AuthedRequest, res) => {
      const aliases = getAccountAliases();
      const knownIds = listKnownDeviceIds();

      // Phase 5: every enabled connection is listed live (isolated — one
      // down connection never fails the list); a down connection falls
      // back to its cached devices, a disabled one contributes cached
      // devices only. The same device id on two connections appears twice,
      // tagged per connection.
      const {perConnection, connectionErrors} = await listDevicesForAllConnections({
        timeoutMs: 5_000,
        includeDisabledCached: true,
      });
      const gowaReachable = perConnection.some((entry) => entry.source === 'live');
      const errorMessage = connectionErrors[0]?.message;

      const byKey = new Map<
        string,
        {
          id: string;
          display_name: string;
          phone_number: string | null;
          state: GowaDevice['state'];
          jid: string | null;
          source: 'live' | 'cached';
          connection_id: string;
          connection_name: string;
          connection_status: 'connected' | 'unreachable' | 'disabled';
        }
      >();

      for (const entry of perConnection) {
        for (const dev of entry.devices) {
          byKey.set(`${entry.connectionId}::${dev.id}`, {
            id: dev.id,
            display_name: resolveAccountDisplayName(dev, aliases, entry.connectionId),
            phone_number: dev.phone_number ?? null,
            state: dev.state,
            jid: dev.jid ?? null,
            source: entry.source,
            connection_id: entry.connectionId,
            connection_name: entry.connectionName,
            connection_status: entry.connection_status,
          });
        }
      }

      // Cached known devices with no live or fallback entry yet (a device
      // known locally but no longer listed by its gateway). Its connection
      // keeps the listing's status when known, else 'unreachable'.
      const statusByConnection = new Map(
        perConnection.map((entry) => [entry.connectionId, entry.connection_status]),
      );
      for (const {connectionId, deviceId: id} of knownIds) {
        const key = `${connectionId}::${id}`;
        if (byKey.has(key)) continue;
        // A '' (transitional) pair is connection-ambiguous: when the same
        // bare device id is already listed under a real connection, the ''
        // shadow row would duplicate it (dev-1 twice in the phase-9
        // regression). Skip it — the device is represented already. When
        // no real connection lists it, the '' row is still added below,
        // preserving the no-connection fallback.
        if (connectionId === '') {
          const represented = Array.from(byKey.keys()).some((k) => k.endsWith(`::${id}`));
          if (represented) continue;
        }
        byKey.set(key, {
          id,
          display_name: aliases[`${connectionId}::${id}`] ?? aliases[id] ?? id,
          phone_number: null,
          state: 'disconnected',
          jid: null,
          source: 'cached',
          connection_id: connectionId,
          connection_name: getConnectionDisplayName(connectionId),
          connection_status: statusByConnection.get(connectionId) ?? 'unreachable',
        });
      }

      const accounts = filterAllowedDevices(req.user!, Array.from(byKey.values()));
      res.json({
        code: 'SUCCESS',
        message: 'ok',
        results: {
          gowa_reachable: gowaReachable,
          error_message: errorMessage,
          connection_errors: connectionErrors,
          accounts,
        },
      });
    },
  );

  router.get(
    '/api/devices',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      try {
        const aliases = getAccountAliases();
        // Phase 5: every enabled connection is listed live (isolated —
        // one down connection never fails the list); a down connection
        // falls back to its cached devices, a disabled one contributes
        // cached devices only. The same device id on two connections
        // appears twice, tagged.
        const {perConnection, connectionErrors} = await listDevicesForAllConnections({
          includeDisabledCached: true,
        });
        const enriched = perConnection.flatMap((entry) =>
          filterAllowedDevices(req.user!, entry.devices).map((device) => ({
            ...device,
            alias: getAccountAlias(device.id, entry.connectionId),
            resolved_name: resolveAccountDisplayName(device, aliases, entry.connectionId),
            connection_id: entry.connectionId,
            connection_name: entry.connectionName,
            source: entry.source,
            connection_status: entry.connection_status,
          })),
        );
        res.json({code: 'SUCCESS', message: 'ok', results: enriched, connection_errors: connectionErrors});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      if (req.user!.allowed_device_ids.length > 0) {
        res.status(403).json({
          code: 'DEVICE_FORBIDDEN',
          message: 'الحسابات المقيدة بأجهزة محددة لا يمكنها إنشاء حسابات جديدة',
        });
        return;
      }
      const body = req.body as {device_id?: unknown; display_name?: unknown; connection_id?: unknown};
      const deviceId = typeof body.device_id === 'string' ? body.device_id.trim() : '';
      const displayName = typeof body.display_name === 'string' ? body.display_name.trim() : '';
      try {
        // Stage 6 (F6): the device is created on ONE chosen connection.
        // An explicit connection_id must exist and be enabled; without one,
        // a single enabled connection is used, and several enabled
        // connections make the choice mandatory (400) — never a guess.
        const requestedConnectionId =
          typeof body.connection_id === 'string' ? body.connection_id.trim() : '';
        let connectionId: string;
        if (requestedConnectionId) {
          const target = getGowaConnection(requestedConnectionId);
          if (!target) {
            throw new GowaError(404, 'CONNECTION_NOT_FOUND', 'الاتصال المحدد غير موجود');
          }
          if (!target.enabled) {
            throw new GowaError(400, 'CONNECTION_DISABLED', 'الاتصال المحدد معطّل');
          }
          connectionId = target.id;
        } else {
          const enabled = listEnabledConnectionTargets();
          if (enabled.length === 0) {
            throw new GowaError(400, 'NO_ENABLED_CONNECTIONS', 'لا يوجد اتصال مفعّل لإنشاء الحساب عليه');
          }
          if (enabled.length > 1) {
            throw new GowaError(
              400,
              'CONNECTION_REQUIRED',
              'يرجى تحديد الاتصال الذي سيتم إنشاء الحساب عليه',
            );
          }
          connectionId = enabled[0]!.id;
        }
        const created = await gowaFetch<GowaDevice>('/devices', {
          method: 'POST',
          connectionId,
          body: deviceId ? {device_id: deviceId} : {},
        });
        if (displayName && created?.id) {
          setAccountAlias(created.id, displayName, connectionId);
        }
        // Phase 4: the device was created on this connection only.
        wsBridge.resetConnection(connectionId);
        res.status(201).json({
          code: 'SUCCESS',
          message: 'تم إضافة الحساب بنجاح',
          results: {
            ...created,
            connection_id: connectionId,
            connection_name: getConnectionDisplayName(connectionId),
            alias: displayName,
            resolved_name: displayName || created?.display_name || created?.id,
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.patch(
    '/api/devices/:id/alias',
    requireAuth,
    requirePermission('accounts', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        // Stage 6 convergence: aliases are per (connection, device) —
        // resolve strictly (400 on an ambiguous device without a
        // connection) and check + write that scope only.
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req));
        assertDeviceAccess(req.user, deviceId, connectionId);
        const body = req.body as {alias?: unknown};
        const alias = typeof body.alias === 'string' ? body.alias.trim() : '';
        const aliases = setAccountAlias(deviceId, alias, connectionId);
        res.json({
          code: 'SUCCESS',
          message: 'تم تحديث اسم عرض الحساب',
          results: {device_id: deviceId, alias: aliases[`${connectionId}::${deviceId}`] ?? aliases[deviceId] ?? ''},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.delete(
    '/api/devices/:id',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        assertDeviceAccess(req.user, deviceId);
        // Stage 6 convergence (item 2): resolve the delete target from
        // the live index first — a device unknown everywhere 404s
        // (DEVICE_CONNECTION_UNKNOWN) before any gateway is touched. An
        // explicit ?connection_id= is strict, and a locally-known device
        // on several connections without one is 400
        // DEVICE_CONNECTION_AMBIGUOUS — never a silent pick of one
        // connection's copy. The access check is re-run against the
        // resolved connection, so an agent holding (A,d1) cannot delete
        // the (B,d1) copy.
        const requestedConnectionId =
          typeof req.query.connection_id === 'string' ? req.query.connection_id.trim() : '';
        const liveIndex =
          typeof wsBridge.listUpstreamConnections === 'function'
            ? buildLiveDeviceIndex(wsBridge.listUpstreamConnections())
            : undefined;
        const connectionId = resolveConnectionForDeviceDelete(
          deviceId,
          requestedConnectionId || undefined,
          liveIndex,
        );
        if (connectionId === null) {
          throw new GowaError(
            404,
            'DEVICE_CONNECTION_UNKNOWN',
            `لا يوجد اتصال معروف للجهاز ${deviceId || '؟'}`,
          );
        }
        assertDeviceAccess(req.user, deviceId, connectionId);
        await gowaFetch(`/devices/${encodeURIComponent(deviceId)}`, {
          method: 'DELETE',
          connectionId,
        });
        // Phase 2 (multi-gateway, specs/registry.md task 2.6): after the
        // gateway delete, drop the local rows that make this device
        // "known" — the scoped alias key plus user_device_access,
        // chat_assignments and chat_sync_state for (connection_id,
        // device_id) — so the connection can later pass the
        // CONNECTION_HAS_DEVICES gate. Every other row (messages, notes,
        // ratings, lifecycle events, ...) is deliberately KEPT:
        // re-adding the same device on the same connection revives its
        // history; those orphans are purged only when the whole
        // connection is deleted.
        if (connectionId !== null) {
          deleteDeviceLocalRows(connectionId, deviceId);
        }
        // Phase 4: the device was deleted from this connection only.
        wsBridge.resetConnection(connectionId);
        res.json({code: 'SUCCESS', message: 'تم حذف الحساب'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:id/login',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        // Stage 6 convergence (3b): resolve the connection strictly
        // (400 on an ambiguous device without one) and check + call
        // that scope only. The qr_link carries the connection so the
        // qr-image fetch resolves to the same gateway.
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveRoutingConnectionId(deviceId, readRequestConnectionId(req));
        assertDeviceAccess(req.user, deviceId, connectionId);
        const qr = await gowaFetch<GowaLoginQr>(`/devices/${encodeURIComponent(deviceId)}/login`, {
          connectionId,
        });
        const qrRoute = `/api/devices/${encodeURIComponent(deviceId)}/qr-image`;
        const lifetime = Math.max(1, Math.min(300, Number(qr.qr_duration) || 30));
        // Review fix 8: the connection is signed INSIDE the link (as
        // for media links in media-access.ts) — the old unsigned
        // `&connection_id=` appendage let anyone retarget the QR fetch
        // at another gateway.
        const signedQrLink = buildGowaAssetUrl(qrRoute, deviceId, '', qr.qr_link, lifetime * 1000, connectionId);
        res.json({code: 'SUCCESS', message: 'ok', results: {
          ...qr,
          qr_link: signedQrLink,
        }});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:id/login/code',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveRoutingConnectionId(deviceId, readRequestConnectionId(req));
        assertDeviceAccess(req.user, deviceId, connectionId);
        const body = req.body as {phone?: unknown};
        const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
        if (!phone) {
          res.status(400).json({code: 'VALIDATION_ERROR', message: 'رقم الهاتف مطلوب'});
          return;
        }
        const code = await gowaFetch<GowaPairCode>(
          `/devices/${encodeURIComponent(deviceId)}/login/code`,
          {method: 'POST', connectionId, query: {phone}},
        );
        res.json({code: 'SUCCESS', message: 'ok', results: code});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:id/logout',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveRoutingConnectionId(deviceId, readRequestConnectionId(req));
        assertDeviceAccess(req.user, deviceId, connectionId);
        await gowaFetch(`/devices/${encodeURIComponent(deviceId)}/logout`, {
          method: 'POST',
          connectionId,
        });
        res.json({code: 'SUCCESS', message: 'تم تسجيل خروج الحساب'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:id/reconnect',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveRoutingConnectionId(deviceId, readRequestConnectionId(req));
        assertDeviceAccess(req.user, deviceId, connectionId);
        await gowaFetch(`/devices/${encodeURIComponent(deviceId)}/reconnect`, {
          method: 'POST',
          connectionId,
        });
        res.json({code: 'SUCCESS', message: 'تم إرسال طلب إعادة الاتصال'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:id/status',
    requireAuth,
    requirePermission('accounts', 'read'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        assertDeviceAccess(req.user, deviceId);
        const connectionId = resolveRoutingConnectionId(deviceId, readRequestConnectionId(req));
        assertDeviceAccess(req.user, deviceId, connectionId);
        const status = await gowaFetch<GowaDeviceStatus>(
          `/devices/${encodeURIComponent(deviceId)}/status`,
          {connectionId},
        );
        res.json({code: 'SUCCESS', message: 'ok', results: status});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get(
    '/api/devices/:id/qr-image',
    requireAuth,
    requirePermission('accounts', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.id);
        assertDeviceAccess(req.user, deviceId);
        // Review fix 8: the connection may arrive as the signed
        // `connectionId` query param the login route issued (preferred)
        // or as an explicit `connection_id=` — sendGowaAsset verifies
        // the signature and refuses a caller-resolved connection that
        // differs from the signed one.
        const signedConnectionId =
          typeof req.query.connectionId === 'string' ? req.query.connectionId.trim() : '';
        const connectionId = resolveRoutingConnectionId(
          deviceId,
          readRequestConnectionId(req) ?? (signedConnectionId || undefined),
        );
        assertDeviceAccess(req.user, deviceId, connectionId);
        const qrRoute = `/api/devices/${encodeURIComponent(deviceId)}/qr-image`;
        await sendGowaAsset(req, res, qrRoute, deviceId, '', connectionId);
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
