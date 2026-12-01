/**
 * Misc routes — thin wiring only (phase 5, task 5.3 / A2).
 *
 * Handler implementations live in `server/services/misc-statuses-handlers.ts`,
 * `server/services/misc-newsletters-handlers.ts` and
 * `server/services/misc-calls-handlers.ts`. This file only maps method +
 * path + guards to a handler. No behaviour change.
 */
import type {Router} from 'express';
import {
  createApiRouter,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {getMiscStatuses} from '../services/misc-statuses-handlers.ts';
import {
  downloadNewsletterMessage,
  followNewsletter,
  getNewsletterInfo,
  listNewsletterDirectory,
  listNewsletterLiveUpdates,
  listNewsletterMessageUpdates,
  listNewsletterMessages,
  listNewsletters,
  subscribeNewsletterLiveUpdates,
  unfollowNewsletter,
  unsubscribeNewsletterLiveUpdates,
} from '../services/misc-newsletters-handlers.ts';
import {getCallAutoReject, putCallAutoReject, rejectCall} from '../services/misc-calls-handlers.ts';
import {extractGowaArray as extractArrayResult} from '../../shared/gowa-payload.ts';

export {extractArrayResult};

export function registerMiscRoutes(): Router {
  const router = createApiRouter();

  router.get('/api/misc/statuses', requireAuth, requirePermission('misc', 'status.read'), getMiscStatuses);
  router.get('/api/devices/:deviceId/newsletters', requireAuth, requirePermission('misc', 'channels.manage'), listNewsletters);
  router.post('/api/devices/:deviceId/newsletters/follow', requireAuth, requirePermission('misc', 'channels.manage'), followNewsletter);
  router.post('/api/devices/:deviceId/newsletters/unfollow', requireAuth, requirePermission('misc', 'channels.manage'), unfollowNewsletter);
  router.get('/api/devices/:deviceId/newsletters/info', requireAuth, requirePermission('misc', 'channels.manage'), getNewsletterInfo);
  router.get('/api/devices/:deviceId/newsletters/directory', requireAuth, requirePermission('misc', 'channels.manage'), listNewsletterDirectory);
  router.get('/api/devices/:deviceId/newsletters/messages', requireAuth, requirePermission('misc', 'channels.manage'), listNewsletterMessages);
  router.get('/api/devices/:deviceId/newsletters/message-updates', requireAuth, requirePermission('misc', 'channels.manage'), listNewsletterMessageUpdates);
  router.get('/api/devices/:deviceId/newsletters/messages/:serverId/download', requireAuth, requirePermission('misc', 'channels.manage'), downloadNewsletterMessage);
  router.get('/api/devices/:deviceId/newsletters/live-updates', requireAuth, requirePermission('misc', 'channels.manage'), listNewsletterLiveUpdates);
  router.post('/api/devices/:deviceId/newsletters/live-updates', requireAuth, requirePermission('misc', 'channels.manage'), subscribeNewsletterLiveUpdates);
  router.delete('/api/devices/:deviceId/newsletters/live-updates', requireAuth, requirePermission('misc', 'channels.manage'), unsubscribeNewsletterLiveUpdates);
  router.get('/api/devices/:deviceId/call/auto-reject', requireAuth, requirePermission('misc', 'calls.reject'), getCallAutoReject);
  router.put('/api/devices/:deviceId/call/auto-reject', requireAuth, requirePermission('misc', 'calls.reject'), putCallAutoReject);
  router.post('/api/devices/:deviceId/call/reject', requireAuth, requirePermission('misc', 'calls.reject'), rejectCall);

  return router;
}
