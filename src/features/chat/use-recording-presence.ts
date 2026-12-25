import {useCallback, useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';
import {sendUnifiedChatPresence} from '@/api/client';
import {useI18n} from '@/lib/i18n';

interface PresenceScope {
  deviceId: string;
  chatJid: string;
  connectionId?: string;
}

/**
 * Recording presence toggle for the composer.
 *
 * Presence only: this announces "recording audio…" to the other
 * side through `POST /unified/chats/:deviceId/:jid/presence`; no
 * audio is recorded or uploaded here.
 *
 * The stop is sent (best effort) when the user toggles off, sends,
 * switches chat, loses write access / device readiness, or the
 * view unmounts — whichever comes first.
 */
export function useRecordingPresence({
  deviceId,
  chatJid,
  connectionId,
  enabled,
}: PresenceScope & {enabled: boolean}) {
  const {t} = useI18n();
  const [active, setActive] = useState(false);
  const [pending, setPending] = useState(false);
  const activeRef = useRef(false);
  const pendingRef = useRef(false);
  const scopeRef = useRef<PresenceScope>({deviceId, chatJid, connectionId});
  scopeRef.current = {deviceId, chatJid, connectionId};

  const stop = useCallback(() => {
    if (!activeRef.current) return;
    activeRef.current = false;
    setActive(false);
    const scope = scopeRef.current;
    // Best effort: a failed stop must not block sending or leaving
    // the chat; presence also expires server-side on its own.
    void sendUnifiedChatPresence(scope.deviceId, scope.chatJid, 'stop', scope.connectionId).catch(
      () => {},
    );
  }, []);

  const toggle = useCallback(async () => {
    if (pendingRef.current) return;
    if (activeRef.current) {
      stop();
      return;
    }
    if (!enabled) return;
    pendingRef.current = true;
    setPending(true);
    const scope = scopeRef.current;
    try {
      await sendUnifiedChatPresence(scope.deviceId, scope.chatJid, 'recording', scope.connectionId);
      // The chat may have changed while the request was in flight;
      // only light the button if this scope is still current.
      if (
        scopeRef.current.deviceId === scope.deviceId &&
        scopeRef.current.chatJid === scope.chatJid &&
        scopeRef.current.connectionId === scope.connectionId
      ) {
        activeRef.current = true;
        setActive(true);
      } else {
        void sendUnifiedChatPresence(scope.deviceId, scope.chatJid, 'stop', scope.connectionId).catch(
          () => {},
        );
      }
    } catch {
      toast.error(t.chats.recordingPresenceError);
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [enabled, stop, t]);

  // Losing write access, the device, or the composer lock stops it.
  useEffect(() => {
    if (!enabled) stop();
  }, [enabled, stop]);

  // Chat switch / unmount: stop presence on the OLD scope. The
  // cleanup captures this effect's scope, so it never stops the
  // new chat's presence by mistake.
  useEffect(() => {
    const scope = {deviceId, chatJid, connectionId};
    return () => {
      if (!activeRef.current) return;
      activeRef.current = false;
      setActive(false);
      void sendUnifiedChatPresence(scope.deviceId, scope.chatJid, 'stop', scope.connectionId).catch(
        () => {},
      );
    };
  }, [chatJid, connectionId, deviceId]);

  return {active, pending, toggle, stop};
}
