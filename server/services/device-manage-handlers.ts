/**
 * Device create / alias / delete route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/devices.ts` — the register function
 * there only wires these handlers now. No behaviour change. The handlers
 * close over the WS bridge (device create/delete reset one connection),
 * so they are built by `makeDeviceManageHandlers`.
 */
import type {Response} from 'express';
import {deleteDeviceLocalRows, getGowaConnection, setAccountAlias} from '../db.ts';
import {GowaError, gowaFetch, type GowaDevice} from '../gowa-client.ts';
import {assertDeviceAccess, handleRouteError, readRequestConnectionId} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {
  buildLiveDeviceIndex,
  getConnectionDisplayName,
  listEnabledConnectionTargets,
  resolveConnectionForDeviceDelete,
  resolveWriteConnectionIdStrict,
} from './gateway-binding.ts';
import type {AuthedRequest} from '../types.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export interface DeviceManageDeps {
  wsBridge: GowaWsBridge;
}

export function makeDeviceManageHandlers({wsBridge}: DeviceManageDeps) {
  async function createDevice(req: AuthedRequest, res: Response): Promise<void> {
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
  }

  function patchDeviceAlias(req: AuthedRequest, res: Response): void {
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
  }

  async function deleteDevice(req: AuthedRequest, res: Response): Promise<void> {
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
  }

  return {createDevice, patchDeviceAlias, deleteDevice};
}
