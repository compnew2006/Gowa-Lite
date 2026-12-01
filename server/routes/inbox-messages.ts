import express, {type Router} from 'express';
import multer, {type MulterError} from 'multer';
import {
  handleRouteError,
  readRequestConnectionId,
  requireAnyPermission,
  requireAuth,
  requireDeviceParamAccess,
  requirePermission,
} from '../middleware/auth.ts';
import {decodeRouteParam} from '../security.ts';
import {fetchChatMessages, requestChatHistory} from '../services/inbox-message-fetch.ts';
import {
  forwardMessage,
  normalizeIdempotencyKey,
  reactToMessage,
  revokeMessage,
  sendMediaMessage,
  sendTextMessage,
} from '../services/inbox-message-send.ts';
import {
  MAX_MEDIA_UPLOAD_BYTES,
  normalizeSearchQuery,
} from '../services/chat-sync.ts';
import {uploadConcurrencyGuard} from '../services/upload-concurrency.ts';
import type {AuthedRequest} from '../types.ts';
import {parseSchema, reactionBodySchema, sendTextMessageSchema} from '../validation/schemas.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

// Multipart upload for /send-media: the client sends the file as FormData
// (field name `file`) so large files are streamed by the browser instead of
// being copied into an in-memory ArrayBuffer first. Memory storage keeps the
// file in RAM exactly like the previous raw-body path; the 20 MB cap is
// enforced by multer before the handler runs.
const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: {fileSize: MAX_MEDIA_UPLOAD_BYTES},
});

function parseMediaUpload(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction,
): void {
  const contentType = req.headers['content-type'] || '';
  if (contentType.startsWith('multipart/form-data')) {
    mediaUpload.single('file')(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if ((err as MulterError).code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          code: 'PAYLOAD_TOO_LARGE',
          message: 'حجم الملف يتجاوز الحد الأقصى المسموح به (20 ميجابايت)',
        });
        return;
      }
      if (err instanceof Error && (err as MulterError).code) {
        res.status(400).json({code: 'VALIDATION_ERROR', message: err.message});
        return;
      }
      next(err);
    });
    return;
  }
  // Legacy raw octet-stream body (pre-multipart clients): same behaviour as
  // before — express.raw with the 20 MB limit, so an oversized body still
  // surfaces as 413 through the shared /api error handler.
  express.raw({type: 'application/octet-stream', limit: MAX_MEDIA_UPLOAD_BYTES})(req, res, next);
}

export function registerInboxMessageRoutes(router: Router, wsBridge: GowaWsBridge): void {
  router.get(
    '/api/unified/chats/:deviceId/:jid/messages',
    requireAuth,
    requireAnyPermission(['chats:read', 'groups:read']),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const rawSearch = typeof req.query.search === 'string' ? req.query.search : '';
      const search = normalizeSearchQuery(rawSearch);
      const mediaOnly = req.query.media_only === 'true';

      try {
        const results = await fetchChatMessages({
          user: req.user!,
          deviceId,
          chatJid,
          limit,
          offset,
          search,
          mediaOnly,
          wsBridge,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message: 'ok', results});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/history',
    requireAuth,
    requireAnyPermission(['chats:read', 'groups:read']),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      const body = req.body as {count?: unknown};
      const count = Math.min(Math.max(Number(body.count) || 50, 1), 200);
      try {
        const result = await requestChatHistory({
          user: req.user!,
          deviceId,
          chatJid,
          count,
          connectionId: readRequestConnectionId(req),
          wsBridge,
        });
        res.json({code: 'SUCCESS', message: 'تم طلب الرسائل الأقدم من الهاتف', results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/send',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const parsed = parseSchema(sendTextMessageSchema, req.body ?? {});
        const sent = await sendTextMessage({
          user: req.user!,
          deviceId,
          chatJid,
          message: parsed.message,
          replyMessageId: parsed.reply_message_id || undefined,
          wsBridge,
          connectionId: readRequestConnectionId(req),
          // Task 0.4 (R1): the client UUID for this send press (zod
          // strips unknown keys, so it is read from the raw body).
          idempotencyKey: normalizeIdempotencyKey((req.body as Record<string, unknown> | undefined)?.idempotency_key),
        });
        // Task 0.4 (R1): an 'unknown' replay is NOT a success — the
        // send timed out and may or may not have gone out. The client
        // must verify in the chat instead of resending blindly.
        if (sent.status === 'unknown') {
          res.json({
            code: 'SEND_STATUS_UNKNOWN',
            message: 'انتهت مهلة الإرسال ولم يتأكد وصول الرسالة — تحقق من المحادثة قبل إعادة الإرسال',
            results: sent,
          });
          return;
        }
        res.json({
          code: 'SUCCESS',
          message: 'تم إرسال الرسالة',
          results: sent,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/send-media',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    // Task 4.11 (R14): acquire an upload slot BEFORE multer parses
    // the body — acquiring after parsing would bound nothing, the
    // 20 MB would already be in RAM.
    uploadConcurrencyGuard,
    parseMediaUpload,
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      const uploaded = req.file;
      // Multipart path: req.file; legacy raw path: express.raw left a Buffer
      // in req.body. Either way fileBuffer is the uploaded bytes.
      const fileBuffer = uploaded?.buffer ?? (Buffer.isBuffer(req.body) ? req.body : null);
      const textField = (name: string): string => {
        if (Buffer.isBuffer(req.body)) return '';
        const value = (req.body as Record<string, unknown> | undefined)?.[name];
        return typeof value === 'string' ? value : '';
      };
      // Filename / MIME come from the uploaded file itself; the query params
      // are kept as a fallback for older clients.
      const rawFilename =
        uploaded?.originalname ||
        textField('filename') ||
        (typeof req.query.filename === 'string' ? req.query.filename : '');
      const rawMimeType =
        uploaded?.mimetype ||
        textField('mimeType') ||
        (typeof req.query.mimeType === 'string' ? req.query.mimeType : '');
      const caption = (
        textField('caption') ||
        (typeof req.query.caption === 'string' ? req.query.caption : '')
      ).trim();

      try {
        const sent = await sendMediaMessage({
          user: req.user!,
          deviceId,
          chatJid,
          fileBuffer,
          rawFilename,
          rawMimeType,
          caption,
          wsBridge,
          // Multipart bodies have no JSON connection_id field; the query
          // string carries it (readRequestConnectionId checks both).
          connectionId: readRequestConnectionId(req),
          // Review fix 3 — the client UUID for this media press
          // (FormData field `idempotency_key`, parsed by multer into
          // the text fields); generated server-side when absent.
          idempotencyKey: normalizeIdempotencyKey(textField('idempotency_key')),
        });
        // Review fix 3 — same 'unknown' rule as the text send: a timed-out
        // media send may or may not have gone out; never a false success.
        // The envelope stays {message_id, status} (P4 pins it) — the
        // idempotency key is the caller's, it is not echoed back.
        if (sent.status === 'unknown') {
          res.json({
            code: 'SEND_STATUS_UNKNOWN',
            message: 'انتهت مهلة إرسال المرفق ولم يتأكد وصوله — تحقق من المحادثة قبل إعادة الإرسال',
            results: {message_id: sent.message_id, status: sent.status},
          });
          return;
        }
        res.json({
          code: 'SUCCESS',
          message: 'تم إرسال المرفق',
          results: {message_id: sent.message_id, status: sent.status},
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/messages/:messageId/reaction',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      try {
        const deviceId = decodeRouteParam(req.params.deviceId);
        const chatJid = decodeRouteParam(req.params.jid);
        const messageId = decodeRouteParam(req.params.messageId);
        const {emoji} = parseSchema(reactionBodySchema, req.body ?? {});

        const {result, message} = await reactToMessage({
          user: req.user!,
          deviceId,
          chatJid,
          messageId,
          emoji,
          wsBridge,
          connectionId: readRequestConnectionId(req),
        });
        res.json({code: 'SUCCESS', message, results: result});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/messages/:messageId/revoke',
    requireAuth,
    requireAnyPermission(['chats:revoke', 'chats:revoke_own']),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      const deviceId = decodeRouteParam(req.params.deviceId);
      const chatJid = decodeRouteParam(req.params.jid);
      const messageId = decodeRouteParam(req.params.messageId);

      try {
        const result = await revokeMessage({
          user: req.user!,
          deviceId,
          chatJid,
          messageId,
          wsBridge,
          connectionId: readRequestConnectionId(req),
        });
        res.json({
          code: 'SUCCESS',
          message: 'تم حذف الرسالة لدى الجميع',
          results: result,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/api/unified/chats/:deviceId/:jid/messages/:messageId/forward',
    requireAuth,
    requirePermission('chats', 'write'),
    requireDeviceParamAccess,
    async (req: AuthedRequest, res) => {
      const sourceDeviceId = decodeRouteParam(req.params.deviceId);
      const sourceChatJid = decodeRouteParam(req.params.jid);
      const messageId = decodeRouteParam(req.params.messageId);

      try {
        const forwardBody = req.body as {
          target_device_id?: unknown;
          target_jid?: unknown;
          target_connection_id?: unknown;
          content?: unknown;
          media_type?: unknown;
          filename?: unknown;
          idempotency_key?: unknown;
        };
        const results = await forwardMessage({
          user: req.user!,
          sourceDeviceId,
          sourceChatJid,
          messageId,
          body: forwardBody,
          wsBridge,
          sourceConnectionId: readRequestConnectionId(req),
          targetConnectionId:
            typeof forwardBody.target_connection_id === 'string'
              ? forwardBody.target_connection_id.trim()
              : undefined,
          // Task 0.4 (R1): the client UUID for this forward press.
          idempotencyKey: normalizeIdempotencyKey(forwardBody.idempotency_key),
        });
        // Task 0.4 (R1): same 'unknown' rule as the text send.
        if (results.status === 'unknown') {
          res.json({
            code: 'SEND_STATUS_UNKNOWN',
            message: 'انتهت مهلة إعادة التوجيه ولم يتأكد وصول الرسالة — تحقق من المحادثة قبل إعادة الإرسال',
            results,
          });
          return;
        }
        res.json({
          code: 'SUCCESS',
          message: 'تمت إعادة توجيه الرسالة',
          results,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );
}
