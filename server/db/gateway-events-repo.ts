import {db} from './connection.ts';

/**
 * Task 4.12 (D14) — durable gateway-event dedup.
 *
 * Every inbound gateway message is claimed here by fingerprint
 * (`connection::device::chat::message-id`, built by relayScopedEvent)
 * before any side effect runs. `INSERT OR IGNORE` makes the claim
 * atomic: the first delivery inserts and proceeds, a redelivery —
 * even after a restart, even concurrent — finds the row and is
 * dropped. Retention is 24h (decision ل); the periodic purge in
 * runDatabaseMaintenance removes older rows (a row may live up to
 * 24h + the 6h maintenance cadence — retention is a minimum).
 *
 * Trade-off, documented: claim-first is at-most-once on a crash
 * between the claim and the handler (the event would be marked seen
 * but never processed). That matches the send idempotency pattern
 * (claimIdempotencyKey claims before the send) and is strictly
 * stronger than the in-memory map it replaces, which lost every
 * fingerprint on restart AND let concurrent duplicates through.
 */
export const GATEWAY_EVENT_RETENTION_MS = 24 * 60 * 60_000;

/** Claim a fingerprint: true on first sight, false when already processed. */
export function claimGatewayEvent(fingerprint: string, nowMs: number = Date.now()): boolean {
  if (!fingerprint) return true;
  const result = db
    .prepare('INSERT OR IGNORE INTO processed_gateway_events (fingerprint, received_at) VALUES (?, ?)')
    .run(fingerprint, nowMs);
  return Number(result.changes) > 0;
}

/** Drop fingerprints older than the 24h retention. Returns the count removed. */
export function purgeExpiredGatewayEvents(nowMs: number = Date.now()): number {
  const result = db
    .prepare('DELETE FROM processed_gateway_events WHERE received_at < ?')
    .run(nowMs - GATEWAY_EVENT_RETENTION_MS);
  return Number(result.changes);
}

/** Test seam — how many fingerprints are stored right now. */
export function countProcessedGatewayEvents(): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM processed_gateway_events').get() as {n: number};
  return row.n;
}
