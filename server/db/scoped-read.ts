// Scoped bulk reads (multi-gateway, phase 5).
//
// Phase 1 recorded the bulk `IN (...)` reads as an exception: they filtered
// by bare `device_id`, so the same (device, chat) on two connections
// collapsed into one map entry. The builders now carry `connection_id`,
// so these helpers let a bulk read scope by the composite
// (connection_id, device_id, chat_jid) — with one transitional rule:
//
// Stage 6 (F1) narrowed the '' fallback: every LIVE writer now stamps a
// real connection id (inbound WS/webhook events, sends, reactions, state
// routes), so a '' row can only be a PRE-MIGRATION row — written before
// phase 2 stamped the live database, or by the few remaining unscoped
// writers (lifecycle auto-claim/policy/assign/close, call auto-reject
// logs, bare-id user creation — see ARCH-PHASES.md stage 6). The
// fallback therefore matches pre-migration rows only; it is NOT a licence
// for new writers to keep stamping ''.
//
// Stage 6 convergence (item 4): the backfill migration
// (server/db/migrate-multi-gateway.ts, `backfillLegacyConnectionIds`,
// marker multi_gateway_backfill_v1) stamps every legacy '' row to the
// first connection at startup. After it has run, the '' fallback below
// only matches rows that can no longer exist — it is a SAFETY NET for
// pre-migration databases that never ran the backfill, not a live path.
// The fallback code itself stays: removing it would break reads on a
// database that has not been backfilled yet.
//
// - message-derived data (presence / previews / unread counts): the two
//   scopes are disjoint row sets, so they UNION (sum / OR / latest wins);
// - single-row state (device states / preferences / assignments /
//   lifecycle): the exact-connection row wins, the '' row is the fallback
//   for a requested scope that has no exact row.
//
// Callers that pass no `connection_id` at all keep the legacy bare
// behaviour byte-for-byte (their SQL is unchanged), so groups and other
// non-inbox paths are untouched until they convert.

import {scopedChatKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';

/** A (connection, device) pair as carried by the unified inbox. */
export interface ScopedDeviceRef {
  connectionId: string;
  deviceId: string;
}

/** A (connection, device, chat) key; `connection_id` is optional so legacy callers keep compiling. */
export interface ScopedChatRef {
  connection_id?: string;
  device_id: string;
  chat_jid: string;
}

/**
 * Normalise a device list that may be bare ids (legacy) or scoped pairs.
 * Returns `{scoped: false}` for bare ids — the caller then runs its legacy
 * SQL unchanged.
 */
export function normalizeScopedDeviceRefs(
  input: string[] | ScopedDeviceRef[],
): {scoped: boolean; pairs: ScopedDeviceRef[]} {
  if (input.length === 0) return {scoped: false, pairs: []};
  const first = input[0];
  if (typeof first === 'string') {
    return {
      scoped: false,
      pairs: Array.from(new Set((input as string[]).map((d) => d.trim()).filter(Boolean))).map(
        (deviceId) => ({connectionId: '', deviceId}),
      ),
    };
  }
  const seen = new Map<string, ScopedDeviceRef>();
  for (const pair of input as ScopedDeviceRef[]) {
    const deviceId = pair.deviceId.trim();
    if (!deviceId) continue;
    seen.set(scopedDeviceKey(pair.connectionId, deviceId), {connectionId: pair.connectionId, deviceId});
  }
  return {scoped: true, pairs: Array.from(seen.values())};
}

/** True when every chat key carries a `connection_id` ('' counts — it is the transitional id). */
export function isScopedChatRefList(chats: ScopedChatRef[]): boolean {
  return chats.length > 0 && chats.every((c) => typeof c.connection_id === 'string');
}

/**
 * `(connection_id, device_id, chat_jid) IN ((?,?,?), ...)` params for a
 * scoped chat list: each requested triple plus its transitional ('',
 * device, chat) fallback triple, deduped. Null when the list is not scoped.
 */
export function scopedChatTripleParams(
  chats: ScopedChatRef[],
): {placeholders: string; params: string[]} | null {
  if (!isScopedChatRefList(chats)) return null;
  const seen = new Set<string>();
  const params: string[] = [];
  const groups: string[] = [];
  for (const chat of chats) {
    const conn = chat.connection_id ?? '';
    for (const tripleConn of conn === '' ? [''] : [conn, '']) {
      const key = scopedChatKey(tripleConn, chat.device_id, chat.chat_jid);
      if (seen.has(key)) continue;
      seen.add(key);
      groups.push('(?, ?, ?)');
      params.push(tripleConn, chat.device_id, chat.chat_jid);
    }
  }
  if (groups.length === 0) return null;
  return {placeholders: groups.join(', '), params};
}

/**
 * `(connection_id, device_id) IN ((?,?), ...)` params for a scoped device
 * list: each requested pair plus its transitional ('', device) fallback
 * pair, deduped. Null when the list is not scoped.
 */
export function scopedDevicePairParams(
  pairs: ScopedDeviceRef[],
): {placeholders: string; params: string[]} | null {
  if (pairs.length === 0) return null;
  const seen = new Set<string>();
  const params: string[] = [];
  const groups: string[] = [];
  for (const pair of pairs) {
    for (const pairConn of pair.connectionId === '' ? [''] : [pair.connectionId, '']) {
      const key = scopedDeviceKey(pairConn, pair.deviceId);
      if (seen.has(key)) continue;
      seen.add(key);
      groups.push('(?, ?)');
      params.push(pairConn, pair.deviceId);
    }
  }
  if (groups.length === 0) return null;
  return {placeholders: groups.join(', '), params};
}

/** Bare device ids of a pair list (for the legacy `IN (...)` fallback clauses). */
export function deviceIdsOfPairs(pairs: ScopedDeviceRef[]): string[] {
  return Array.from(new Set(pairs.map((p) => p.deviceId)));
}
