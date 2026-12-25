import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {Loader2, Paperclip} from 'lucide-react';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  getChatLifecycle,
  getAgentNameSettings,
  getInboxPolicy,
  listUnifiedChatNotes,
  listUnifiedChatSchedules,
} from '@/api/client';
import type {ChatRedactionReason, MessageInfo, UnifiedChat} from '@/api/types';
import {RevokeMessageDialog} from '@/features/chat/revoke-message-dialog';
import type {ContextDrawerTab} from '@/features/chat/chat-context-drawer';
import {chatDisplayName} from '@/features/chat/display-name';
import {MediaSelectionBar} from '@/features/chat/media-selection-bar';
import {MessageComposer} from '@/features/chat/message-composer';
import {
  composerDraftKey,
  composerDraftsPersisted,
  getComposerDraft,
  setComposerDraft,
} from '@/features/chat/composer-drafts';
import {buildScheduledTimelineEntries} from '@/features/chat/scheduled-timeline';
import {useChatScheduleActions} from '@/features/chat/use-chat-schedule-actions';
import {repliedToId} from '@/features/chat/message-reactions';
import {MessageViewHeader} from '@/features/chat/message-view-header';
import {MessageEmptyState, MessageRedactedState} from '@/features/chat/message-view-states';
import {MessageTimelineList} from '@/features/chat/message-timeline-list';
import {buildTimelineItems} from '@/features/chat/message-timeline';
import {useChatComposerLock} from '@/features/chat/use-chat-composer-lock';
import {useChatLifecycleActions} from '@/features/chat/use-chat-lifecycle-actions';
import {useMessageViewDragDrop} from '@/features/chat/use-message-view-drag-drop';
import {useCannedResponses} from '@/features/chat/canned-responses-picker';
import {useChatPresence} from '@/features/chat/use-chat-presence';
import {chatLifecycleQueryKeys} from '@/features/chat/message-query-keys';
import {invalidateMessageHistory} from '@/features/chat/message-history-query';
import type {OtherAccountRef} from '@/features/chat/other-accounts';
import {useMessageTimelineScroll} from '@/features/chat/use-message-timeline-scroll';

const AssignChatDialog = lazy(() =>
  import('@/features/chat/assign-chat-dialog').then((m) => ({default: m.AssignChatDialog})),
);
const ChatContextDrawer = lazy(() =>
  import('@/features/chat/chat-context-drawer').then((m) => ({default: m.ChatContextDrawer})),
);
const ForwardMessageDialog = lazy(() =>
  import('@/features/chat/forward-message-dialog').then((m) => ({default: m.ForwardMessageDialog})),
);
const ScheduleMessageDialog = lazy(() =>
  import('@/features/chat/schedule-dialog').then((m) => ({default: m.ScheduleMessageDialog})),
);
import {useChatReadSync} from '@/features/chat/use-chat-read-sync';
import {useMediaBatch} from '@/features/chat/use-media-batch';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {isDownloadableMedia} from '@/lib/media-download';
import {useMessageActions} from '@/features/chat/use-message-actions';
import {useRecordingPresence} from '@/features/chat/use-recording-presence';
import {useMessageHistory} from '@/features/chat/use-message-history';
import {hasUserAnyPermission, hasUserPermission, useAuthStore} from '@/stores/auth';

export function MessageView({
  chat,
  openNonce = 0,
  onBack,
  alwaysShowBack = false,
  embeddedInGroup = false,
  otherAccounts = [],
  onSwitchAccount,
}: {
  chat: UnifiedChat;
  openNonce?: number;
  onBack?: () => void;
  alwaysShowBack?: boolean;
  embeddedInGroup?: boolean;
  otherAccounts?: OtherAccountRef[];
  onSwitchAccount?: (deviceId: string, jid: string, connectionId?: string) => void;
}) {  const {lang, t} = useI18n();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canWriteChats = hasUserPermission(user, 'chats:write');
  const canRevokeOwnChats = hasUserAnyPermission(user, ['chats:revoke_own', 'chats:revoke']);
  const canAssignChats = hasUserPermission(user, 'chats:assign');
  const canCloseChats = hasUserPermission(user, 'chats:close');
  const canViewAllChats = hasUserPermission(user, 'chats:view_all');
  const canReadNotes = hasUserPermission(user, 'notes:read');
  const canReadSchedules = hasUserPermission(user, 'schedules:read');
  // A2: global canned responses for the composer. Fetched once per chat view
  // (shared query key with the Settings form) — only when the agent can
  // write, so read-only viewers never fire the request.
  const cannedResponsesQuery = useCannedResponses({enabled: canWriteChats});

  // P2-1 presence (warning only, decision 7): announce viewing while this
  // chat is open; the header badges the other viewers. Announced even when
  // content is redacted — a pending chat is exactly where two agents
  // collide — and never gates claim or send.
  const presenceViewers = useChatPresence({
    deviceId: chat.device_id,
    chatJid: chat.jid,
    connectionId: chat.connection_id,
  });
  const canWriteSchedules = hasUserPermission(user, 'schedules:write');
  const canManageSchedules = hasUserPermission(user, 'schedules:manage');
  const composerInputRef = useRef<HTMLTextAreaElement>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [mediaOnly, setMediaOnly] = useState(false);
  // F-20: the draft belongs to the chat, not the view — switching
  // chats restores each chat's own unsent text instead of wiping it.
  const draftKey = composerDraftKey(chat.connection_id, chat.device_id, chat.jid);
  const [draft, setDraft] = useState(() => getComposerDraft(draftKey));
  const updateDraft = useCallback(
    (value: string) => {
      setComposerDraft(draftKey, value);
      setDraft(value);
    },
    [draftKey],
  );
  // The chat a send was started in: its draft is the one cleared on
  // success, even if the agent switched chats while it was in flight.
  const sendingDraftKeyRef = useRef<string | null>(null);
  const [attachment, setAttachment] = useState<File | null>(null);
  const [replyingTo, setReplyingTo] = useState<MessageInfo | null>(null);
  const [reactionPickerMessageId, setReactionPickerMessageId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<ContextDrawerTab | null>(null);
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [revokingMessage, setRevokingMessage] = useState<MessageInfo | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<MessageInfo | null>(null);
  // One-message agent-signature skip (customer mode only). Reset
  // on chat switch and on a CONFIRMED send; kept after `unknown`
  // so a repress replays the identical press (same idempotency
  // scope), never a second send.
  const [skipAgentSignature, setSkipAgentSignature] = useState(false);
  // Circular video note for the staged video attachment. Reset on
  // chat switch, attachment change/removal (composer effect), and
  // a confirmed send.
  const [videoNote, setVideoNote] = useState(false);

  useEffect(() => {
    setSearchOpen(false);
    setSearch('');
    setMediaOnly(false);
    setDraft(getComposerDraft(composerDraftKey(chat.connection_id, chat.device_id, chat.jid)));
    setAttachment(null);
    resetDragState();
    setReplyingTo(null);
    setReactionPickerMessageId(null);
    setScheduleDialogOpen(false);
    setAssignDialogOpen(false);
    setRevokingMessage(null);
    setForwardingMessage(null);
    setSkipAgentSignature(false);
    setVideoNote(false);
  }, [chat.connection_id, chat.device_id, chat.jid]);

  const lowerJid = chat.jid.toLowerCase();
  const isLifecycleSupported =
    !lowerJid.endsWith('@newsletter') &&
    !lowerJid.endsWith('@g.us') &&
    lowerJid !== 'status@broadcast';

  // Task 0.2 (U1): lifecycle/notes/schedules keys are stamped with
  // the chat's real connection id — never the transitional ''. Legacy
  // chats without a connection id keep '' as their key.
  const connectionId = chat.connection_id ?? TRANSITIONAL_CONNECTION_ID;

  const lifecycleQuery = useQuery({
    queryKey: chatLifecycleQueryKeys.chat(connectionId, chat.device_id, chat.jid),
    queryFn: () => getChatLifecycle(chat.device_id, chat.jid),
    enabled: isLifecycleSupported,
  });

  const policyQuery = useQuery({
    queryKey: ['inbox-policy'],
    queryFn: getInboxPolicy,
    enabled: isLifecycleSupported,
    staleTime: 30_000,
  });

  // Agent-name policy + own display name for the composer preview
  // and the bubble label gate; same query key as the settings
  // card, so saving there refreshes both at once (the save also
  // invalidates cached histories). Readable by any chat reader
  // (server gate).
  const agentNameQuery = useQuery({
    queryKey: ['agent-name-settings'],
    queryFn: getAgentNameSettings,
    enabled: canWriteChats,
    staleTime: 30_000,
  });

  const effectiveLifecycle = isLifecycleSupported
    ? (lifecycleQuery.data?.assignment ?? chat.lifecycle)
    : undefined;

  const redactionReasonFromLifecycle: ChatRedactionReason | undefined =
    isLifecycleSupported && effectiveLifecycle && !canViewAllChats
      ? effectiveLifecycle.status === 'closed'
        ? 'closed'
        : effectiveLifecycle.status === 'open'
          ? effectiveLifecycle.assigned_user_id !== null &&
            user?.id !== undefined &&
            effectiveLifecycle.assigned_user_id !== user.id
            ? 'assigned_other'
            : undefined
          : 'pending'
      : undefined;

  const {
    query, firstPage, messages, isDeviceReady, normalizedSearch, redactionReason,
    isContentRedacted, historyMutation, emptyHistoryStatus, emptyHistoryError,
  } = useMessageHistory({chat, openNonce, search, mediaOnly, redactionReasonFromLifecycle});
  useChatReadSync(chat, isContentRedacted);

  useEffect(() => {
    if (isContentRedacted) {
      setSearchOpen(false);
      setSearch('');
      setMediaOnly(false);
      setDrawerTab(null);
      setForwardingMessage(null);
      setRevokingMessage(null);
      setReplyingTo(null);
    }
  }, [isContentRedacted]);

  const notesQuery = useQuery({
    queryKey: ['unified-chat-notes', connectionId, chat.device_id, chat.jid],
    queryFn: () => listUnifiedChatNotes(chat.device_id, chat.jid),
    enabled: canReadNotes && !isContentRedacted && (Boolean(firstPage) || drawerTab === 'notes'),
  });

  const schedulesQuery = useQuery({
    queryKey: ['unified-chat-schedules', connectionId, chat.device_id, chat.jid],
    queryFn: () => listUnifiedChatSchedules(chat.device_id, chat.jid),
    enabled: canReadSchedules && !isContentRedacted && (Boolean(firstPage) || drawerTab === 'scheduled'),
  });

  const notesCount = notesQuery.data?.notes?.length ?? 0;
  const activeScheduledCount = useMemo(
    () =>
      (schedulesQuery.data?.data ?? []).filter(
        (item) => item.status === 'active' || item.status === 'running' || item.status === 'paused',
      ).length,
    [schedulesQuery.data?.data],
  );

  const downloadableMessages = useMemo(
    () => (isContentRedacted ? [] : messages.filter(isDownloadableMedia)),
    [isContentRedacted, messages],
  );

  const mediaBatch = useMediaBatch({
    deviceId: chat.device_id,
    connectionId: chat.connection_id,
    chatJid: chat.jid,
    downloadableMessages,
  });

  const messagesById = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const total = firstPage?.pagination.total ?? 0;
  const resolvedChat = firstPage?.chat_info?.jid === chat.jid ? firstPage.chat_info : chat;
  const displayName = chatDisplayName(resolvedChat, t.chats.unknownContact);
  const {hasNextPage, isFetchingNextPage, fetchNextPage} = query;

  const lifecycleEvents = useMemo(() => {
    if (!isLifecycleSupported || isContentRedacted || normalizedSearch || mediaOnly) return [];
    return lifecycleQuery.data?.events ?? [];
  }, [isContentRedacted, isLifecycleSupported, lifecycleQuery.data?.events, mediaOnly, normalizedSearch]);

  // Scheduled sends for this chat, merged into the timeline like lifecycle
  // events: an active/paused/running schedule shows as a "scheduled"
  // bubble at its send time. When the gateway fires it, the sent message
  // arrives over WS and the schedules cache is invalidated (see
  // live-query-sync), so the bubble is replaced by the real message.
  const scheduledEntries = useMemo(() => {
    if (isContentRedacted || normalizedSearch || mediaOnly) return [];
    return buildScheduledTimelineEntries(schedulesQuery.data?.data ?? []);
  }, [isContentRedacted, mediaOnly, normalizedSearch, schedulesQuery.data?.data]);

  const scheduleActions = useChatScheduleActions(chat);

  const timelineItems = useMemo(
    () => buildTimelineItems(messages, lifecycleEvents, scheduledEntries),
    [lifecycleEvents, messages, scheduledEntries],
  );

  const {lockState, autoReopenHint} = useChatComposerLock({
    chat,
    effectiveLifecycle,
    isLifecycleSupported,
    policy: policyQuery.data,
    canCloseChats,
    canViewAllChats,
    userId: user?.id,
  });
  const isSendingBlocked = Boolean(lockState);

  // Recording presence (presence only, chats:write): stops on send,
  // chat switch, unmount, or losing write/device/lock — see hook.
  const recordingPresence = useRecordingPresence({
    deviceId: chat.device_id,
    chatJid: chat.jid,
    connectionId: chat.connection_id,
    enabled: canWriteChats && isDeviceReady && !isSendingBlocked && !isContentRedacted,
  });

  const {scrollRef, timelineContentRef, maybeLoadOlder, resetScroll, scheduleScrollToBottom, followLatest} =
    useMessageTimelineScroll({
      scope: JSON.stringify([chat.device_id, chat.jid, search, mediaOnly]),
      timelineRevision: timelineItems,
      itemCount: timelineItems.length,
      isContentRedacted,
      hasNextPage,
      isFetchingNextPage,
      fetchNextPage,
    });

  // Virtualized timeline: only the visible window (+ overscan) is in the DOM.
  // Bubbles are variable height, so rows are measured live; the existing
  // timeline scroll hook stays the single owner of scroll decisions
  // (fetch-older trigger, anchor preservation, stick-to-bottom).
  const {
    invalidateLifecycleScope,
    claimMutation,
    releaseMutation,
    closeMutation,
    reopenMutation,
    unblockMutation,
    isLifecyclePending,
  } = useChatLifecycleActions({chat, displayName, resetScroll, scheduleScrollToBottom});

  const {sendMutation, sendMediaMutation, sendText, sendMedia, handleReact, revokeMutation} = useMessageActions({
    chat,
    isDeviceReady,
    invalidateLifecycleScope,
    onSent: (hasAttachment, confirmed) => {
      if (hasAttachment) setAttachment(null);
      if (confirmed) {
        setSkipAgentSignature(false);
        setVideoNote(false);
      }
      if (sendingDraftKeyRef.current && sendingDraftKeyRef.current !== draftKey) {
        setComposerDraft(sendingDraftKeyRef.current, '');
      } else {
        updateDraft('');
      }
      sendingDraftKeyRef.current = null;
      setReplyingTo(null);
      // Task 0.2 (U1): a successful send invalidates the history, so
      // the sent message shows up instead of only clearing the draft.
      invalidateMessageHistory(queryClient, connectionId, chat.device_id, chat.jid);
      followLatest();
    },
    onRevoked: () => setRevokingMessage(null),
  });

  const isAnySending = sendMutation.isPending || sendMediaMutation.isPending;

  const handleSend = (event: FormEvent) => {
    event.preventDefault();
    if (!canWriteChats || !isDeviceReady || isAnySending || isSendingBlocked) return;
    const trimmed = draft.trim();
    sendingDraftKeyRef.current = draftKey;
    // Sending ends the recording presence, whatever goes out.
    recordingPresence.stop();
    if (attachment) {
      // Review fix 1 — sendMedia mints one idempotency key per press.
      const asNote = videoNote && attachment.type.startsWith('video/');
      sendMedia(
        attachment,
        asNote ? undefined : trimmed || undefined,
        skipAgentSignature,
        asNote,
      );
      return;
    }
    if (!trimmed) return;
    sendText(trimmed, replyingTo?.id, skipAgentSignature);
  };

  const {isDragOver, resetDragState, handleDragEnter, handleDragOver, handleDragLeave, handleDrop} =
    useMessageViewDragDrop({
      canWriteChats,
      isDeviceReady,
      isSendingBlocked,
      isAnySending,
      composerInputRef,
      onAttachment: setAttachment,
    });

  const handleReply = useCallback((message: MessageInfo) => {
    setReplyingTo(message);
    setReactionPickerMessageId(null);
    window.setTimeout(() => composerInputRef.current?.focus(), 0);
  }, []);

  const handleToggleReactionPicker = useCallback((id: string) => {
    setReactionPickerMessageId((prev) => (prev === id ? null : id));
  }, []);

  const handleCloseReactionPicker = useCallback(() => {
    setReactionPickerMessageId(null);
  }, []);

  const handleForwardRequest = useCallback((msg: MessageInfo) => {
    setReactionPickerMessageId(null);
    setForwardingMessage(msg);
  }, []);

  const handleRevokeRequest = useCallback((msg: MessageInfo) => {
    setReactionPickerMessageId(null);
    setRevokingMessage(msg);
  }, []);
  const replyTarget = (message: MessageInfo) => {
    const id = repliedToId(message);
    return id === undefined ? undefined : (messagesById.get(id) ?? null);
  };
  return (
    <div className="relative flex h-full min-h-0 w-full bg-chat-canvas">
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {isDragOver && (
          <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-card/90 text-sm font-medium text-primary shadow-md backdrop-blur-[2px]">
            <Paperclip className="size-7" />
            <span>{t.chats.dropMediaHint}</span>
          </div>
        )}
        <MessageViewHeader
          chat={chat}
          displayName={displayName}
          total={total}
          isDeviceReady={isDeviceReady}
          alwaysShowBack={alwaysShowBack}
          embeddedInGroup={embeddedInGroup}
          otherAccounts={otherAccounts}
          onSwitchAccount={onSwitchAccount}
          onBack={onBack}
          searchOpen={searchOpen}
          search={search}
          onSearchChange={setSearch}
          onToggleSearch={() => setSearchOpen((prev) => !prev)}
          onCloseSearch={() => {
            setSearch('');
            setSearchOpen(false);
          }}
          mediaOnly={mediaOnly}
          onToggleMediaOnly={() => setMediaOnly((prev) => !prev)}
          selectMode={mediaBatch.selectMode}
          selectedMediaCount={mediaBatch.selectedCount}
          onToggleSelectMode={() => {
            setReactionPickerMessageId(null);
            mediaBatch.toggleSelectMode();
          }}
          drawerTab={drawerTab}
          canReadNotes={canReadNotes}
          canReadSchedules={canReadSchedules}
          notesCount={notesCount}
          activeScheduledCount={activeScheduledCount}
          onToggleDrawerTab={(tab) => setDrawerTab((prev) => (prev === tab ? null : tab))}
          isHistoryPending={historyMutation.isPending}
          onFetchHistory={() => historyMutation.mutate()}
          lifecycle={effectiveLifecycle}
          currentUserId={user?.id}
          viewers={presenceViewers}
          canAssign={canAssignChats}
          canClose={canCloseChats}
          canViewAll={canViewAllChats}
          isContentRedacted={isContentRedacted}
          isLifecyclePending={isLifecyclePending}
          onClaim={() => claimMutation.mutate()}
          onOpenAssign={() => setAssignDialogOpen(true)}
          onRelease={() => releaseMutation.mutate()}
          onCloseChat={() => closeMutation.mutate()}
          onReopen={() => reopenMutation.mutate(!canViewAllChats && canAssignChats)}
        />

        <div
          ref={scrollRef}
          onScroll={maybeLoadOlder}
          className="wa-wallpaper relative min-h-0 flex-1 overflow-y-auto py-4 [overflow-anchor:none]"
        >
          {query.isLoading ? (
            <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>{t.chats.loadingMessages}</span>
            </div>          ) : isContentRedacted ? (
            <MessageRedactedState
              redactionReason={redactionReason}
              effectiveLifecycle={effectiveLifecycle}
              canCloseChats={canCloseChats}
              canAssignChats={canAssignChats}
              isLifecyclePending={isLifecyclePending}
              onReopen={() => reopenMutation.mutate(canAssignChats)}
            />
          ) : query.isError ? (
            <div className="p-8 text-center text-sm text-destructive">
              {toApiError(query.error).message}
            </div>
          ) : timelineItems.length === 0 ? (
            <MessageEmptyState
              emptyHistoryStatus={emptyHistoryStatus}
              emptyHistoryError={emptyHistoryError}
              normalizedSearch={normalizedSearch}
              mediaOnly={mediaOnly}
              isDeviceReady={isDeviceReady}
              historyPending={historyMutation.isPending}
              onFetchHistory={() => historyMutation.mutate()}
            />
          ) : (
            <>
              {isFetchingNextPage && (
                <div className="pointer-events-none sticky top-2 z-10 mx-auto flex h-0 w-full max-w-4xl justify-center overflow-visible px-4 sm:px-8 lg:px-14">
                  <div className="flex items-center gap-2 self-start rounded-full border border-border/70 bg-card/95 px-3 py-1 text-xs text-muted-foreground shadow-sm backdrop-blur-xs">
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>{t.chats.loadingOlderMessages}</span>
                  </div>
                </div>
              )}
              <MessageTimelineList
                timelineItems={timelineItems}
                scrollRef={scrollRef}
                timelineContentRef={timelineContentRef}
              lang={lang}
              deviceId={chat.device_id}
              connectionId={chat.connection_id}
              isDeviceReady={isDeviceReady}
              canWriteChats={canWriteChats}
              canRevokeOwnChats={canRevokeOwnChats}
              isSendingBlocked={isSendingBlocked}
              reactionPickerMessageId={reactionPickerMessageId}
              onToggleReactionPicker={handleToggleReactionPicker}
              onCloseReactionPicker={handleCloseReactionPicker}
              onReact={handleReact}
              onReply={handleReply}
              onForward={handleForwardRequest}
              onRevoke={handleRevokeRequest}
              replyTarget={replyTarget}
              mediaBatch={mediaBatch}
              scheduleActions={scheduleActions}
              canManageSchedules={canManageSchedules}
              showAgentName={
                agentNameQuery.data ? agentNameQuery.data.mode === 'internal' : undefined
              }
              />
            </>
          )}
        </div>

        {mediaBatch.selectMode && (
          <MediaSelectionBar
            selectedCount={mediaBatch.selectedCount}
            totalDownloadable={mediaBatch.totalDownloadable}
            estimatedBytes={mediaBatch.estimatedBytes}
            batchState={mediaBatch.batchState}
            onSelectAll={mediaBatch.selectAll}
            onClearSelection={mediaBatch.clearSelection}
            onDownloadSeparate={mediaBatch.downloadSeparate}
            onDownloadZip={mediaBatch.downloadZip}
            onRetryFailed={mediaBatch.retryFailed}
            onCancelBatch={mediaBatch.cancelBatch}
            onClose={mediaBatch.toggleSelectMode}
          />
        )}

        {draft.trim() !== '' && !composerDraftsPersisted() && (
          <p className="px-3 pb-1 text-xs text-muted-foreground" role="status">
            {lang === 'ar'
              ? 'المسودة محفوظة في هذه الجلسة فقط ولن تبقى بعد تحديث الصفحة (وضع التصفح الخاص أو التخزين ممتلئ).'
              : 'Draft is kept for this session only and will not survive a page reload (private mode or storage full).'}
          </p>
        )}
        <MessageComposer
          inputRef={composerInputRef}
          deviceDisplayName={chat.device_display_name}
          isDeviceReady={isDeviceReady}
          canWrite={canWriteChats}
          canSchedule={canWriteSchedules && !videoNote}
          lockState={lockState}
          autoReopenHint={autoReopenHint}
          canReopenFromComposer={canCloseChats}
          canUnblockFromComposer={canWriteChats}
          isLifecyclePending={isLifecyclePending}
          onReopenFromComposer={() => reopenMutation.mutate(canAssignChats)}
          onUnblockFromComposer={() => unblockMutation.mutate()}
          draft={draft}
          cannedResponses={cannedResponsesQuery.data ?? []}
          attachment={attachment}
          replyingTo={replyingTo}
          isSending={isAnySending}
          onDraftChange={updateDraft}
          onAttachmentChange={(file) => {
            // Cancelling the staged attachment also ends any
            // recording presence.
            if (!file) recordingPresence.stop();
            setAttachment(file);
          }}
          onCancelReply={() => {
            recordingPresence.stop();
            setReplyingTo(null);
          }}
          onOpenSchedule={() => setScheduleDialogOpen(true)}
          onSubmit={handleSend}
          agentNameSettings={agentNameQuery.data}
          skipAgentSignature={skipAgentSignature}
          onSkipAgentSignatureChange={setSkipAgentSignature}
          recordingPresence={recordingPresence.active}
          recordingPresencePending={recordingPresence.pending}
          onToggleRecordingPresence={
            canWriteChats ? () => void recordingPresence.toggle() : undefined
          }
          videoNote={videoNote}
          onVideoNoteChange={setVideoNote}
          allowVideoNote={
            lowerJid !== 'status@broadcast' && !lowerJid.endsWith('@newsletter')
          }
        />
      </div>

      {drawerTab &&
        !isContentRedacted &&
        ((drawerTab === 'notes' && canReadNotes) ||
          (drawerTab === 'scheduled' && canReadSchedules) ||
          drawerTab === 'contact') && (
          <Suspense fallback={null}>
            <ChatContextDrawer
              chat={chat}
              displayName={displayName}
              activeTab={drawerTab}
              lifecycle={effectiveLifecycle}
              currentUserId={user?.id}
              isContentRedacted={isContentRedacted}
              canReadNotes={canReadNotes}
              canReadSchedules={canReadSchedules}
              notesCount={notesCount}
              scheduledCount={activeScheduledCount}
              onTabChange={setDrawerTab}
              onClose={() => setDrawerTab(null)}
              onOpenCreateSchedule={() => setScheduleDialogOpen(true)}
            />
          </Suspense>
        )}

      <Suspense fallback={null}>
        {scheduleDialogOpen && (
          <ScheduleMessageDialog
            open={scheduleDialogOpen}
            onOpenChange={setScheduleDialogOpen}
            chat={chat}
            initialMessage={draft}
            initialAttachment={attachment}
            onScheduled={(submittedMessage, hadAttachment) => {
              if (draft.trim() === submittedMessage) {
                updateDraft('');
                setReplyingTo(null);
              }
              if (hadAttachment) {
                setAttachment(null);
              }
            }}
          />
        )}

        {forwardingMessage && !isContentRedacted && canWriteChats && (
          <ForwardMessageDialog
            open={Boolean(forwardingMessage)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setForwardingMessage(null);
            }}
            message={forwardingMessage}
            sourceDeviceId={chat.device_id}
            sourceChatJid={chat.jid}
          />
        )}

        {isLifecycleSupported && assignDialogOpen && (
          <AssignChatDialog
            open={assignDialogOpen}
            onOpenChange={setAssignDialogOpen}
            deviceId={chat.device_id}
            connectionId={chat.connection_id}
            chatJid={chat.jid}
            chatTitle={displayName}
            currentAssigneeId={effectiveLifecycle?.assigned_user_id ?? null}
            currentUserId={user?.id}
            canViewAll={canViewAllChats}
          />
        )}
      </Suspense>

      {revokingMessage && !isContentRedacted && canRevokeOwnChats && (
        <RevokeMessageDialog
          message={revokingMessage}
          isPending={revokeMutation.isPending}
          onClose={() => setRevokingMessage(null)}
          onConfirm={revokeMutation.mutate}
        />
      )}
    </div>
  );
}
