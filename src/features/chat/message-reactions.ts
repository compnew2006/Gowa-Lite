import type {MessageInfo, ReactionInfo} from '@/api/types';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import type {QueryClient} from '@tanstack/react-query';
import {senderDisplayName} from '@/features/chat/display-name';
import type {WsRevokeTarget} from '@/lib/events';
import {toWhatsAppJid} from '@/lib/phone';
import {messageQueryKeys} from '@/features/chat/message-query-keys';

export const QUICK_REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

export interface GroupedReaction {
  emoji: string;
  count: number;
  hasMe: boolean;
  senders: string[];
}

export function sortMessagesChronologically(messages: MessageInfo[]): MessageInfo[] {
  return [...messages].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );
}

export function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function repliedToId(message: MessageInfo): string | undefined {
  if (!message.context_metadata) return undefined;
  try {
    const parsed = JSON.parse(message.context_metadata) as {replied_to_id?: string};
    return parsed.replied_to_id || undefined;
  } catch {
    return undefined;
  }
}

export function groupReactions(reactions: ReactionInfo[]): GroupedReaction[] {
  const map = new Map<string, GroupedReaction>();
  for (const reaction of reactions) {
    if (!reaction.emoji) continue;
    const senderLabel = senderDisplayName(reaction);
    const existing = map.get(reaction.emoji);
    if (existing) {
      existing.count += 1;
      if (reaction.is_from_me) existing.hasMe = true;
      if (senderLabel && !existing.senders.includes(senderLabel)) {
        existing.senders.push(senderLabel);
      }
    } else {
      map.set(reaction.emoji, {
        emoji: reaction.emoji,
        count: 1,
        hasMe: Boolean(reaction.is_from_me),
        senders: senderLabel ? [senderLabel] : [],
      });
    }
  }
  return Array.from(map.values());
}

export function applyMessageReaction(
  reactions: ReactionInfo[] | undefined,
  change: ReactionInfo,
): ReactionInfo[] {
  const sender = toWhatsAppJid(change.sender_jid) || change.sender_jid;
  const filtered = (reactions ?? []).filter((reaction) =>
    change.is_from_me
      ? !reaction.is_from_me
      : reaction.is_from_me || (toWhatsAppJid(reaction.sender_jid) || reaction.sender_jid) !== sender,
  );
  if (change.emoji) filtered.push(change);
  return filtered;
}

export interface InfiniteMessagePagesShape<TPage extends {data: MessageInfo[]} = {data: MessageInfo[]}> {
  pages: TPage[];
  pageParams: unknown[];
}

export function updateMessageReactions<TPage extends {data: MessageInfo[]; content_redacted?: boolean}>(
  oldData: InfiniteMessagePagesShape<TPage> | undefined,
  messageId: string,
  update: (reactions: ReactionInfo[] | undefined) => ReactionInfo[] | undefined,
): InfiniteMessagePagesShape<TPage> | undefined {
  if (!oldData) return oldData;
  let changed = false;
  const pages = oldData.pages.map((page) => {
    if (page.content_redacted) return page;
    const index = page.data.findIndex((message) => message.id === messageId && !message.is_revoked);
    if (index < 0) return page;
    const message = page.data[index];
    const reactions = update(message.reactions);
    if (reactions === message.reactions) return page;
    changed = true;
    const data = [...page.data];
    data[index] = {...message, reactions};
    return {...page, data};
  });
  return changed ? {...oldData, pages} : oldData;
}

export function applyRevokeToMessagePages<
  TPage extends {data: MessageInfo[]; content_redacted?: boolean},
>(
  oldData: InfiniteMessagePagesShape<TPage> | undefined,
  revoke: {
    messageId: string;
    revokedBy?: string;
    revokedAt?: string;
    chatJid?: string;
    deleteForEveryone?: boolean;
  },
): InfiniteMessagePagesShape<TPage> | undefined {
  if (!oldData || !Array.isArray(oldData.pages) || !revoke.messageId) {
    return oldData;
  }

  let changedAnyPage = false;
  const nextPages = oldData.pages.map((page) => {
    if (!Array.isArray(page.data)) return page;
    let changedPage = false;
    const nextMessages = page.data.map((msg) => {
      if (msg.id !== revoke.messageId) return msg;
      const nextRevokedAt = msg.revoked_at || revoke.revokedAt || new Date().toISOString();
      const nextRevokedBy = msg.revoked_by || revoke.revokedBy;
      if (msg.is_revoked && msg.revoked_at === nextRevokedAt && msg.revoked_by === nextRevokedBy) {
        return msg;
      }
      changedPage = true;
      changedAnyPage = true;
      return {
        ...msg,
        is_revoked: true,
        revoked_at: nextRevokedAt,
        ...(nextRevokedBy ? {revoked_by: nextRevokedBy} : {}),
      };
    });
    return changedPage ? {...page, data: nextMessages} : page;
  });

  if (changedAnyPage) return {...oldData, pages: nextPages};

  // Live placeholder: a delete-for-everyone of a message this client
  // never loaded (unknown to the cache) still shows immediately as an
  // empty deleted bubble — no invented content — mirroring the
  // server's retained placeholder row. Only for an explicit
  // delete-for-everyone with a known chat, only into the first
  // (newest) page, and never into a content-redacted page (the
  // caller restricts this to unfiltered histories; search/media
  // pages must not gain a row they never matched).
  const firstPage = oldData.pages[0];
  if (oldData.pages.some((page) => page.data?.some((msg) => msg.id === revoke.messageId))) {
    return oldData;
  }
  if (
    !revoke.deleteForEveryone ||
    !revoke.chatJid ||
    !firstPage ||
    !Array.isArray(firstPage.data) ||
    firstPage.content_redacted
  ) {
    return oldData;
  }
  const revokedAt = revoke.revokedAt || new Date().toISOString();
  const placeholder: MessageInfo = {
    id: revoke.messageId,
    chat_jid: revoke.chatJid,
    sender_jid: revoke.revokedBy ?? '',
    content: '',
    timestamp: revokedAt,
    is_from_me: false,
    media_type: '',
    filename: '',
    url: '',
    file_length: 0,
    is_revoked: true,
    revoked_at: revokedAt,
    ...(revoke.revokedBy ? {revoked_by: revoke.revokedBy} : {}),
  };
  const nextFirstPage = {...firstPage, data: [...firstPage.data, placeholder]};
  return {...oldData, pages: [nextFirstPage, ...oldData.pages.slice(1)]};
}

export function patchRevokedMessage(client: QueryClient, revoke: WsRevokeTarget): void {
  if (!revoke.deviceId || !revoke.chatJid) return;
  const chatJid = toWhatsAppJid(revoke.chatJid) || revoke.chatJid;
  const filters = {
    queryKey: messageQueryKeys.device(revoke.connectionId ?? TRANSITIONAL_CONNECTION_ID, revoke.deviceId),
    predicate: ({queryKey: [, , , rawJid]}: {queryKey: readonly unknown[]}) =>
      typeof rawJid === 'string' && (toWhatsAppJid(rawJid) || rawJid) === chatJid,
  };
  // Marking a loaded message revoked is safe in every history shape.
  client.setQueriesData<InfiniteMessagePagesShape>(filters, (data) =>
    applyRevokeToMessagePages(data, {...revoke, deleteForEveryone: false}),
  );
  // The unknown-message placeholder goes only into unfiltered,
  // non-redacted histories: a search/media page must not gain a row
  // it never matched, and a redacted page must not gain content rows.
  if (!revoke.deleteForEveryone) return;
  client.setQueriesData<InfiniteMessagePagesShape>({
    ...filters,
    predicate: (query) => {
      if (!filters.predicate(query)) return false;
      const [, , , , search, mediaOnly] = query.queryKey;
      if (typeof search === 'string' && search !== '') return false;
      if (mediaOnly === true) return false;
      const data = query.state.data as
        | InfiniteMessagePagesShape<{data: MessageInfo[]; content_redacted?: boolean}>
        | undefined;
      return Boolean(data?.pages[0] && !data.pages[0].content_redacted);
    },
  }, (data) => applyRevokeToMessagePages(data, revoke));
}

export function upsertIncomingMessageInPages<
  TPage extends {data: MessageInfo[]; content_redacted?: boolean},
>(
  oldData: InfiniteMessagePagesShape<TPage> | undefined,
  incoming: MessageInfo,
): InfiniteMessagePagesShape<TPage> | undefined {
  if (!oldData || !Array.isArray(oldData.pages) || oldData.pages.length === 0) {
    return oldData;
  }
  const firstPage = oldData.pages[0];
  if (!firstPage || !Array.isArray(firstPage.data) || firstPage.content_redacted) {
    return oldData;
  }

  for (let pageIndex = 0; pageIndex < oldData.pages.length; pageIndex += 1) {
    const page = oldData.pages[pageIndex];
    if (!page || !Array.isArray(page.data) || page.content_redacted) continue;
    const existingIndex = page.data.findIndex((msg) => msg.id === incoming.id);
    if (existingIndex >= 0) {
      const existing = page.data[existingIndex];
      const merged: MessageInfo = {
        ...existing,
        ...incoming,
        reactions: incoming.reactions ?? existing.reactions,
      };
      if (
        existing.content === merged.content &&
        existing.media_type === merged.media_type &&
        existing.timestamp === merged.timestamp &&
        existing.is_from_me === merged.is_from_me
      ) {
        return oldData;
      }
      const nextData = [...page.data];
      nextData[existingIndex] = merged;
      const nextPages = [...oldData.pages];
      nextPages[pageIndex] = {...page, data: nextData};
      return {...oldData, pages: nextPages};
    }
  }

  const nextFirstPage = {
    ...firstPage,
    data: [...firstPage.data, incoming],
  };
  const nextPages = [...oldData.pages];
  nextPages[0] = nextFirstPage;
  return {...oldData, pages: nextPages};
}
