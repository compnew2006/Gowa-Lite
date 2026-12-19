import type {BlastCampaignAction, BlastPreviewExcluded} from '@/api/types';

/**
 * Pure Blast rules shared by the page and its tests. The server is
 * the authority (preview exclusions, caps, opt-in); everything here
 * only keeps the operator from launching something the preview did
 * not show, or retrying a launch as a second campaign.
 */

// Columns the CSV must carry for a row to be sendable. `name` (and
// any other column) is optional and feeds {{variables}}.
export const BLAST_REQUIRED_CSV_COLUMNS = ['phone', 'opt_in_source', 'opt_in_at'] as const;

/**
 * Header check on the first non-empty line, local and advisory: the
 * server preview stays the truth, but a file missing a required
 * column would exclude every row, so say so before the round trip.
 * Returns the missing required columns ([] when the header is fine
 * or the text is empty).
 */
export function missingCsvColumns(csvText: string): string[] {
  const firstLine = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return [];
  const headers = firstLine
    .replace(/^﻿/, '')
    .split(',')
    .map((header) => header.trim().replace(/^"|"$/g, '').toLowerCase());
  return BLAST_REQUIRED_CSV_COLUMNS.filter((column) => !headers.includes(column));
}

/** {{variable}} names used by the template, de-duplicated, in order. */
export function templateVariables(template: string): string[] {
  const seen: string[] = [];
  for (const match of template.matchAll(/\{\{\s*([\p{L}\p{N}_]+)\s*\}\}/gu)) {
    if (!seen.includes(match[1])) seen.push(match[1]);
  }
  return seen;
}

export function isIntervalValid(
  intervalSeconds: number,
  minSeconds: number,
  maxSeconds: number,
): boolean {
  return (
    Number.isInteger(intervalSeconds) &&
    intervalSeconds >= minSeconds &&
    intervalSeconds <= maxSeconds
  );
}

/** Slow-and-safe default: 60s when the plan bounds allow it. */
export function defaultIntervalSeconds(minSeconds: number, maxSeconds: number): number {
  return Math.min(Math.max(60, minSeconds), maxSeconds);
}

/** Rough wall-clock span of a campaign, for the launch summary. */
export function estimatedDurationSeconds(validCount: number, intervalSeconds: number): number {
  if (validCount <= 1) return 0;
  return (validCount - 1) * intervalSeconds;
}

export interface BlastLaunchDraft {
  name: string;
  deviceId: string;
  messageTemplate: string;
  csvText: string;
  intervalSeconds: number;
  scheduledAt: string;
}

/**
 * Identity of one launch attempt. The idempotency key is bound to
 * this fingerprint: retrying the exact same attempt (double click,
 * network retry after an error) reuses the key so the server
 * returns the same campaign; changing anything starts a new
 * attempt with a fresh key. The preview is bound to the
 * device/template/CSV subset, so editing after previewing forces a
 * new preview before launch.
 */
export function launchFingerprint(draft: BlastLaunchDraft): string {
  return JSON.stringify([
    draft.name.trim(),
    draft.deviceId,
    draft.messageTemplate,
    draft.csvText,
    draft.intervalSeconds,
    draft.scheduledAt,
  ]);
}

export function previewFingerprint(draft: Pick<BlastLaunchDraft, 'deviceId' | 'messageTemplate' | 'csvText'>): string {
  return JSON.stringify([draft.deviceId, draft.messageTemplate, draft.csvText]);
}

/**
 * Stable hash of exactly what a preview request sends
 * (device_id + message_template + csv_text). The preview is stored
 * with the hash it was requested for; any later edit changes the
 * current hash, so a stored preview — or a late response for an
 * older draft — can never be shown or launched as if it belonged
 * to the edited draft. cyrb53 over the JSON tuple: field
 * boundaries are unambiguous (["ab","c"] ≠ ["a","bc"]) and the
 * result is identical across renders and sessions for the same
 * draft. This binds the UI to the previewed draft; it is not a
 * security digest (the server re-validates on create).
 */
export function previewDraftHash(
  draft: Pick<BlastLaunchDraft, 'deviceId' | 'messageTemplate' | 'csvText'>,
): string {
  const text = previewFingerprint(draft);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `blast-preview-${hash.toString(36)}-${text.length.toString(36)}`;
}

export interface BlastPreviewState<T> {
  hash: string;
  data: T;
}

/**
 * Accept a preview response only for the draft that is current
 * when it arrives. A late response whose request hash no longer
 * matches the current draft hash is dropped (null), never stored
 * under the new draft.
 */
export function acceptPreviewResponse<T>(
  currentHash: string,
  requestHash: string,
  data: T,
): BlastPreviewState<T> | null {
  if (requestHash !== currentHash) return null;
  return {hash: requestHash, data};
}

/** A stored preview is usable only while its hash is the current one. */
export function isPreviewCurrent<T>(
  preview: BlastPreviewState<T> | null,
  currentHash: string,
): preview is BlastPreviewState<T> {
  return preview !== null && preview.hash === currentHash;
}

/**
 * Editing device/template/CSV invalidates the preview (and with it
 * the risk acknowledgement, which the form clears alongside).
 * Returns the preview to keep: the same one only if the edit did
 * not actually change the hashed draft.
 */
export function previewAfterDraftEdit<T>(
  preview: BlastPreviewState<T> | null,
  nextHash: string,
): BlastPreviewState<T> | null {
  return isPreviewCurrent(preview, nextHash) ? preview : null;
}

/**
 * Review gate (Instinct): Blast stays locked until the review is
 * accepted. The status/plan API carries `gate_locked`; only an
 * explicit `false` unlocks — a missing field is locked
 * (fail-closed), so an older server can never enable Blast by
 * omission.
 */
export function isBlastGateLocked(gateLocked: boolean | null | undefined): boolean {
  return gateLocked !== false;
}

/**
 * What a plan save may send as blast_enabled: while the gate is
 * locked an enable is never saved, whatever the form state says.
 */
export function blastEnabledForSave(
  gateLocked: boolean | null | undefined,
  requested: boolean,
): boolean {
  return isBlastGateLocked(gateLocked) ? false : requested;
}

export interface BlastPageInfo {
  /** 1-based first row on this page, 0 when the page is empty. */
  from: number;
  /** 1-based last row on this page, 0 when the page is empty. */
  to: number;
  total: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/**
 * Pagination over the {data, total, limit, offset} list contract:
 * hasNext comes from the server total, never from guessing that a
 * short page means the end (the old silent stop at the server cap).
 */
export function blastPageInfo(
  total: number,
  limit: number,
  offset: number,
  pageCount: number,
): BlastPageInfo {
  return {
    from: pageCount > 0 ? offset + 1 : 0,
    to: pageCount > 0 ? offset + pageCount : 0,
    total,
    hasPrev: offset > 0,
    hasNext: offset + pageCount < total,
  };
}

/** Offset of the last page holding rows; 0 for an empty list. */
export function blastLastPageOffset(total: number, limit: number): number {
  if (total <= 0 || limit <= 0) return 0;
  return Math.floor((total - 1) / limit) * limit;
}

/**
 * One page of a list the server already returned in full — the
 * preview exclusion details: the server returns every excluded row
 * (within the CSV limits), and the UI pages through ALL of them
 * instead of rendering only the first hundred. An offset past the
 * end (a shorter new preview under an old page) clamps back to the
 * last page with rows, so no row is ever unreachable.
 */
export function blastPageSlice<T>(
  items: readonly T[],
  limit: number,
  offset: number,
): {rows: T[]; offset: number; info: BlastPageInfo} {
  const clampedOffset = Math.min(
    Math.max(0, offset),
    blastLastPageOffset(items.length, limit),
  );
  const rows = items.slice(clampedOffset, clampedOffset + limit);
  return {
    rows,
    offset: clampedOffset,
    info: blastPageInfo(items.length, limit, clampedOffset, rows.length),
  };
}

export interface BlastAttempt {
  fingerprint: string;
  idempotencyKey: string;
}

export function attemptFor(
  previous: BlastAttempt | null,
  fingerprint: string,
  createKey: () => string,
): BlastAttempt {
  if (previous && previous.fingerprint === fingerprint) return previous;
  return {fingerprint, idempotencyKey: createKey()};
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `blast-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Which lifecycle actions a campaign status honestly offers. */
export function campaignActions(status: string): BlastCampaignAction[] {
  switch (status) {
    case 'running':
      return ['pause', 'cancel'];
    case 'scheduled':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    default:
      return [];
  }
}

export function isCampaignActive(status: string): boolean {
  return status === 'running';
}

/** Exclusion counts by reason, biggest first, for the preview summary. */
export function exclusionSummary(
  excluded: BlastPreviewExcluded[],
): Array<{reason: string; count: number}> {
  const counts = new Map<string, number>();
  for (const row of excluded) {
    counts.set(row.reason, (counts.get(row.reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({reason, count}))
    .sort((a, b) => b.count - a.count);
}

/**
 * Platform-plan Blast fields: unlike the other plan limits, zero
 * here means BLOCKED, never unlimited. Enabling Blast therefore
 * requires every cap to be a positive integer; a disabled plan may
 * keep zeros (that is the blocked state).
 */
export function blastPlanCapsValid(
  enabled: boolean,
  caps: {dailyPerDevice: string; dailyTenant: string; maxRecipientsPerCampaign: string},
): boolean {
  const values = [caps.dailyPerDevice, caps.dailyTenant, caps.maxRecipientsPerCampaign];
  if (!values.every((value) => /^\d+$/.test(value.trim()))) return false;
  if (!enabled) return true;
  return values.every((value) => Number(value) > 0);
}
