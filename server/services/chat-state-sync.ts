import {trySyncRemoteChatState} from './gowa-guards.ts';

/**
 * Safe-fallback policy for archive/pin (phase 3.2): the remote sync is
 * attempted first; the local state is applied afterwards regardless of
 * whether the account was reachable. A non-transient gateway error still
 * throws before the local write, exactly as the archive/pin routes did
 * when they called `trySyncRemoteChatState` directly.
 */
export async function applyChatStateWithRemoteSync<T>(params: {
  deviceId: string;
  path: string;
  body: Record<string, unknown>;
  applyLocal: () => T;
}): Promise<{local: T; syncedRemote: boolean}> {
  const syncedRemote = await trySyncRemoteChatState(params.deviceId, params.path, params.body);
  return {local: params.applyLocal(), syncedRemote};
}
