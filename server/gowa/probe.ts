/**
 * GOWA gateway probe (phase 5, task 5.5 / A5).
 *
 * Split from `server/gowa-client.ts` (phase 5, task 5.5 / A5):
 * one responsibility per module; `server/gowa-client.ts` stays as a thin
 * re-export facade so existing import paths keep working.
 */

import {GowaError} from '../errors.ts';
import {type GowaConfig} from '../db.ts';
import {gowaFetch} from './transport.ts';
import {type GowaAppInfo, type GowaDevice} from './types.ts';

export async function probeGowa(override?: Partial<GowaConfig>): Promise<{
  ok: boolean;
  devicesCount: number;
  info?: GowaAppInfo;
  error?: string;
  code?: string;
}> {
  try {
    const devices = (await gowaFetch<GowaDevice[]>('/devices', {
      configOverride: override,
      timeoutMs: 8_000,
    })) ?? [];
    let info: GowaAppInfo | undefined;
    try {
      info = await gowaFetch<GowaAppInfo>('/app/info', {
        configOverride: override,
        timeoutMs: 6_000,
      });
    } catch {
      info = undefined;
    }
    return {ok: true, devicesCount: devices.length, info};
  } catch (err) {
    if (err instanceof GowaError) {
      return {ok: false, devicesCount: 0, error: err.message, code: err.code};
    }
    return {
      ok: false,
      devicesCount: 0,
      error: err instanceof Error ? err.message : 'خطأ غير متوقع',
      code: 'UNKNOWN',
    };
  }
}
