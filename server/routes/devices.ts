/**
 * Device routes — thin wiring only (phase 5, task 5.3 / A2).
 *
 * Handler implementations live in `server/services/device-accounts-handlers.ts`
 * (listings), `server/services/device-manage-handlers.ts` (create / alias /
 * delete — needs the WS bridge) and `server/services/device-login-handlers.ts`
 * (login / logout / reconnect / status / QR). This file only maps method +
 * path + guards to a handler. No behaviour change.
 */
import type {Router} from 'express';
import {
  createApiRouter,
  requireAnyPermission,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {
  listAssignableAccounts,
  listDevices,
  listUnifiedAccounts,
} from '../services/device-accounts-handlers.ts';
import {makeDeviceManageHandlers} from '../services/device-manage-handlers.ts';
import {
  getDeviceLogin,
  getDeviceQrImage,
  getDeviceStatus,
  postDeviceLoginCode,
  postDeviceLogout,
  postDeviceReconnect,
} from '../services/device-login-handlers.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export function registerDeviceRoutes(wsBridge: GowaWsBridge): Router {
  const router = createApiRouter();
  const manage = makeDeviceManageHandlers({wsBridge});

  const accountsRead = requireAnyPermission([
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
  ]);

  router.get('/api/unified/accounts', requireAuth, accountsRead, listUnifiedAccounts);
  router.get('/api/users/assignable-accounts', requireAuth, requireAnyPermission(['users:read', 'users:write', 'accounts:assign']), listAssignableAccounts);
  router.get('/api/devices', requireAuth, requirePermission('accounts', 'read'), listDevices);
  router.post('/api/devices', requireAuth, requirePermission('accounts', 'write'), manage.createDevice);
  router.patch('/api/devices/:id/alias', requireAuth, requirePermission('accounts', 'write'), manage.patchDeviceAlias);
  router.delete('/api/devices/:id', requireAuth, requirePermission('accounts', 'write'), manage.deleteDevice);
  router.get('/api/devices/:id/login', requireAuth, requirePermission('accounts', 'write'), getDeviceLogin);
  router.post('/api/devices/:id/login/code', requireAuth, requirePermission('accounts', 'write'), postDeviceLoginCode);
  router.post('/api/devices/:id/logout', requireAuth, requirePermission('accounts', 'write'), postDeviceLogout);
  router.post('/api/devices/:id/reconnect', requireAuth, requirePermission('accounts', 'write'), postDeviceReconnect);
  router.get('/api/devices/:id/status', requireAuth, requirePermission('accounts', 'read'), getDeviceStatus);
  router.get('/api/devices/:id/qr-image', requireAuth, requirePermission('accounts', 'write'), getDeviceQrImage);

  return router;
}
