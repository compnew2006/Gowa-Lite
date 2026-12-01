/**
 * Legacy single-gateway settings route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/auth.ts` — the register function
 * there only wires these handlers now. No behaviour change. The PUT
 * handler closes over the WS bridge (it resets the first connection),
 * so the handlers are built by `makeAuthSettingsHandlers`.
 *
 * @deprecated Single-gateway routes — use /api/settings/gateways.
 * Kept for compatibility; removed in a later cleanup once no caller
 * remains (specs/migration.md).
 */
import type {Response} from 'express';
import {getGowaConfig, setGowaConfig} from '../db.ts';
import {probeGowa, validateGowaUrl} from '../gowa-client.ts';
import {resolveDefaultConnectionId} from './gateway-binding.ts';
import {handleRouteError} from '../middleware/auth.ts';
import {canReuseSavedGowaCredentials} from '../security.ts';
import type {AuthedRequest} from '../types.ts';
import {parseSchema, testGowaSettingsSchema, updateGowaSettingsSchema} from '../validation/schemas.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

export interface AuthSettingsDeps {
  wsBridge: GowaWsBridge;
}

export function makeAuthSettingsHandlers({wsBridge}: AuthSettingsDeps) {
  function getGowaSettings(_req: AuthedRequest, res: Response): void {
    const config = getGowaConfig();
    res.json({
      code: 'SUCCESS',
      message: 'ok',
      results: {
        gowa_url: config.url,
        gowa_username: config.username,
        has_password: Boolean(config.password),
      },
    });
  }

  function putGowaSettings(req: AuthedRequest, res: Response): void {
    try {
      const body = parseSchema(updateGowaSettingsSchema, req.body ?? {});
      const rawUrl = body.gowa_url;
      const username = body.gowa_username;
      const clearPassword = body.clear_password === true;
      const password =
        clearPassword
          ? ''
          : typeof body.gowa_password === 'string' && body.gowa_password.length > 0
            ? body.gowa_password
            : undefined;

      if (rawUrl) {
        validateGowaUrl(rawUrl);
      }

      setGowaConfig({
        url: rawUrl,
        username,
        password,
      });
      // Phase 4: the legacy single-gateway settings edit the first
      // (migrated) connection — reset that connection only.
      wsBridge.resetConnection(resolveDefaultConnectionId());

      const updated = getGowaConfig();
      res.json({
        code: 'SUCCESS',
        message: 'تم حفظ إعدادات خادم gowa',
        results: {
          gowa_url: updated.url,
          gowa_username: updated.username,
          has_password: Boolean(updated.password),
        },
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  }

  async function testGowaSettings(req: AuthedRequest, res: Response): Promise<void> {
    try {
      const body = parseSchema(testGowaSettingsSchema, req.body ?? {});
      const saved = getGowaConfig();
      const url = body.gowa_url && body.gowa_url.length > 0 ? body.gowa_url : saved.url;
      const canReuseCreds = canReuseSavedGowaCredentials(url, saved.url);
      const username =
        body.gowa_username !== undefined
          ? body.gowa_username
          : canReuseCreds
            ? saved.username
            : '';
      const password =
        typeof body.gowa_password === 'string' && body.gowa_password.length > 0
          ? body.gowa_password
          : canReuseCreds
            ? saved.password
            : '';

      const result = await probeGowa({url, username, password});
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
  }

  return {getGowaSettings, putGowaSettings, testGowaSettings};
}
