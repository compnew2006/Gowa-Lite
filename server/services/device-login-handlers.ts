/**
 * Device login / logout / reconnect / status / QR route handlers
 * (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/devices.ts` — the register function
 * there only wires these handlers now. No behaviour change.
 */
import type {Response} from 'express';
import {
  gowaFetch,
  type GowaDeviceStatus,
  type GowaLoginQr,
  type GowaPairCode,
} from '../gowa-client.ts';
import {buildGowaAssetUrl, sendGowaAsset} from '../media-access.ts';
import {assertDeviceAccess, handleRouteError, readRequestConnectionId} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {resolveRoutingConnectionId} from './gateway-binding.ts';
import type {AuthedRequest} from '../types.ts';

export async function getDeviceLogin(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function postDeviceLoginCode(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function postDeviceLogout(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function postDeviceReconnect(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function getDeviceStatus(req: AuthedRequest, res: Response): Promise<void> {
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
}

export async function getDeviceQrImage(req: AuthedRequest, res: Response): Promise<void> {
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
}
