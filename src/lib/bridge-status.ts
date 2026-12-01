/**
 * Task 2.4 (U5) — live per-connection gateway status.
 *
 * The server re-broadcasts the full BRIDGE_STATUS frame on every
 * per-connection status transition (see server/ws-bridge/client-hub.ts:
 * broadcastBridgeStatus). The frame is the single status contract: one
 * entry per connection ({connection_id, connection_name, status,
 * upstream_devices}), already filtered to the devices this user may
 * see. This store holds the latest frame; the Settings gateway cards
 * prefer it over their REST snapshot, and fall back to a 30s refetch
 * when no frame has arrived.
 */
import {create} from 'zustand';
import type {GowaConnectionStatus} from '@/api/contracts/accounts';
import type {WsEvent} from '@/lib/events';

export interface BridgeConnectionStatus {
  connection_id: string;
  connection_name: string;
  status: GowaConnectionStatus;
  /** Device ids with a live upstream socket right now. */
  upstream_devices: string[];
}

export interface BridgeStatusSnapshot {
  message: 'connected' | 'idle';
  connections: BridgeConnectionStatus[];
}

const CONNECTION_STATUSES: ReadonlySet<string> = new Set([
  'connected',
  'connecting',
  'unreachable',
  'auth_failed',
  'disabled',
  'unknown',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Parse a BRIDGE_STATUS frame; null for any other code or malformed payload. */
export function extractBridgeStatus(event: WsEvent): BridgeStatusSnapshot | null {
  if (event.code !== 'BRIDGE_STATUS') return null;
  if (event.message !== 'connected' && event.message !== 'idle') return null;
  const result = isRecord(event.result) ? event.result : null;
  const raw = result?.upstream_connections;
  if (!Array.isArray(raw)) return null;
  const connections: BridgeConnectionStatus[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const {connection_id, connection_name, status, upstream_devices} = entry;
    if (
      typeof connection_id !== 'string' ||
      typeof connection_name !== 'string' ||
      typeof status !== 'string' ||
      !CONNECTION_STATUSES.has(status) ||
      !Array.isArray(upstream_devices) ||
      !upstream_devices.every((deviceId) => typeof deviceId === 'string')
    ) {
      return null;
    }
    connections.push({
      connection_id,
      connection_name,
      status: status as GowaConnectionStatus,
      upstream_devices: [...upstream_devices],
    });
  }
  return {message: event.message, connections};
}

interface BridgeStatusState {
  connections: BridgeConnectionStatus[];
  /** Wall-clock ms of the last applied frame; null when none arrived yet. */
  receivedAt: number | null;
}

export const useBridgeStatusStore = create<BridgeStatusState>(() => ({
  connections: [],
  receivedAt: null,
}));

/** A live frame older than this is no longer trusted; the manager falls back to the REST snapshot. */
export const BRIDGE_STATUS_MAX_AGE_MS = 60_000;

/** True only for a frame received within BRIDGE_STATUS_MAX_AGE_MS of `now` (default: now). */
export function isBridgeStatusFresh(receivedAt: number | null, now = Date.now()): boolean {
  return receivedAt !== null && now - receivedAt <= BRIDGE_STATUS_MAX_AGE_MS;
}

/** Apply a BRIDGE_STATUS frame to the store; any other event is ignored. */
export function applyBridgeStatusEvent(event: WsEvent): void {
  const extracted = extractBridgeStatus(event);
  if (!extracted) return;
  useBridgeStatusStore.setState({
    connections: extracted.connections,
    receivedAt: Date.now(),
  });
}

/** The live status of one connection, when a frame has arrived for it. */
export function bridgeStatusForConnection(
  connectionId: string,
): BridgeConnectionStatus | undefined {
  return useBridgeStatusStore
    .getState()
    .connections.find((connection) => connection.connection_id === connectionId);
}
