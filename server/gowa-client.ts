/**
 * GOWA gateway client — thin re-export facade (phase 5, task 5.5 / A5).
 *
 * The implementation lives in `server/gowa/` by responsibility:
 * `types.ts` (response shapes), `url-validation.ts` (URL + private-host
 * rules), `auth.ts` (Basic header), `config.ts` (legacy + per-connection
 * config resolution), `transport.ts` (bounded JSON/raw/binary fetch),
 * `probe.ts` (gateway probe), `assets.ts` (public avatar fetch with
 * DNS pinning). Every existing import path keeps working unchanged.
 */

export {GowaError} from './errors.ts';
export type {
  GowaEnvelope,
  GowaDeviceState,
  GowaDevice,
  GowaAppInfo,
  GowaChatInfo,
  GowaReactionInfo,
  GowaMessageInfo,
  GowaPagination,
  GowaLoginQr,
  GowaPairCode,
  GowaDeviceStatus,
  GowaDownloadedMedia,
  GowaAvatarInfo,
} from './gowa/types.ts';
export {validateGowaUrl} from './gowa/url-validation.ts';
export {resolveSafeGowaConfig, resolveConnectionConfig} from './gowa/config.ts';
export {gowaFetch, gowaFetchRaw, gowaFetchBinary} from './gowa/transport.ts';
export {probeGowa} from './gowa/probe.ts';
export {fetchPublicAvatarImage} from './gowa/assets.ts';
