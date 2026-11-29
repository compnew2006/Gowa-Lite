import type {Router} from 'express';
import {
  createCannedResponse,
  deleteCannedResponse,
  listCannedResponses,
  updateCannedResponse,
} from '../db.ts';
import {
  createApiRouter,
  handleRouteError,
  requireAuth,
  requirePermission,
} from '../middleware/auth.ts';
import type {AuthedRequest} from '../types.ts';
import {
  cannedResponseCreateSchema,
  cannedResponseUpdateSchema,
  parsePositiveIntId,
  parseSchema,
} from '../validation/schemas.ts';

/**
 * Track A2: global canned responses.
 *
 * GET is open to any logged-in user (agents need to read/use them);
 * POST/PUT/DELETE require settings:write, which only the admin role holds
 * (the manager role has settings:read only, agents have neither) — the
 * same permission check as the existing admin settings routes.
 */
export function registerCannedResponseRoutes(): Router {
  const router = createApiRouter();

  router.get('/api/canned-responses', requireAuth, (_req, res) => {
    res.json({code: 'SUCCESS', message: 'ok', results: listCannedResponses()});
  });

  router.post(
    '/api/canned-responses',
    requireAuth,
    requirePermission('settings', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const body = parseSchema(cannedResponseCreateSchema, req.body ?? {});
        const created = createCannedResponse({
          title: body.title,
          body: body.body,
          createdById: req.user!.id,
          createdByName: req.user!.display_name,
        });
        res.status(201).json({
          code: 'SUCCESS',
          message: 'تم إنشاء الرد الجاهز',
          results: created,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.put(
    '/api/canned-responses/:id',
    requireAuth,
    requirePermission('settings', 'write'),
    (req: AuthedRequest, res) => {
      try {
        const id = parsePositiveIntId(req.params.id, 'معرّف الرد الجاهز');
        const body = parseSchema(cannedResponseUpdateSchema, req.body ?? {});
        const updated = updateCannedResponse(id, {title: body.title, body: body.body});
        if (!updated) {
          res.status(404).json({code: 'NOT_FOUND', message: 'الرد الجاهز غير موجود'});
          return;
        }
        res.json({code: 'SUCCESS', message: 'تم تحديث الرد الجاهز', results: updated});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.delete(
    '/api/canned-responses/:id',
    requireAuth,
    requirePermission('settings', 'write'),
    (req, res) => {
      try {
        const id = parsePositiveIntId(req.params.id, 'معرّف الرد الجاهز');
        const deleted = deleteCannedResponse(id);
        if (!deleted) {
          res.status(404).json({code: 'NOT_FOUND', message: 'الرد الجاهز غير موجود'});
          return;
        }
        res.json({code: 'SUCCESS', message: 'تم حذف الرد الجاهز', results: {id}});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  return router;
}
