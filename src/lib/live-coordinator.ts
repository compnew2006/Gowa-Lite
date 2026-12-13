import {useEffect, useEffectEvent, useRef} from 'react';
import type {QueryClient} from '@tanstack/react-query';
import type {NavigateFunction} from 'react-router-dom';
import {getAuthStatus} from '@/api/client';
import type {ChatAssignmentSummary, UnifiedChatsResponse, User} from '@/api/types';
import {onWsBatch, type WsEvent} from '@/lib/events';
import type {useI18n} from '@/lib/i18n';
import {applyBridgeStatusEvent} from '@/lib/bridge-status';
import {syncLiveQueryBatch, syncLiveQueryCache} from '@/lib/live-query-sync';
import {
  extractIncomingAlertData,
  getBrowserNotificationPermission,
  playIncomingMessageChime,
  shouldAlertIncomingChat,
  useNotificationPrefsStore,
} from '@/lib/notifications';
import {useWsStore} from '@/lib/ws';
import {
  invalidateLiveQueriesAfterReconnect,
  nextWsReconnectState,
  type WsReconnectTracker,
} from '@/lib/ws-catchup';
import {hasSameAccessScope, useAuthStore} from '@/stores/auth';
import {
  TRANSITIONAL_CONNECTION_ID,
  scopedChatKey,
  scopedDeviceKey,
} from '../../shared/gateway-identity.ts';

export interface LiveCoordinatorDeps {
  user: User | null;
  chatsResponse: UnifiedChatsResponse | undefined;
  queryClient: QueryClient;
  navigate: NavigateFunction;
  t: ReturnType<typeof useI18n>['t'];
}

/**
 * Phase 4 (arch-simplify): the single live-event subscriber for the app.
 * Owns the WS batch subscription plus the selective React Query patches
 * (via syncLiveQueryCache / syncLiveQueryBatch), the lifecycle snapshot
 * used to gate incoming-message alerts, and the alert side effects
 * (chime + browser notification). Moved verbatim from
 * src/components/layout/app-shell.tsx; the shell subscribes to this
 * coordinator instead of to wsClient/events directly.
 *
 * Invariant: no other module subscribes to onWsBatch, so one
 * MESSAGE_RECEIVED patches `unified-chats` exactly once — no double
 * update between the shell and the chats page. Policy preserved:
 * selective patching, never a blanket invalidation of the conversation
 * list (see src/lib/live-query-sync.ts).
 */
export function useLiveCoordinator({
  user,
  chatsResponse,
  queryClient,
  navigate,
  t,
}: LiveCoordinatorDeps): void {
  const soundEnabled = useNotificationPrefsStore((s) => s.soundEnabled);
  const browserEnabled = useNotificationPrefsStore((s) => s.browserEnabled);
  const notifiedIdsRef = useRef<Set<string>>(new Set());
  const lifecycleMapRef = useRef<Map<string, Pick<ChatAssignmentSummary, 'status' | 'assigned_user_id'>>>(
    new Map(),
  );
  const mutedKeysRef = useRef<Set<string>>(new Set());
  const accounts = chatsResponse?.accounts ?? [];

  useEffect(() => {
    const rows = chatsResponse?.data;
    if (!rows) return;
    const next = new Map<string, Pick<ChatAssignmentSummary, 'status' | 'assigned_user_id'>>();
    for (const chat of rows) {
      if (chat.lifecycle) {
        next.set(scopedChatKey(TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid), {
          status: chat.lifecycle.status,
          assigned_user_id: chat.lifecycle.assigned_user_id,
        });
      }
    }
    lifecycleMapRef.current = next;
    const nextMuted = new Set<string>();
    for (const k of chatsResponse?.muted_keys ?? []) {
      nextMuted.add(k);
      nextMuted.add(k.toLowerCase());
    }
    mutedKeysRef.current = nextMuted;
  }, [chatsResponse]);

  // skipCacheSync is set by handleLiveBatch, which already applied the whole
  // batch's cache patches (with one coalesced inbox invalidation) up front.
  const handleLiveEvent = useEffectEvent((event: WsEvent, skipCacheSync = false) => {
    // Task 2.4 (U5): a BRIDGE_STATUS frame is status, not a message —
    // apply it to the bridge store and stop; it needs no cache sync,
    // lifecycle patch, or alert.
    if ((event.code || '').toUpperCase() === 'BRIDGE_STATUS') {
      applyBridgeStatusEvent(event);
      return;
    }
    if (!user) return;
    const code = (event.code || '').toUpperCase();
    if (code === 'USER_ACCESS_UPDATED') {
      if (event.device_id) return;
      const update = (nextUser: User) => {
        const current = useAuthStore.getState().user;
        if (current?.id !== nextUser.id) return;
        const accessChanged = !hasSameAccessScope(current, nextUser);
        useAuthStore.getState().setUser(nextUser);
        if (accessChanged) void queryClient.resetQueries();
      };
      const payloadUser = (event.result as {user?: User} | null)?.user;
      if (payloadUser?.id === user.id) {
        update(payloadUser);
      } else {
        void getAuthStatus().then((status) => {
          if (status.authenticated && status.user) update(status.user);
        }).catch(() => {
          // Keep the current session until its next successful refresh.
        });
      }
      return;
    }
    if (!skipCacheSync) syncLiveQueryCache(queryClient, event);

    if (code === 'CHAT_LIFECYCLE_UPDATED' && event.result && typeof event.result === 'object') {
      const payload = event.result as {
        connection_id?: string;
        device_id?: string;
        chat_jid?: string;
        assignment?: {status?: ChatAssignmentSummary['status']; assigned_user_id?: number | null};
      };
      if (payload.device_id && payload.chat_jid && payload.assignment?.status) {
        lifecycleMapRef.current.set(scopedChatKey(payload.connection_id ?? TRANSITIONAL_CONNECTION_ID, payload.device_id, payload.chat_jid), {
          status: payload.assignment.status,
          assigned_user_id: payload.assignment.assigned_user_id ?? null,
        });
      }
    }

    if (code === 'CHAT_DAILY_RESET' && event.result && typeof event.result === 'object') {
      const payload = event.result as {connection_id?: string; device_id?: string; chat_jids?: unknown};
      const devId = payload.device_id || event.device_id || '';
      const connectionId = payload.connection_id ?? event.connection_id ?? TRANSITIONAL_CONNECTION_ID;
      if (devId && Array.isArray(payload.chat_jids)) {
        for (const rawJid of payload.chat_jids) {
          if (typeof rawJid === 'string' && rawJid) {
            lifecycleMapRef.current.set(scopedChatKey(connectionId, devId, rawJid), {
              status: 'pending',
              assigned_user_id: null,
            });
          }
        }
      }
    }

    const alert = extractIncomingAlertData(event);
    if (!alert) return;

    const chatKey = scopedChatKey(alert.connectionId ?? TRANSITIONAL_CONNECTION_ID, alert.deviceId, alert.chatJid);
    const lifecycle = lifecycleMapRef.current.get(chatKey) ?? null;
    if (
      !shouldAlertIncomingChat({
        user,
        connectionId: alert.connectionId,
        deviceId: alert.deviceId,
        chatJid: alert.chatJid,
        lifecycle,
        mutedKeys: mutedKeysRef.current,
      })
    ) {
      return;
    }

    const dedupeKey = `${scopedDeviceKey(alert.connectionId ?? TRANSITIONAL_CONNECTION_ID, alert.deviceId)}::${alert.messageId}`;
    if (notifiedIdsRef.current.has(dedupeKey)) return;
    if (notifiedIdsRef.current.size >= 200) {
      notifiedIdsRef.current.clear();
    }
    notifiedIdsRef.current.add(dedupeKey);

    if (soundEnabled) {
      playIncomingMessageChime();
    }

    const isTabInactive =
      typeof document !== 'undefined' &&
      (document.visibilityState !== 'visible' || !document.hasFocus());
    if (
      browserEnabled &&
      isTabInactive &&
      getBrowserNotificationPermission() === 'granted'
    ) {
      const accountName =
        accounts.find((a) => a.id === alert.deviceId)?.display_name ?? alert.deviceId;
      const bodyText = alert.contentRedacted
        ? t.chats.redactedNotificationBody
        : alert.body ||
          (alert.mediaType
            ? t.chats.mediaLabels[alert.mediaType] || t.messageFallback
            : t.messageFallback);
      try {
        const notif = new Notification(
          t.nav.newMessageFromAccount(alert.senderName || t.chats.unknownContact, accountName),
          {
            body: bodyText,
            tag: chatKey,
          },
        );
        notif.onclick = () => {
          window.focus();
          // Task 2.9 (U12): carry the gateway so the click opens the
          // chat on the right connection, not the first match.
          navigate(
            `/chats?device=${encodeURIComponent(alert.deviceId)}&jid=${encodeURIComponent(alert.chatJid)}${alert.connectionId ? `&connection=${encodeURIComponent(alert.connectionId)}` : ''}`,
          );
          notif.close();
        };
      } catch {
        // Ignore browser Notification construction errors
      }
    }
  });

  // Batched delivery (P2): apply the whole batch's React Query patches first
  // with one coalesced inbox invalidation, then run the per-event side
  // effects (lifecycle map, alerts) for each event in order. Plain frames
  // arrive here as one-event batches, so behaviour is unchanged for them.
  const handleLiveBatch = useEffectEvent((events: WsEvent[]) => {
    if (!user || events.length === 0) return;
    syncLiveQueryBatch(queryClient, events);
    for (const event of events) handleLiveEvent(event, true);
  });

  const hasSession = Boolean(user);
  useEffect(() => {
    if (hasSession) return onWsBatch(handleLiveBatch);
  }, [hasSession]);

  // Task 2.5 (U6): watch the socket state — on a RECONNECT (connected
  // again after having been connected before), refetch the live lists
  // so messages missed while the socket was down appear without the
  // operator switching chats. A first connect is not a reconnect.
  const wsStatus = useWsStore((state) => state.status);
  const reconnectTrackerRef = useRef<WsReconnectTracker>({hadConnected: false});
  useEffect(() => {
    const {state, reconnected} = nextWsReconnectState(
      reconnectTrackerRef.current,
      wsStatus,
    );
    reconnectTrackerRef.current = state;
    if (reconnected && user) invalidateLiveQueriesAfterReconnect(queryClient);
  }, [wsStatus, user, queryClient]);
}
