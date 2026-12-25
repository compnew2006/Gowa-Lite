import {useCallback, useRef} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useMutation, useQueryClient, type InfiniteData} from '@tanstack/react-query';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  revokeUnifiedMessage,
  sendUnifiedMediaMessage,
  sendUnifiedMessageReaction,
  sendUnifiedTextMessage,
} from '@/api/client';
import type {MessageInfo, UnifiedChat} from '@/api/types';

import type {MessagesPage} from '@/features/chat/message-history-query';
import {messageQueryKeys} from '@/features/chat/message-query-keys';
import {
  getPressKey,
  mediaPressScope,
  releasePressKey,
  textPressScope,
} from '@/features/chat/send-press-keys';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {applyMessageReaction, applyRevokeToMessagePages, updateMessageReactions} from '@/features/chat/message-reactions';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildConversationDeepLink} from '@/lib/deep-links';

export function useMessageActions({
  chat, isDeviceReady, invalidateLifecycleScope, onSent, onRevoked,
}: {
  chat: UnifiedChat;
  isDeviceReady: boolean;
  invalidateLifecycleScope: () => void;
  onSent: (hasAttachment: boolean, confirmed: boolean) => void;
  onRevoked: () => void;
}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const pendingReactions = useRef(new Set<string>());

  const handleSendError = (error: unknown) => {
    const apiErr = toApiError(error);
    // Review fix 1 — a 409 is not a failure to retry blindly: the same
    // press is already in flight (or its key collided) — tell the user
    // to wait instead of pressing send again. The toast links to the
    // conversation (P2-10: no bare success/warning toast in this file).
    if (
      apiErr.status === 409 ||
      apiErr.code === 'SEND_ALREADY_IN_PROGRESS' ||
      apiErr.code === 'IDEMPOTENCY_KEY_CONFLICT'
    ) {
      toastWithView(t.chats.sendAlreadyInProgress, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      return;
    }
    toast.error(apiErr.message);
    invalidateLifecycleScope();
    void queryClient.invalidateQueries({queryKey: ['inbox-policy']});
  };

  const sendMutation = useMutation({
    mutationFn: ({text, replyMessageId, idempotencyKey, skipAgentSignature}: {
      text: string;
      replyMessageId?: string;
      skipAgentSignature?: boolean;
      // Review fix 1 — the press's key, generated once per press by
      // sendText below (never here: a retry re-invokes this function
      // and must reuse the same key).
      idempotencyKey: string;
      // F-NEW-1 — the draft's scope, so onSuccess releases exactly
      // this press's retained key even if the chat changed meanwhile.
      scope: string;
    }) =>
      sendUnifiedTextMessage(chat.device_id, chat.jid, text, replyMessageId, {idempotencyKey, skipAgentSignature}),
    onSuccess: (result, variables) => {
      // Review fix 1 — 'unknown' is not success and not failure: the
      // timed-out send may or may not have gone out. Clear the draft
      // and refresh the history (so the user verifies in the chat),
      // but say so explicitly instead of a plain success — with a link
      // to the conversation (P2-10: no bare warning toast here).
      if (result?.status === 'unknown') {
        toastWithView(t.chats.sendStatusUnknown, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
        });
        // F-NEW-1 — keep the retained key: the manual repress of the
        // same draft must replay `unknown`, never send twice.
      } else {
        // A confirmed send releases the key, so sending the same text
        // again later is a new send, not a replay of this message_id.
        releasePressKey(variables.scope);
      }
      // confirmed=false on `unknown`: the caller keeps one-message
      // choices (agent-signature skip) so a repress replays the
      // exact same press instead of minting a new key.
      onSent(false, result?.status !== 'unknown');
      invalidateLifecycleScope();
    },
    onError: handleSendError,
  });

  const sendMediaMutation = useMutation({
    mutationFn: ({file, caption, idempotencyKey, skipAgentSignature, asNote}: {
      file: File;
      caption?: string;
      skipAgentSignature?: boolean;
      asNote?: boolean;
      // Review fix 1/3 — the press's key, generated once per press by
      // sendMedia below.
      idempotencyKey: string;
      // F-NEW-1 — the draft's scope, as for the text send.
      scope: string;
    }) =>
      sendUnifiedMediaMessage(chat.device_id, chat.jid, {file, caption, idempotencyKey, skipAgentSignature, asNote}),
    onSuccess: (result, variables) => {
      if (result?.status === 'unknown') {
        toastWithView(t.chats.sendStatusUnknown, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
        });
        // F-NEW-1 — keep the retained key (see the text send above).
      } else {
        releasePressKey(variables.scope);
      }
      onSent(true, result?.status !== 'unknown');
      invalidateLifecycleScope();
    },
    onError: handleSendError,
  });

  // F-NEW-1 — one UUID per send press, RETAINED per draft
  // (connection + device + chat + content): a manual repress of the
  // same draft after a timeout reuses the original key, so the server
  // replays the stored `unknown` instead of calling the gateway
  // again. A different draft mints a new key; a confirmed send
  // releases its key (in onSuccess), so the same text sent again
  // later is a genuinely new send.
  const sendText = useCallback(
    (text: string, replyMessageId?: string, skipAgentSignature?: boolean) => {
      const scope = textPressScope(
        chat.connection_id ?? '', chat.device_id, chat.jid, text, replyMessageId, skipAgentSignature,
      );
      sendMutation.mutate({
        text, replyMessageId, skipAgentSignature, idempotencyKey: getPressKey(scope), scope,
      });
    },
    [chat.connection_id, chat.device_id, chat.jid, sendMutation],
  );

  const sendMedia = useCallback(
    (file: File, caption?: string, skipAgentSignature?: boolean, asNote?: boolean) => {
      const scope = mediaPressScope(
        chat.connection_id ?? '', chat.device_id, chat.jid, file, caption, skipAgentSignature, asNote,
      );
      sendMediaMutation.mutate({
        file,
        // A video note never carries a caption.
        caption: asNote ? undefined : caption,
        skipAgentSignature,
        asNote,
        idempotencyKey: getPressKey(scope),
        scope,
      });
    },
    [chat.connection_id, chat.device_id, chat.jid, sendMediaMutation],
  );

  const reactionMutation = useMutation({
    mutationFn: ({deviceId, chatJid, messageId, emoji}: {
      deviceId: string;
      chatJid: string;
      messageId: string;
      emoji: string;
      pendingKey: string;
    }) => sendUnifiedMessageReaction(deviceId, chatJid, messageId, emoji),
    onMutate: async ({deviceId, chatJid, messageId, emoji}) => {
      // Review fix 5 — the optimistic reaction patches the real
      // connection's history (chat.connection_id), falling back to the
      // transitional id only when the chat carries none — the '' key
      // never matches a real history.
      const queryKey = messageQueryKeys.chat(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, deviceId, chatJid);
      await queryClient.cancelQueries({queryKey});
      const previous = queryClient.getQueriesData<InfiniteData<MessagesPage>>({queryKey});
      const optimistic = {emoji, sender_jid: deviceId, is_from_me: true, timestamp: new Date().toISOString()};
      queryClient.setQueriesData<InfiniteData<MessagesPage>>({queryKey}, (data) =>
        updateMessageReactions(data, messageId, (reactions) =>
          applyMessageReaction(reactions, optimistic),
        ),
      );
      return {previous, optimistic};
    },
    onError: (err, {messageId}, context) => {
      if (context) {
        const {optimistic, previous} = context;
        for (const [key, data] of previous) {
          const original = data?.pages.flatMap((page) => page.data)
            .find((message) => message.id === messageId)?.reactions?.find((reaction) => reaction.is_from_me);
          queryClient.setQueryData<InfiniteData<MessagesPage>>(key, (current) =>
            updateMessageReactions(current, messageId, (reactions) => {
              const own = reactions?.find((reaction) => reaction.is_from_me);
              if (own ? own.timestamp !== optimistic.timestamp : optimistic.emoji) return reactions;
              return applyMessageReaction(reactions, original ?? {...optimistic, emoji: ''});
            }),
          );
        }
      }
      toast.error(toApiError(err).message);
    },
    onSettled: (_data, _err, {pendingKey}) => {
      pendingReactions.current.delete(pendingKey);
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (messageId: string) => revokeUnifiedMessage(chat.device_id, chat.jid, messageId),
    onMutate: async (messageId) => {
      // Review fix 5 — same as the reaction above: the real connection's
      // history, with the transitional id only as a fallback.
      const queryKey = messageQueryKeys.chat(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid);
      await queryClient.cancelQueries({queryKey});
      const previous = queryClient.getQueriesData<InfiniteData<MessagesPage>>({queryKey});
      const revokedAt = new Date().toISOString();
      queryClient.setQueriesData<InfiniteData<MessagesPage>>({queryKey}, (data) =>
        applyRevokeToMessagePages(data, {messageId, revokedAt}),
      );
      return {previous, revokedAt};
    },
    onSuccess: () => {
      toastWithView(t.chats.revokedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      onRevoked();
    },
    onError: (err, messageId, context) => {
      for (const [key, previous] of context?.previous ?? []) {
        const original = previous?.pages.flatMap((page) => page.data).find((msg) => msg.id === messageId);
        if (!original || original.is_revoked) continue;
        queryClient.setQueryData<InfiniteData<MessagesPage>>(key, (current) => current && ({
          ...current,
          pages: current.pages.map((page) => page.content_redacted ? page : ({
            ...page,
            data: page.data.map((msg) =>
              msg.id === messageId && msg.revoked_at === context?.revokedAt && !msg.revoked_by
                ? {...msg, is_revoked: original.is_revoked, revoked_at: original.revoked_at}
                : msg,
            ),
          })),
        }));
      }
      toast.error(toApiError(err).message);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: messageQueryKeys.chat(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid),
      });
      void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
    },
  });

  const reactToMessage = reactionMutation.mutate;
  const handleReact = useCallback(
    (message: MessageInfo, emoji: string) => {
      if (!isDeviceReady) return;
      const pendingKey = JSON.stringify([chat.device_id, chat.jid, message.id]);
      if (pendingReactions.current.has(pendingKey)) return;
      pendingReactions.current.add(pendingKey);
      const myExisting = message.reactions?.find((r) => r.is_from_me && r.emoji === emoji);
      reactToMessage({
        deviceId: chat.device_id, chatJid: chat.jid, messageId: message.id,
        emoji: myExisting ? '' : emoji, pendingKey,
      });
    },
    [chat.device_id, chat.jid, isDeviceReady, reactToMessage],
  );

  return {sendMutation, sendMediaMutation, sendText, sendMedia, handleReact, revokeMutation};
}
