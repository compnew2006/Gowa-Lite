import type {Router} from 'express';
import {getDeletedChat, recordChatActionEvent} from '../db.ts';
import {GowaError, gowaFetch} from '../gowa-client.ts';

import {
  assertDeviceAccess,
  createApiRouter,
  handleRouteError,
  readRequestConnectionId,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {normalizePhoneQueryForGowa} from '../services/chat-sync.ts';
import {resolveOwnedDeviceConnection} from '../services/gateway-binding.ts';
import {
  createScheduleViaGowa,
  executeScheduleAction,
  reschedulePageSchedule,
  validateAndBuildSchedulePayload,
  type ScheduleInputBody,
} from '../services/schedule-service.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';
import {
  annotateScheduleListResults,
  canManageSchedule,
  deleteScheduleOwnership,
  getScheduleChatJid,
  recordCreatedScheduleOwnership,
} from '../services/schedule-ownership.ts';
import {normalizeWhatsAppJid} from '../../shared/whatsapp-identity.ts';
import {assertCanStartChatIfNew} from '../middleware/inbox-guard.ts';
import type {AuthedRequest} from '../types.ts';

export function registerScheduleRoutes(wsBridge: GowaWsBridge): Router {
  const router = createApiRouter();

  router.get(
    '/api/devices/:deviceId/schedules',
    requireAuth,
    requirePermission('schedules', 'read'),
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
      const rawSearch = typeof req.query.search === 'string' ? req.query.search : '';
      const search = normalizePhoneQueryForGowa(rawSearch) || undefined;
      const messageType =
        typeof req.query.message_type === 'string' ? req.query.message_type.trim() : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 25;
      const offset = req.query.offset ? Number(req.query.offset) : 0;

      try {
        assertDeviceAccess(req.user, deviceId);
        // Task 0.3 (X1): the list is fetched from this connection, so
        // can_manage is annotated under the same one.
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        const data = await gowaFetch('/send/schedules', {
          deviceId,
          connectionId,
          query: {
            status: status && status !== 'all' ? status : undefined,
            search: search || undefined,
            message_type: messageType && messageType !== 'all' ? messageType : undefined,
            limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 25,
            offset: Number.isFinite(offset) ? Math.max(offset, 0) : 0,
          },
        });
        res.json({
          code: 'SUCCESS',
          message: 'ok',
          results: annotateScheduleListResults(req.user!, deviceId, data, connectionId),
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/schedules',
    requireAuth,
    requirePermission('schedules', 'write'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        // Review fix 2: resolve the OWNED connection FIRST, before any
        // gateway call — creating on a routing-guessed gateway and
        // stamping ownership afterwards leaves a live orphan schedule
        // on a gateway the caller does not hold when the stamp 404s.
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        const payload = validateAndBuildSchedulePayload(req.body as ScheduleInputBody, {
          requirePhone: true,
        });
        // Re-review round 3, fix 3: creating a schedule for a deleted
        // chat 404s before any gateway call (no orphan schedule) and
        // before the ownership stamp and the schedule_created event.
        // The chat here comes from the recipient phone (no chat in
        // this URL); an unknown recipient has no tombstone to check.
        const payloadChatJid = normalizeWhatsAppJid(String(payload.phone || ''));
        if (payloadChatJid && getDeletedChat(connectionId, deviceId, payloadChatJid)) {
          res.status(404).json({code: 'CHAT_DELETED', message: 'المحادثة محذوفة'});
          return;
        }
        // Same chats:create gate as the chat-drawer schedule route:
        // scheduling the first-ever message to a number starts a chat.
        if (payloadChatJid) {
          assertCanStartChatIfNew(req.user!, deviceId, payloadChatJid, connectionId);
        }
        const result = await createScheduleViaGowa(deviceId, payload, undefined, undefined, connectionId);
        await recordCreatedScheduleOwnership(
          deviceId,
          {
            phone: String(payload.phone || ''),
            message: String(payload.message || ''),
            scheduled_at: String(payload.scheduled_at || ''),
          },
          result,
          req.user!,
          connectionId,
        );
        // P2-11: same system line as a chat-drawer creation; the chat is
        // derived from the recipient phone (no chat in this URL).
        recordChatActionEvent({
          deviceId,
          chatJid: normalizeWhatsAppJid(String(payload.phone || '')),
          connectionId,
          eventType: 'schedule_created',
          actorUserId: req.user!.id,
          actorName: req.user!.display_name,
        });
        res.status(201).json({code: 'SUCCESS', message: 'تمت جدولة الرسالة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  // P2-9: edit a schedule from the Scheduled page (time, and text for text
  // schedules). Same reschedule service as the chat drawer (PATCH-first,
  // recreate-then-cancel fallback); the page URL carries no chat, so the
  // service resolves it from the ownership row / gateway record. Gated by
  // schedules:manage + the P0-2 ownership rule: an agent edits only their
  // own schedules (supervisors/admins manage all).
  router.patch(
    '/api/devices/:deviceId/schedules/:id',
    requireAuth,
    requirePermission('schedules', 'manage'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        const scheduleId = decodeRouteParam(req.params.id);
        // Review fix 4: the manage check resolves the owned connection
        // once; the reschedule runs on that same connection, never on
        // a routing guess a stale ownership row points at.
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        if (!canManageSchedule(req.user!, deviceId, scheduleId, connectionId)) {
          throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية إدارة هذه الجدولة');
        }
        const body = req.body as {scheduled_at?: unknown; message?: unknown};
        const result = await reschedulePageSchedule(deviceId, scheduleId, body, wsBridge, connectionId);
        res.json({code: 'SUCCESS', message: 'تم تحديث الجدولة', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/devices/:deviceId/schedules/:id/:action',
    requireAuth,
    requirePermission('schedules', 'manage'),
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        assertDeviceAccess(req.user, deviceId);
        const scheduleId = decodeRouteParam(req.params.id);
        // Review fix 4: the manage check resolves the owned connection
        // once; the action runs on that same connection.
        const connectionId = resolveOwnedDeviceConnection(req.user!, deviceId, readRequestConnectionId(req));
        // Re-review round 3, fix 3: a schedule action on a deleted chat
        // 404s before the gateway call and before the lifecycle event
        // (and before the ownership delete on cancel). The chat comes
        // from the ownership record (no chat in this URL); a schedule
        // with no known chat has no tombstone to check. The lookup is
        // done once here and reused for the event below.
        const actionChatJid = getScheduleChatJid(deviceId, scheduleId, connectionId);
        if (actionChatJid && getDeletedChat(connectionId, deviceId, actionChatJid)) {
          res.status(404).json({code: 'CHAT_DELETED', message: 'المحادثة محذوفة'});
          return;
        }
        if (!canManageSchedule(req.user!, deviceId, scheduleId, connectionId)) {
          throw new GowaError(403, 'FORBIDDEN', 'ليس لديك صلاحية إدارة هذه الجدولة');
        }
        await executeScheduleAction(deviceId, scheduleId, req.params.action, undefined, undefined, connectionId);
        // P2-11: the chat comes from the ownership record (no chat in this
        // URL). Schedules created before the chat_jid column existed have
        // no known chat and record nothing.
        const scheduleActionEvent = {
          pause: 'schedule_paused',
          resume: 'schedule_resumed',
          cancel: 'schedule_cancelled',
        } as const;
        const actionEventType =
          scheduleActionEvent[req.params.action as keyof typeof scheduleActionEvent];
        if (actionEventType && actionChatJid) {
          recordChatActionEvent({
            deviceId,
            chatJid: actionChatJid,
            connectionId,
            eventType: actionEventType,
            actorUserId: req.user!.id,
            actorName: req.user!.display_name,
          });
        }
        if (req.params.action === 'cancel') {
          deleteScheduleOwnership(scheduleId, connectionId);
        }
        res.json({code: 'SUCCESS', message: 'تم تحديث الجدولة'});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
