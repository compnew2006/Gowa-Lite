import {useCallback} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  blockUnifiedChat,
  claimUnifiedChat,
  closeUnifiedChat,
  releaseUnifiedChat,
  reopenUnifiedChat,
} from '@/api/client';
import type {ChatAssignmentInfo, ChatLifecycleEvent, ChatLifecycleResponse, UnifiedChat} from '@/api/types';
import {chatLifecycleQueryKeys, messageQueryKeys} from '@/features/chat/message-query-keys';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildConversationDeepLink} from '@/lib/deep-links';

/**
 * Claim / release / close / reopen / unblock mutations of MessageView,
 * with the lifecycle-scope invalidation they share. Moved verbatim out
 * of message-view.tsx; no behaviour change.
 */
export function useChatLifecycleActions({
  chat,
  displayName,
  resetScroll,
  scheduleScrollToBottom,
}: {
  chat: UnifiedChat;
  displayName: string;
  resetScroll: () => void;
  scheduleScrollToBottom: () => void;
}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  // Review fix (2.7 residue): the lifecycle scope belongs to the chat's
  // REAL connection — message-view.tsx reads the real-connection keys,
  // so invalidating the transitional ('') keys missed every live reader
  // (only the live WS sync, which invalidates `.all`, masked it).
  const connectionId = chat.connection_id ?? TRANSITIONAL_CONNECTION_ID;
  const invalidateLifecycleScope = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: chatLifecycleQueryKeys.chat(connectionId, chat.device_id, chat.jid),
    });
    void queryClient.invalidateQueries({
      queryKey: messageQueryKeys.chat(connectionId, chat.device_id, chat.jid),
    });
    void queryClient.invalidateQueries({
      queryKey: ['unified-chat-notes', connectionId, chat.device_id, chat.jid],
    });
    void queryClient.invalidateQueries({
      queryKey: ['unified-chat-schedules', connectionId, chat.device_id, chat.jid],
    });
    void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
    void queryClient.invalidateQueries({queryKey: ['assignable-agents', connectionId, chat.device_id]});
  }, [chat.device_id, chat.jid, connectionId, queryClient]);

  const applyLifecycleMutationResult = useCallback(
    (data: {assignment: ChatAssignmentInfo; event?: ChatLifecycleEvent}) => {
      if (data.assignment.status === 'open') {
        resetScroll();
      }
      queryClient.setQueryData<ChatLifecycleResponse>(
        chatLifecycleQueryKeys.chat(connectionId, chat.device_id, chat.jid),
        (prev) => {
          const prevEvents = prev?.events ?? [];
          const nextEvents =
            data.event && !prevEvents.some((ev) => ev.id === data.event!.id)
              ? [...prevEvents, data.event]
              : prevEvents;
          return {
            assignment: data.assignment,
            events: nextEvents,
          };
        },
      );
      invalidateLifecycleScope();
      if (data.assignment.status === 'open') {
        scheduleScrollToBottom();
      }
    },
    [chat.device_id, chat.jid, connectionId, invalidateLifecycleScope, queryClient, resetScroll, scheduleScrollToBottom],
  );

  const claimMutation = useMutation({
    mutationFn: () => claimUnifiedChat(chat.device_id, chat.jid, displayName),
    onSuccess: (data) => {
      toastWithView(t.chats.claimedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      applyLifecycleMutationResult(data);
    },
    onError: (err) => {
      toast.error(toApiError(err).message);
      invalidateLifecycleScope();
    },
  });

  const releaseMutation = useMutation({
    mutationFn: () => releaseUnifiedChat(chat.device_id, chat.jid, {cached_title: displayName}),
    onSuccess: (data) => {
      toastWithView(t.chats.unassignedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      applyLifecycleMutationResult(data);
    },
    onError: (err) => {
      toast.error(toApiError(err).message);
      invalidateLifecycleScope();
    },
  });

  const closeMutation = useMutation({
    mutationFn: () => closeUnifiedChat(chat.device_id, chat.jid, {cached_title: displayName}),
    onSuccess: (data) => {
      if (data.rating_prompt === 'failed')
        toastWithView(t.chats.ratingPromptFailed, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
          kind: 'warning',
        });
      else toastWithView(t.chats.closedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      applyLifecycleMutationResult(data);
    },
    onError: (err) => {
      toast.error(toApiError(err).message);
      invalidateLifecycleScope();
    },
  });

  const reopenMutation = useMutation({
    mutationFn: (assignToSelf?: boolean) =>
      reopenUnifiedChat(chat.device_id, chat.jid, {
        assign_to_self: assignToSelf,
        cached_title: displayName,
      }),
    onSuccess: (data) => {
      toastWithView(t.chats.reopenedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      applyLifecycleMutationResult(data);
    },
    onError: (err) => {
      toast.error(toApiError(err).message);
      invalidateLifecycleScope();
    },
  });

  const unblockMutation = useMutation({
    mutationFn: () => blockUnifiedChat(chat.device_id, chat.jid, false),
    onSuccess: () => {
      toastWithView(t.chats.unblockedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      invalidateLifecycleScope();
    },
    onError: (err) => {
      toast.error(toApiError(err).message);
    },
  });

  const isLifecyclePending =
    claimMutation.isPending ||
    releaseMutation.isPending ||
    closeMutation.isPending ||
    reopenMutation.isPending ||
    unblockMutation.isPending;
  return {
    invalidateLifecycleScope,
    claimMutation,
    releaseMutation,
    closeMutation,
    reopenMutation,
    unblockMutation,
    isLifecyclePending,
  };
}
