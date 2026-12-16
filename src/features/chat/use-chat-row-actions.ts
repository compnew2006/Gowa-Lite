import {useCallback, useMemo, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  archiveUnifiedChat,
  blockUnifiedChat,
  clearUnifiedChat,
  deleteUnifiedChat,
  favouriteUnifiedChat,
  muteUnifiedChat,
  pinUnifiedChat,
  setUnifiedChatUnread,
} from '@/api/client';
import type {UnifiedChat} from '@/api/types';
import {ChatRowMenuAction} from '@/features/chat/chat-row-menu';
import {messageQueryKeys} from '@/features/chat/message-query-keys';
import {chatUniqueKey} from '@/features/chat/selected-chat';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildConversationDeepLink} from '@/lib/deep-links';

/**
 * Row menu + confirm-dialog + list-assign state and actions of ChatList.
 * Moved verbatim out of chat-list.tsx; no behaviour change.
 */
export function useChatRowActions({
  chats,
  onChatCleared,
  onChatDeleted,
}: {
  chats: UnifiedChat[];
  onChatCleared?: (chat: UnifiedChat) => void;
  onChatDeleted?: (chat: UnifiedChat) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const {t} = useI18n();
  const [menuState, setMenuState] = useState<{
    chat: UnifiedChat;
    anchor: {x: number; y: number};
  } | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    kind: 'block' | 'unblock' | 'clear' | 'delete';
    chat: UnifiedChat;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [listAssignChat, setListAssignChat] = useState<UnifiedChat | null>(null);

  const activeListAssignChat = useMemo(() => {
    if (!listAssignChat) return null;
    const key = chatUniqueKey(listAssignChat);
    return chats.find((c) => chatUniqueKey(c) === key) ?? listAssignChat;
  }, [chats, listAssignChat]);

  const invalidateChats = useCallback(() => {
    void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
  }, [queryClient]);

  const handleOpenMenu = useCallback((chat: UnifiedChat, anchor: {x: number; y: number}) => {
    setMenuState({chat, anchor});
  }, []);

  const handleMenuAction = useCallback(
    async (chat: UnifiedChat, action: ChatRowMenuAction) => {
      try {
        switch (action.type) {
          case 'archive': {
            await archiveUnifiedChat(chat.device_id, chat.jid, action.archived);
            toastWithView(action.archived ? t.chats.archivedToast : t.chats.unarchivedToast, {
              label: t.scheduled.viewAction,
              to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
              navigate,
            });
            invalidateChats();
            break;
          }
          case 'pin': {
            await pinUnifiedChat(chat.device_id, chat.jid, action.pinned);
            toastWithView(action.pinned ? t.chats.pinnedToast : t.chats.unpinnedToast, {
              label: t.scheduled.viewAction,
              to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
              navigate,
            });
            invalidateChats();
            break;
          }
          case 'mute': {
            await muteUnifiedChat(chat.device_id, chat.jid, action.duration);
            toastWithView(action.duration === 'unmute' ? t.chats.unmutedToast : t.chats.mutedToast, {
              label: t.scheduled.viewAction,
              to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
              navigate,
            });
            invalidateChats();
            break;
          }
          case 'unread': {
            await setUnifiedChatUnread(chat.device_id, chat.jid, action.unread);
            toastWithView(action.unread ? t.chats.markedUnreadToast : t.chats.markedReadToast, {
              label: t.scheduled.viewAction,
              to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
              navigate,
            });
            invalidateChats();
            break;
          }
          case 'favourite': {
            await favouriteUnifiedChat(chat.device_id, chat.jid, action.favourite);
            toastWithView(action.favourite ? t.chats.favouriteAddedToast : t.chats.favouriteRemovedToast, {
              label: t.scheduled.viewAction,
              to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
              navigate,
            });
            invalidateChats();
            break;
          }
          case 'add_to_list': {
            setListAssignChat(chat);
            break;
          }
          case 'block': {
            setConfirmAction({kind: action.blocked ? 'block' : 'unblock', chat});
            break;
          }
          case 'clear': {
            setConfirmAction({kind: 'clear', chat});
            break;
          }
          case 'delete': {
            setConfirmAction({kind: 'delete', chat});
            break;
          }
        }
      } catch (err) {
        toast.error(toApiError(err).message);
      }
    },
    [invalidateChats, navigate, t.chats],
  );

  const handleRunConfirmedAction = useCallback(async () => {
    if (!confirmAction || confirmBusy) return;
    setConfirmBusy(true);
    try {
      const {kind, chat} = confirmAction;
      if (kind === 'block' || kind === 'unblock') {
        const blocked = kind === 'block';
        await blockUnifiedChat(chat.device_id, chat.jid, blocked);
        toastWithView(blocked ? t.chats.blockedToast : t.chats.unblockedToast, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
        });
        invalidateChats();
      } else if (kind === 'clear') {
        await clearUnifiedChat(chat.device_id, chat.jid);
        toastWithView(t.chats.clearedToast, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
        });
        void queryClient.invalidateQueries({
          queryKey: messageQueryKeys.chat(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid),
        });
        invalidateChats();
        onChatCleared?.(chat);
      } else if (kind === 'delete') {
        const del = await deleteUnifiedChat(chat.device_id, chat.jid);
        toastWithView(
          del.whatsapp_state === 'unconfirmed' ? t.chats.deletedUnconfirmedToast : t.chats.deletedToast,
          {
          label: t.scheduled.viewAction,
          to: '/chats',
          navigate,
        });
        void queryClient.removeQueries({
          queryKey: messageQueryKeys.chat(chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid),
        });
        invalidateChats();
        onChatDeleted?.(chat);
      }
      setConfirmAction(null);
    } catch (err) {
      toast.error(toApiError(err).message);
    } finally {
      setConfirmBusy(false);
    }
  }, [confirmAction, confirmBusy, invalidateChats, navigate, onChatCleared, onChatDeleted, queryClient, t.chats]);
  return {
    menuState,
    setMenuState,
    confirmAction,
    setConfirmAction,
    confirmBusy,
    listAssignChat,
    setListAssignChat,
    activeListAssignChat,
    handleOpenMenu,
    handleMenuAction,
    handleRunConfirmedAction,
  };
}
