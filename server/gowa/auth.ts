/**
 * GOWA gateway auth (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import {type GowaConfig} from '../db.ts';

export function buildAuthHeader(config: GowaConfig): string | null {
  if (!config.username || !config.password) return null;
  const encoded = Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}
