import {createHmac, timingSafeEqual} from 'node:crypto';
import express, {type Request, type Response, type Router} from 'express';
import {createApiRouter, handleRouteError} from '../middleware/auth.ts';
import {
  getFirstEnabledConnectionId,
  getGowaConnectionWithCredentials,
} from '../db/gateway-registry-repo.ts';
import {resolveDefaultConnectionId} from '../services/gateway-binding.ts';
import {
  handleIncomingCallOffer,
  isCallOfferEventCode,
} from '../services/call-auto-reject.ts';
import {
  asReactionRecord,
  isGowaReactionEvent,
  readGowaReaction,
  recordMessageReaction,
} from '../services/message-reactions.ts';
import type {GowaWsBridge} from '../ws-bridge.ts';

const MESSAGE_CODES = new Map([
  ['message', 'MESSAGE_RECEIVED'],
  ['message.edited', 'MESSAGE_EDITED'],
  ['message.deleted', 'MESSAGE_REVOKED'],
  ['message.revoked', 'MESSAGE_REVOKED'],
]);

/** HMAC-SHA256 check against the raw request body — before any parsing. */
function verifyWebhookSignature(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  const match = /^sha256=([\da-f]{64})$/i.exec(header ?? '');
  if (!match) return false;
  const provided = Buffer.from(match[1], 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Phase 4 (multi-gateway) — one webhook per connection.
 *
 * - `POST /api/webhooks/gowa/:connectionId` verifies `X-Hub-Signature-256`
 *   against THAT connection's stored secret (`webhook_secret_enc`,
 *   decrypted server-side) and scopes the device lookup to that
 *   connection only. A connection with no stored secret rejects with
 *   401 WEBHOOK_DISABLED (never a misleading 404); an unknown id
 *   rejects with 404 CONNECTION_NOT_FOUND.
 * - `POST /api/webhooks/gowa` is the deprecated legacy route: it
 *   resolves to the first enabled connection and verifies against that
 *   connection's STORED secret only. The `GOWA_WEBHOOK_SECRET`
 *   environment value is NEVER a fallback (Task 1.2, S5): clearing the
 *   stored secret disables this route (401 WEBHOOK_DISABLED) even while
 *   the env var stays set. A startup warning is logged when the legacy
 *   route has no stored secret at all.
 *
 * Secrets never leave the server and are never logged; only the event
 * code and which ids were present for matching are logged on a miss.
 */
export function registerGowaWebhookRoutes(wsBridge: GowaWsBridge): Router {
  const router = createApiRouter();
  const envSecret = process.env.GOWA_WEBHOOK_SECRET?.trim() ?? '';
  // NOTE: envSecret is used ONLY for the startup warning below (Task 1.2,
  // S5: it never reaches the legacy route — the stored secret is the
  // only key that verifies a delivery there).

  // Startup warning (specs/ws.md): the legacy route without any secret
  // can never verify a signature — say so once, loudly, instead of
  // silently 401ing every delivery.
  const firstId = getFirstEnabledConnectionId();
  const firstStoredSecret =
    firstId ? (getGowaConnectionWithCredentials(firstId)?.webhook_secret ?? '') : '';
  if (!firstStoredSecret && !envSecret) {
    console.warn(
      '[gowa-webhook] legacy route /api/webhooks/gowa has no secret: ' +
        'set a webhook secret on the first connection or GOWA_WEBHOOK_SECRET',
    );
  } else if (!firstStoredSecret && envSecret) {
    // Task 1.2 (S5): the env secret is NOT a fallback — say so loudly,
    // or the owner will believe the legacy route is live when it 401s.
    console.warn(
      '[gowa-webhook] legacy route /api/webhooks/gowa has no STORED secret: ' +
        'GOWA_WEBHOOK_SECRET does not enable it — set a webhook secret on the first connection',
    );
  }

  async function handleWebhook(
    req: Request,
    res: Response,
    connectionId: string,
    secret: string,
  ): Promise<void> {
    if (!secret) {
      console.warn(`[gowa-webhook] webhook disabled for connection ${connectionId}: no secret stored`);
      res.status(401).json({
        code: 'WEBHOOK_DISABLED',
        message: 'الويب هوك معطّل لهذا الاتصال — لم يُحفظ له سر بعد',
      });
      return;
    }
    if (
      !Buffer.isBuffer(req.body) ||
      !verifyWebhookSignature(secret, req.body, req.get('X-Hub-Signature-256'))
    ) {
      res.status(401).json({code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature'});
      return;
    }

    try {
      const envelope = asReactionRecord(JSON.parse(req.body.toString('utf8')));
      const code = typeof envelope?.event === 'string' ? envelope.event : '';
      const isReaction = isGowaReactionEvent(code);
      const messageCode = MESSAGE_CODES.get(code);
      const isCallOffer = isCallOfferEventCode(code);
      if (!isReaction && !messageCode && !isCallOffer) {
        res.sendStatus(204);
        return;
      }
      const change = isReaction ? readGowaReaction(envelope) : undefined;
      const payload = asReactionRecord(envelope?.payload);
      const callPayload = isCallOffer ? payload ?? envelope : undefined;
      const upstreamId = typeof envelope?.device_id === 'string' ? envelope.device_id.trim() : '';
      const sessionId = typeof envelope?.session_id === 'string' ? envelope.session_id.trim() : '';
      if ((!upstreamId && !sessionId) || (isReaction && !change) || (messageCode && !payload) || (isCallOffer && !callPayload)) {
        res.status(400).json({
          code: isReaction ? 'INVALID_REACTION' : 'INVALID_WEBHOOK_PAYLOAD',
          message: 'Invalid GOWA webhook payload',
        });
        return;
      }

      const deviceId = await wsBridge.resolveWebhookDevice(upstreamId, sessionId, connectionId);
      if (!deviceId) {
        // Diagnostic only: live-event delivery is out of scope, but a silent
        // miss here hides dropped events (unread badges, reopen). Never log
        // the payload or the secret — only the event code and which ids were
        // present for matching.
        console.warn('[gowa-webhook] no device matched event', code, {
          connectionId,
          hasUpstreamId: Boolean(upstreamId),
          hasSessionId: Boolean(sessionId),
        });
      }
      if (deviceId) {
        // Every broadcast out of this route carries the connection that
        // verified the signature — browsers patch that connection's cache.
        const stamp = (event: unknown): unknown =>
          connectionId && typeof event === 'object' && event !== null
            ? {...(event as Record<string, unknown>), connection_id: connectionId}
            : event;
        if (change) {
          const event = recordMessageReaction(deviceId, change.chatJid, change.messageId, change.reaction, connectionId);
          if (event) wsBridge.broadcast(stamp(event));
        } else if (messageCode) {
          wsBridge.relayScopedEvent(deviceId, {code: messageCode, message: '', result: payload}, connectionId);
        } else if (isCallOffer && callPayload) {
          await handleIncomingCallOffer(deviceId, callPayload, (event) => wsBridge.broadcast(stamp(event)), connectionId);
        }
      }
      res.sendStatus(204);
    } catch (error) {
      if (error instanceof SyntaxError) {
        res.status(400).json({code: 'INVALID_JSON', message: 'Invalid webhook JSON'});
        return;
      }
      handleRouteError(res, error);
    }
  }

  const rawJson = express.raw({type: 'application/json', limit: '64kb'});

  router.post('/api/webhooks/gowa/:connectionId', rawJson, async (req, res) => {
    const connectionId = (req.params.connectionId ?? '').trim();
    const conn = getGowaConnectionWithCredentials(connectionId);
    if (!conn) {
      res.status(404).json({code: 'CONNECTION_NOT_FOUND', message: 'الاتصال غير موجود'});
      return;
    }
    await handleWebhook(req, res, connectionId, conn.webhook_secret);
  });

  // @deprecated Single-gateway route — use POST /api/webhooks/gowa/:connectionId.
  // Resolves to the first enabled connection and verifies against its
  // STORED secret only. The GOWA_WEBHOOK_SECRET environment value is
  // NEVER a fallback (Task 1.2, S5): clearing the stored secret disables
  // this route even while the env var stays set. Kept for compatibility;
  // removed in a later cleanup once no caller remains.
  router.post('/api/webhooks/gowa', rawJson, async (req, res) => {
    const connectionId = resolveDefaultConnectionId();
    const stored =
      connectionId
        ? (getGowaConnectionWithCredentials(connectionId)?.webhook_secret ?? '')
        : '';
    await handleWebhook(req, res, connectionId, stored);
  });

  return router;
}
