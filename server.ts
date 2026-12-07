import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import compression from 'compression';
import dotenv from 'dotenv';
import express, {type NextFunction, type Request, type Response} from 'express';
import {isPrivateAssetPath} from './shared/static-assets.ts';
import {assertPasscodeBootstrapSafe, assertSettingsSecretConfigured} from './server/boot-guards.ts';
import {
  bootstrapSchema,
  cleanupExpiredRecords,
  closeDatabaseSafely,
  dbPath,
  deleteExpiredIdempotencyKeys,
  verifyDatabaseIntegrity,
} from './server/db.ts';
import {runScheduledBackup} from './scripts/backup-db.ts';
import {handleRouteError} from './server/middleware/auth.ts';
import {apiRateLimit} from './server/middleware/rate-limit.ts';
import {registerAccountRoutes} from './server/routes/account.ts';
import {registerAnalyticsRoutes} from './server/routes/analytics.ts';
import {registerAuthRoutes} from './server/routes/auth.ts';
import {registerBusinessHoursRoutes} from './server/routes/business-hours.ts';
import {registerCannedResponseRoutes} from './server/routes/canned-responses.ts';
import {registerChatLifecycleRoutes} from './server/routes/chat-lifecycle.ts';
import {registerDeviceRoutes} from './server/routes/devices.ts';
import {registerGatewayConnectionRoutes} from './server/routes/gateway-connections.ts';
import {registerGowaWebhookRoutes} from './server/routes/gowa-webhook.ts';
import {registerHealthRoutes} from './server/routes/health.ts';
import {registerGroupRoutes} from './server/routes/groups.ts';
import {registerMiscRoutes} from './server/routes/misc.ts';
import {registerRoleRoutes} from './server/routes/roles.ts';
import {registerScheduleRoutes} from './server/routes/schedules.ts';
import {registerUnifiedInboxRoutes} from './server/routes/unified-inbox.ts';
// `migrate-multi-gateway.ts` stays a direct import on purpose: the db
// facade (task 5.1) does not re-export it — it imports `../gowa-client.ts`,
// which imports the facade, so re-exporting it would create a value
// import cycle. See `server/db.ts`.
import {backfillLegacyConnectionIds, hasSingleGatewayState, migrateSingleGatewayToFirstConnection} from './server/db/migrate-multi-gateway.ts';
import {applyConnectionForeignKeys} from './server/db.ts';
import {resumeQueuedChatCloseRatings, migrateLegacyCloseRatingSettings} from './server/services/chat-close-rating.ts';
import {purgeExpiredGroupMeta} from './server/services/group-directory.ts';
import {purgeExpiredGatewayEvents} from './server/db.ts';
import {migrateLegacyCallAutoRejectSettings} from './server/services/call-auto-reject.ts';
import {startDailyChatResetProcessor} from './server/services/chat-daily-reset.ts';
import {startMediaDedupProcessor} from './server/services/media-dedup.ts';
import {startBusinessHoursProcessor} from './server/services/business-hours-service.ts';
import {parseTrustProxySetting} from './server/security.ts';
import {handleUpstreamGowaEvent} from './server/services/chat-sync.ts';
import {GowaWsBridge} from './server/ws-bridge.ts';

dotenv.config({quiet: true});

const DB_MAINTENANCE_INTERVAL_MS = 1000 * 60 * 60 * 6; // every 6 hours

/**
 * Task 0.5 (D1, decision ك) — database maintenance, run at startup and
 * every 6 hours: expire old records (sessions, avatars, idempotency
 * keys) and take a periodic backup (VACUUM INTO + integrity_check,
 * 'periodic' label, 7-day retention; pre-migration backups keep 30
 * days). A failed backup is an ALERT in the log — loud, never silent —
 * but it must not stop the server: the next run retries.
 */
function runDatabaseMaintenance(): void {
  try {
    cleanupExpiredRecords();
    deleteExpiredIdempotencyKeys();
    // Task 4.8 (R10): periodic purge of expired group-meta entries —
    // the 6 h maintenance tick is the durable timer (no new interval).
    purgeExpiredGroupMeta();
    // Task 4.12 (D14): purge gateway-event fingerprints older than
    // the 24h retention (a row may live up to 24h + this 6h cadence).
    purgeExpiredGatewayEvents();
  } catch (err) {
    console.error('[db maintenance] periodic cleanup failed', err);
  }
  try {
    const {result, pruned} = runScheduledBackup(dbPath, path.join(path.dirname(dbPath), 'backups'));
    console.log(
      `[db maintenance] scheduled backup ok: ${result.backupPath} (${result.sha256.slice(0, 12)}…, ${Object.keys(result.rowCounts).length} tables) — pruned ${pruned.deleted.length} old backup(s)`,
    );
  } catch (err) {
    console.error(
      '[db maintenance] ALERT: scheduled backup FAILED — no new backup was written, the previous backup is still the latest; investigate before the next run',
      err,
    );
  }
}

async function startServer(): Promise<void> {
  // Task 0.5 (D1): integrity_check BEFORE any migration or write — a
  // corrupt database must fail startup loudly instead of being
  // migrated (and worsened) or backed up as if it were healthy.
  try {
    verifyDatabaseIntegrity();
  } catch (err) {
    console.error('[db] integrity_check FAILED — server will not start on a corrupt database', err);
    throw err;
  }
  // Task 3.4 (D9): the schema bootstrap is explicit now — it used to
  // run at import time. It runs here, inside one transaction, AFTER the
  // integrity check and BEFORE any migration. A failed bootstrap is a
  // formatted boot error and blocks startup (unlike the backfill and
  // FK migration below, which tolerate legacy state).
  try {
    bootstrapSchema();
    console.log('[bootstrap] schema bootstrap complete');
  } catch (err) {
    console.error('[bootstrap] schema bootstrap FAILED — server will not start', err);
    throw err;
  }
  // Task 1.4 (S7, decision و): refuse (production) or warn (development)
  // when ADMIN_PASSCODE stays set with an active admin. It reads the
  // users table (countActiveAdmins), so it must run AFTER the bootstrap
  // above — but still before any migration: a refusal here means no
  // migration write has happened yet (the bootstrap itself is
  // idempotent schema creation, not a migration).
  assertPasscodeBootstrapSafe();
  // Task 1.6 (S10, decision د): the settings secret must come from the
  // environment in production — the <db>.key file key is development
  // only. Same position: after the bootstrap, before any migration.
  assertSettingsSecretConfigured();
  // Phase 2 (multi-gateway): migrate the single-gateway DB to the first
  // connection BEFORE the WS bridge is created. A failed migration is
  // loud: the server does not start until it is resolved.
  // Phase 5, task 5.6 (A8): the migration runs ONLY when single-gateway
  // state exists (legacy settings keys, the GOWA_URL env bootstrap, or
  // '' rows in the device tables — see hasSingleGatewayState); otherwise
  // it is skipped with a log line instead of running the backup + retag
  // + probe on a database with nothing to migrate. The function itself
  // keeps its own already-migrated / no-config skips as defence in depth.
  try {
    if (!hasSingleGatewayState()) {
      console.log('[migration] skipped — no single-gateway state (no legacy settings, no GOWA_URL, no \'\' rows)');
    } else {
      const migration = await migrateSingleGatewayToFirstConnection();
      console.log(`[migration] multi-gateway: ${migration.status}`);
    }
  } catch (err) {
    console.error('[migration] multi-gateway migration FAILED — server will not start', err);
    throw err;
  }
  // Stage 6 convergence (item 4): stamp pre-migration '' rows to the
  // first connection. A failure here must NOT block startup — '' rows
  // are a pre-existing tolerated state (the scoped-read fallback still
  // covers them) — but it is loud, and the next restart retries (the
  // marker is only set on success).
  try {
    const backfill = backfillLegacyConnectionIds();
    console.log(`[migration] backfill: ${backfill.status}`);
  } catch (err) {
    console.error(
      '[migration] legacy-connection backfill FAILED — server starts with legacy rows intact; will retry next restart',
      err,
    );
  }
  // Task 3.2 (D5): add the foreign keys on `connection_id` (and
  // `canned_responses.created_by`) to databases created before the
  // constraints existed. Runs AFTER the backfill above: tables that still
  // hold '' rows are skipped loudly and retried on the next boot, so a
  // database with legacy rows is never blocked from starting.
  try {
    const fkMigration = applyConnectionForeignKeys();
    if (fkMigration.applied.length > 0) {
      console.log(`[fk-migration] applied to ${fkMigration.applied.length} table(s): ${fkMigration.applied.join(', ')}`);
    }
    if (fkMigration.skippedEmpty.length > 0) {
      console.warn(
        `[fk-migration] ${fkMigration.skippedEmpty.length} table(s) still hold empty connection rows, FK not applied yet: ${fkMigration.skippedEmpty.join(', ')} — will retry next boot`,
      );
    }
    if (fkMigration.skippedOrphan.length > 0) {
      console.warn(
        `[fk-migration] ${fkMigration.skippedOrphan.length} table(s) hold rows pointing at a missing connection/user, FK not applied yet: ${fkMigration.skippedOrphan.join(', ')}`,
      );
    }
  } catch (err) {
    console.error(
      '[fk-migration] foreign-key migration FAILED — server starts without the new constraints; will retry next restart',
      err,
    );
  }
  // Review re-check 1: migrate legacy device-scoped close-rating and
  // call-auto-reject settings to their owning (connection, device)
  // pairs. Same posture as the backfill above: a failure must NOT block
  // startup (the lazy migration in the services covers the same keys on
  // first pair access), but it is loud, and the next restart retries
  // (the legacy key is deleted only on success).
  try {
    migrateLegacyCloseRatingSettings();
    migrateLegacyCallAutoRejectSettings();
    console.log('[migration] legacy pair settings: migrated');
  } catch (err) {
    console.error(
      '[migration] legacy pair-settings migration FAILED — server starts with legacy keys intact; will retry next restart',
      err,
    );
  }

  const app = express();
  const server = http.createServer(app);
  const wsBridge = new GowaWsBridge(server, {
    onUpstreamEvent: (deviceId, event) => {
      let consumed = event.code === 'MESSAGE_REVOKED';
      handleUpstreamGowaEvent(deviceId, event, (lifecyclePayload) => {
        if (lifecyclePayload.code === 'MESSAGE_REVOKED') consumed = true;
        wsBridge.broadcast(lifecyclePayload);
      }, () => {
        consumed = true;
      }, wsBridge.getDeviceOwnJid(deviceId, event.connection_id));
      return consumed;
    },
  });

  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxySetting(process.env.TRUST_PROXY));
  // Task 4.2 (R6): health/readiness before every other route — no auth,
  // no secrets, and never throttled (see the API rate limiter, task 4.4).
  registerHealthRoutes(app);
  if (process.env.ENABLE_COMPRESSION !== 'false') {
    app.use(
      compression({
        threshold: 1024,
        filter: (req, res) => {
          if (req.path === '/ws' || req.method === 'HEAD') return false;
          return compression.filter(req, res);
        },
      }),
    );
  }
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Task 4.4 (R8): general API rate limiting on /api — after health
  // (never throttled), before the routers. Webhooks and auth are
  // exempt inside the limiter (own protections).
  app.use('/api', apiRateLimit);
  app.use(registerGowaWebhookRoutes(wsBridge));
  app.use(express.json({limit: '8mb'}));

  app.use(registerAuthRoutes(wsBridge));
  app.use(registerGatewayConnectionRoutes(wsBridge));
  app.use(registerRoleRoutes(wsBridge));
  app.use(registerBusinessHoursRoutes());
  app.use(registerCannedResponseRoutes());
  app.use(registerAnalyticsRoutes());
  app.use(registerDeviceRoutes(wsBridge));
  app.use(registerChatLifecycleRoutes(wsBridge));
  app.use(registerUnifiedInboxRoutes(wsBridge));
  app.use(registerScheduleRoutes(wsBridge));
  app.use(registerGroupRoutes());
  app.use(registerAccountRoutes(wsBridge));
  app.use(registerMiscRoutes());

  app.use('/api', (_req, res) => {
    res.status(404).json({code: 'NOT_FOUND', message: 'مسار API غير موجود'});
  });

  // Catch Express router/parser errors on /api/* (e.g. malformed %E0%A4%A URIError or invalid JSON body)
  app.use('/api', (err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof URIError) {
      res.status(400).json({code: 'VALIDATION_ERROR', message: 'معرّف المسار غير صالح'});
      return;
    }
    if (
      typeof err === 'object' &&
      err !== null &&
      (('status' in err && (err as {status?: number}).status === 413) ||
        ('type' in err && (err as {type?: string}).type === 'entity.too.large'))
    ) {
      const errLimit =
        'limit' in err && typeof (err as {limit?: unknown}).limit === 'number'
          ? Number((err as {limit?: number}).limit)
          : null;
      const maxMb = errLimit
        ? Math.max(1, Math.round(errLimit / (1024 * 1024)))
        : req.path.endsWith('/send-media')
          ? 20
          : 8;
      res.status(413).json({
        code: 'PAYLOAD_TOO_LARGE',
        message: `حجم الملف أو البيانات يتجاوز الحد الأقصى المسموح به (${maxMb} ميجابايت)`,
      });
      return;
    }
    if (err instanceof SyntaxError && 'status' in err && (err as {status?: number}).status === 400) {
      res.status(400).json({code: 'VALIDATION_ERROR', message: 'صيغة JSON غير صالحة'});
      return;
    }
    handleRouteError(res, err);
  });

  app.use((req, res, next) => {
    try {
      if (isPrivateAssetPath(path.posix.normalize(decodeURIComponent(req.path)))) {
        res.sendStatus(404);
        return;
      }
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      res.sendStatus(400);
      return;
    }
    next();
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const assetsDir = path.join(distDir, 'assets');
    app.use(
      express.static(distDir, {
        etag: true,
        setHeaders: (res, filePath) => {
          if (filePath.startsWith(assetsDir + path.sep)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        next();
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Not built');
      }
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`gowa-lite listening on http://0.0.0.0:${port}`);
    void resumeQueuedChatCloseRatings().catch((error) =>
      console.error('[close-rating] queued delivery failed', error),
    );
  });

  runDatabaseMaintenance();
  const maintenanceTimer = setInterval(() => {
    runDatabaseMaintenance();
  }, DB_MAINTENANCE_INTERVAL_MS);
  maintenanceTimer.unref?.();

  // Task 4.10 (R13): retry failed rating prompts every 60 s — the
  // resume tick only picks rows whose next_retry_at is due, so a
  // gateway outage heals without a restart. (The boot call in the
  // listen callback below stays: it drains rows queued before boot.)
  const ratingRetryTimer = setInterval(() => {
    void resumeQueuedChatCloseRatings().catch((error) =>
      console.error('[close-rating] periodic retry failed', error),
    );
  }, 60_000);
  ratingRetryTimer.unref?.();

  const stopDailyResetProcessor = startDailyChatResetProcessor(wsBridge);
  const stopMediaDedupProcessor = startMediaDedupProcessor();
  // Track E1: re-arm delayed away replies that survived a restart
  // (overdue ones fire immediately).
  const stopBusinessHoursProcessor = startBusinessHoursProcessor({
    broadcast: (event) => wsBridge.broadcast(event),
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(maintenanceTimer);
    clearInterval(ratingRetryTimer);
    stopDailyResetProcessor();
    stopMediaDedupProcessor();
    stopBusinessHoursProcessor();
    wsBridge.shutdown();
    server.close(() => {
      closeDatabaseSafely();
    });
    server.closeIdleConnections?.();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void startServer();
