/**
 * Newsletter (channels) route handlers (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/misc.ts` — the register function
 * there only wires these handlers now. No behaviour change.
 */
import type {Response} from 'express';
import {gowaFetch, type GowaDownloadedMedia} from '../gowa-client.ts';
import {buildGowaAssetUrl, GOWA_MEDIA_ROUTE} from '../media-access.ts';
import {assertDeviceAccess, handleRouteError, readRequestConnectionId} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {resolveOwnedDeviceConnection} from './gateway-binding.ts';
import {extractGowaArray as extractArrayResult} from '../../shared/gowa-payload.ts';
import type {AuthedRequest} from '../types.ts';

export async function listNewsletters(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  try {
    assertDeviceAccess(req.user, deviceId);
    const data = await gowaFetch<{data?: unknown[]} | null>('/user/my/newsletters', {
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
    });
    res.json({code: 'SUCCESS', message: 'ok', results: data?.data ?? []});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function followNewsletter(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {newsletter_id?: unknown};
  const newsletterId = typeof body.newsletter_id === 'string' ? body.newsletter_id.trim() : '';
  if (!newsletterId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف القناة مطلوب'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    await gowaFetch('/newsletter/follow', {
      method: 'POST',
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      body: {newsletter_id: newsletterId},
    });
    res.json({code: 'SUCCESS', message: 'تمت متابعة القناة'});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function unfollowNewsletter(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {newsletter_id?: unknown};
  const newsletterId = typeof body.newsletter_id === 'string' ? body.newsletter_id.trim() : '';
  if (!newsletterId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف القناة مطلوب'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    await gowaFetch('/newsletter/unfollow', {
      method: 'POST',
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      body: {newsletter_id: newsletterId},
    });
    res.json({code: 'SUCCESS', message: 'تم إلغاء متابعة القناة'});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function getNewsletterInfo(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const newsletterId =
    typeof req.query.newsletter_id === 'string' ? req.query.newsletter_id.trim() : undefined;
  const invite = typeof req.query.invite === 'string' ? req.query.invite.trim() : undefined;
  if (!newsletterId && !invite) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'أدخل معرّف القناة أو رابط الدعوة'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    const result = await gowaFetch('/newsletter/info', {
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      query: {newsletter_id: newsletterId, invite},
    });
    res.json({code: 'SUCCESS', message: 'ok', results: result});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function listNewsletterDirectory(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const view = typeof req.query.view === 'string' ? req.query.view.trim() : undefined;
  const searchText =
    typeof req.query.search_text === 'string' ? req.query.search_text.trim() : undefined;
  const countryCodes =
    typeof req.query.country_codes === 'string' ? req.query.country_codes.trim() : undefined;
  const categories =
    typeof req.query.categories === 'string' ? req.query.categories.trim() : undefined;
  const cursor = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 20;

  try {
    assertDeviceAccess(req.user, deviceId);
    const result = await gowaFetch('/newsletter/directory', {
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      query: {
        view,
        search_text: searchText,
        country_codes: countryCodes,
        categories,
        cursor,
        limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 50) : 20,
      },
    });
    res.json({code: 'SUCCESS', message: 'ok', results: result});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function listNewsletterMessages(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const newsletterId =
    typeof req.query.newsletter_id === 'string' ? req.query.newsletter_id.trim() : '';
  const count = req.query.count ? Number(req.query.count) : 20;
  const before = req.query.before ? Number(req.query.before) : undefined;
  if (!newsletterId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف القناة مطلوب'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    const result = await gowaFetch('/newsletter/messages', {
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      query: {
        newsletter_id: newsletterId,
        count: Number.isFinite(count) ? Math.min(Math.max(count, 1), 100) : 20,
        before: Number.isFinite(before) ? before : undefined,
      },
    });
    res.json({code: 'SUCCESS', message: 'ok', results: extractArrayResult(result)});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function listNewsletterMessageUpdates(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const newsletterId =
    typeof req.query.newsletter_id === 'string' ? req.query.newsletter_id.trim() : '';
  const after = req.query.after ? Number(req.query.after) : 1;
  const count = req.query.count ? Number(req.query.count) : 100;
  if (!newsletterId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف القناة مطلوب'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    const result = await gowaFetch('/newsletter/message-updates', {
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      query: {
        newsletter_id: newsletterId,
        after: Number.isFinite(after) ? after : 1,
        count: Number.isFinite(count) ? count : 100,
      },
    });
    res.json({code: 'SUCCESS', message: 'ok', results: extractArrayResult(result)});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function downloadNewsletterMessage(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const serverId = Number(req.params.serverId);
  const newsletterId =
    typeof req.query.newsletter_id === 'string' ? req.query.newsletter_id.trim() : '';
  if (!newsletterId || !Number.isInteger(serverId) || serverId <= 0) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معلمات الوسائط غير صالحة'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    // Task 1.5 (S2): the download and the proxy URL it issues are
    // both bound to the caller's own connection — the signed URL
    // carries it, so /api/unified/media/file serves the asset from
    // that gateway only (see media-access.ts).
    const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
    const result = await gowaFetch<GowaDownloadedMedia>(`/newsletter/messages/${serverId}/download`, {
      deviceId,
      connectionId,
      query: {newsletter_id: newsletterId},
    });
    const channelJid = newsletterId.endsWith('@newsletter') ? newsletterId : `${newsletterId}@newsletter`;
    res.json({code: 'SUCCESS', message: 'ok', results: {
      ...result,
      proxy_url: buildGowaAssetUrl(GOWA_MEDIA_ROUTE, deviceId, channelJid, result?.file_path || result?.file_url || '', undefined, connectionId),
    }});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function listNewsletterLiveUpdates(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  try {
    assertDeviceAccess(req.user, deviceId);
    const data = await gowaFetch<{data?: unknown[]} | null>('/newsletter/live-updates', {
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
    });
    res.json({code: 'SUCCESS', message: 'ok', results: data?.data ?? []});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function subscribeNewsletterLiveUpdates(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const body = req.body as {newsletter_id?: unknown};
  const newsletterId = typeof body.newsletter_id === 'string' ? body.newsletter_id.trim() : '';
  if (!newsletterId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف القناة مطلوب'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    const result = await gowaFetch('/newsletter/live-updates', {
      method: 'POST',
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      body: {newsletter_id: newsletterId},
    });
    res.json({code: 'SUCCESS', message: 'تم تفعيل التحديث المباشر', results: result});
  } catch (err) {
    handleRouteError(res, err);
  }
}

export async function unsubscribeNewsletterLiveUpdates(req: AuthedRequest, res: Response): Promise<void> {
  const deviceId = decodeRouteParam(req.params.deviceId);
  const newsletterId =
    typeof req.query.newsletter_id === 'string' ? req.query.newsletter_id.trim() : '';
  if (!newsletterId) {
    res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف القناة مطلوب'});
    return;
  }
  try {
    assertDeviceAccess(req.user, deviceId);
    await gowaFetch('/newsletter/live-updates', {
      method: 'DELETE',
      deviceId,
      connectionId: resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req)),
      query: {newsletter_id: newsletterId},
    });
    res.json({code: 'SUCCESS', message: 'تم إيقاف التحديث المباشر'});
  } catch (err) {
    handleRouteError(res, err);
  }
}
