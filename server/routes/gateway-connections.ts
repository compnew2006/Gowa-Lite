import type {Router} from 'express';
import {
  deleteGowaConnection,
  getConnectionByName,
  getGowaConnection,
  getGowaConnectionWithCredentials,
  createGowaConnection,
  listGowaConnections,
  listKnownDeviceIds,
  setGowaConnectionEnabled,
  setGowaConnectionStatus,
  updateGowaConnection,
  type GowaConfig,
  type GowaConnection,
} from '../db.ts';
import {GowaError, probeGowa, validateGowaUrl} from '../gowa-client.ts';
import {
  createApiRouter,
  handleRouteError,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import type {AuthedRequest} from '../types.ts';
import {
  createGatewayConnectionSchema,
  parseSchema,
  testGatewayConnectionSchema,
  updateGatewayConnectionSchema,
} from '../validation/schemas.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

// Phase 2 (multi-gateway) — gateway registry routes (specs/registry.md).
//
// Probing is IMPLICIT on save (the decided rule): POST/PATCH run
// probeGowa on the effective values and reject a failed probe with
// 400 CONNECTION_PROBE_FAILED — there is no separate "tested" state and
// no tested-gate code anywhere. POST /:id/test is interactive only
// (updates the stored status) and POST /test (no id) probes candidate
// values before a connection exists, without merging any saved values
// and without writing anything to the DB.
//
// Passwords and webhook secrets never leave the server: every response
// carries the public view (has_password / has_webhook_secret only).

type ProbeResult = Awaited<ReturnType<typeof probeGowa>>;

/**
 * Stage 6 (F8): every registry mutation is audit-logged with the acting
 * user, the connection and the operation — never any credential. The
 * no-id test probe has no connection yet, so it logs connection_id=-.
 */
function logGatewayAudit(
  userId: number | undefined,
  connectionId: string | null,
  operation: 'create' | 'update' | 'delete' | 'enable' | 'disable' | 'test',
): void {
  console.log(
    `[gateway-audit] user_id=${userId ?? '-'} connection_id=${connectionId ?? '-'} operation=${operation}`,
  );
}

function loadConnectionOr404(id: string): GowaConnection {
  const connection = getGowaConnection(id);
  if (!connection) {
    throw new GowaError(404, 'CONNECTION_NOT_FOUND', 'الاتصال غير موجود');
  }
  return connection;
}

async function probeOrReject(values: GowaConfig): Promise<ProbeResult> {
  const result = await probeGowa(values);
  if (!result.ok) {
    console.log(`[gateway-connections] probe failed code=${result.code ?? 'UNKNOWN'}`);
    throw new GowaError(
      400,
      'CONNECTION_PROBE_FAILED',
      result.error || 'فشل الاتصال بخادم gowa',
      {ok: false, code: result.code ?? 'UNKNOWN', error: result.error ?? ''},
    );
  }
  return result;
}

function probeStatusFor(result: ProbeResult): 'connected' | 'auth_failed' | 'unreachable' {
  if (result.ok) return 'connected';
  return result.code === 'GOWA_UNAUTHORIZED' ? 'auth_failed' : 'unreachable';
}

export function registerGatewayConnectionRoutes(
  // Stage 6 (F4): resetConnection(id) scopes a socket reset to one
  // connection; the global resetAndReconnect stays only for DELETE.
  wsBridge: Pick<GowaWsBridge, 'resetAndReconnect' | 'resetConnection'>,
): Router {
  const router = createApiRouter();

  router.get(
    '/api/settings/gateways',
    requireAuth,
    requirePermission('settings', 'read'),
    (_req, res) => {
      res.json({code: 'SUCCESS', message: 'ok', results: listGowaConnections()});
    },
  );

  router.post(
    '/api/settings/gateways',
    requireAuth,
    requirePermission('settings', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const body = parseSchema(createGatewayConnectionSchema, req.body ?? {});
        const url = validateGowaUrl(body.url);
        if (getConnectionByName(body.name)) {
          throw new GowaError(
            400,
            'CONNECTION_NAME_TAKEN',
            `اسم الاتصال «${body.name.trim()}» مستخدم بالفعل`,
          );
        }
        const enabled = body.enabled !== false;
        if (enabled) {
          await probeOrReject({url, username: body.username, password: body.password});
        }
        const created = createGowaConnection({
          name: body.name,
          url,
          username: body.username,
          password: body.password,
          webhook_secret: body.webhook_secret,
          enabled: body.enabled,
        });
        // Stage 6 (F9): a disabled connection is stored 'disabled' and has
        // no sockets to reset; an enabled one is 'connected' after its
        // successful probe and resets only its own sockets (F4).
        const stored = enabled
          ? setGowaConnectionStatus(created.id, 'connected', '')
          : setGowaConnectionStatus(created.id, 'disabled', '');
        if (enabled) wsBridge.resetConnection(created.id);
        logGatewayAudit(req.user?.id, created.id, 'create');
        res.status(201).json({
          code: 'SUCCESS',
          message: 'تم إنشاء الاتصال بنجاح',
          results: stored ?? created,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  // Interactive probe for a NEW connection (no id yet): candidate values
  // only — never merged with any saved connection, never written to DB.
  router.post(
    '/api/settings/gateways/test',
    requireAuth,
    requirePermission('settings', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const body = parseSchema(testGatewayConnectionSchema, req.body ?? {});
        const url = validateGowaUrl(body.url ?? '');
        const result = await probeGowa({
          url,
          username: body.username ?? '',
          password: body.password ?? '',
        });
        logGatewayAudit(req.user?.id, null, 'test');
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

  router.patch(
    '/api/settings/gateways/:id',
    requireAuth,
    requirePermission('settings', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const id = decodeRouteParam(req.params.id);
        const saved = loadConnectionOr404(id);
        const body = parseSchema(updateGatewayConnectionSchema, req.body ?? {});
        if (body.name !== undefined) {
          const clash = getConnectionByName(body.name);
          if (clash && clash.id !== id) {
            throw new GowaError(
              400,
              'CONNECTION_NAME_TAKEN',
              `اسم الاتصال «${body.name.trim()}» مستخدم بالفعل`,
            );
          }
        }
        // Probe only when a credential field changes; a name/enabled-only
        // patch never touches the network. A provided field replaces the
        // saved one; an omitted field keeps the saved value, so the user
        // never has to retype the password to change the URL.
        const credentialsChanged =
          body.url !== undefined || body.username !== undefined || body.password !== undefined;
        let effective: GowaConfig | null = null;
        if (credentialsChanged) {
          const creds = getGowaConnectionWithCredentials(id);
          if (!creds) throw new GowaError(404, 'CONNECTION_NOT_FOUND', 'الاتصال غير موجود');
          effective = {
            url: body.url !== undefined ? validateGowaUrl(body.url) : creds.url,
            username: body.username !== undefined ? body.username.trim() : creds.username,
            password: body.password !== undefined ? body.password : creds.password,
          };
          await probeOrReject(effective);
        }
        let updated: GowaConnection | null = saved;
        const {enabled, ...rest} = body;
        if (
          rest.name !== undefined ||
          rest.url !== undefined ||
          rest.username !== undefined ||
          rest.password !== undefined ||
          rest.webhook_secret !== undefined
        ) {
          updated = updateGowaConnection(id, {
            ...rest,
            url: rest.url !== undefined ? validateGowaUrl(rest.url) : undefined,
          });
        }
        if (enabled !== undefined) {
          updated = setGowaConnectionEnabled(id, enabled);
        }
        if (credentialsChanged && (updated?.enabled ?? saved.enabled)) {
          updated = setGowaConnectionStatus(id, 'connected', '');
        }
        if (updated) {
          console.log(`[gateway-connections] update id=${id} name=${updated.name}`);
        }
        // Stage 6 (F4): only a credential or enabled change can affect the
        // sockets — reset that connection only. A name-only (or
        // webhook-secret-only) patch touches no socket at all.
        if (credentialsChanged || enabled !== undefined) {
          wsBridge.resetConnection(id);
        }
        logGatewayAudit(req.user?.id, id, 'update');
        res.json({
          code: 'SUCCESS',
          message: 'تم تحديث الاتصال بنجاح',
          results: updated ?? saved,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.delete(
    '/api/settings/gateways/:id',
    requireAuth,
    requirePermission('settings', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const id = decodeRouteParam(req.params.id);
        const connection = loadConnectionOr404(id);
        // "Has devices" means locally known devices (listKnownDeviceIds),
        // not a live /devices read: a live-only check would let a
        // temporarily-down gateway's connection be deleted, orphaning its
        // whole local history unseen (specs/registry.md).
        const knownCount = listKnownDeviceIds().filter(
          (pair) => pair.connectionId === id,
        ).length;
        if (knownCount > 0) {
          throw new GowaError(
            400,
            'CONNECTION_HAS_DEVICES',
            `لا يمكن حذف الاتصال «${connection.name}» — ما زال مرتبطًا بـ ${knownCount} جهاز معروف`,
            {devices_count: knownCount, connection_id: id},
          );
        }
        deleteGowaConnection(id);
        wsBridge.resetAndReconnect();
        logGatewayAudit(req.user?.id, id, 'delete');
        res.json({code: 'SUCCESS', message: 'تم حذف الاتصال', results: {id}});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/settings/gateways/:id/test',
    requireAuth,
    requirePermission('settings', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const id = decodeRouteParam(req.params.id);
        const saved = getGowaConnectionWithCredentials(id);
        if (!saved) {
          throw new GowaError(404, 'CONNECTION_NOT_FOUND', 'الاتصال غير موجود');
        }
        const body = parseSchema(testGatewayConnectionSchema, req.body ?? {});
        // Same merge as the legacy /api/settings/gowa/test route: a body
        // field replaces the saved value, an omitted one reuses it.
        const url = validateGowaUrl(
          body.url !== undefined && body.url.trim() !== '' ? body.url : saved.url,
        );
        const username = body.username !== undefined ? body.username.trim() : saved.username;
        const password =
          typeof body.password === 'string' && body.password.length > 0
            ? body.password
            : saved.password;
        const result = await probeGowa({url, username, password});
        setGowaConnectionStatus(id, probeStatusFor(result), result.ok ? '' : result.error ?? '');
        logGatewayAudit(req.user?.id, id, 'test');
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

  router.post(
    '/api/settings/gateways/:id/enable',
    requireAuth,
    requirePermission('settings', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const id = decodeRouteParam(req.params.id);
        loadConnectionOr404(id);
        const updated = setGowaConnectionEnabled(id, true);
        wsBridge.resetConnection(id);
        logGatewayAudit(req.user?.id, id, 'enable');
        res.json({code: 'SUCCESS', message: 'تم تفعيل الاتصال', results: updated});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/settings/gateways/:id/disable',
    requireAuth,
    requirePermission('settings', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const id = decodeRouteParam(req.params.id);
        loadConnectionOr404(id);
        const updated = setGowaConnectionEnabled(id, false);
        wsBridge.resetConnection(id);
        logGatewayAudit(req.user?.id, id, 'disable');
        res.json({code: 'SUCCESS', message: 'تم تعطيل الاتصال', results: updated});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
