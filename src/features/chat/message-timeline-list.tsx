import {useCallback, useRef, type RefObject} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import type {LanguagePreference, MessageInfo} from '@/api/types';
import {LifecycleTimelineLine} from '@/features/chat/lifecycle-timeline-line';
import {MessageBubble} from '@/features/chat/message-bubble';
import {dayKey} from '@/features/chat/message-reactions';
import type {TimelineItem} from '@/features/chat/message-timeline';
import {ScheduledMessageBubble} from '@/features/chat/scheduled-message-bubble';
import {useChatScheduleActions} from '@/features/chat/use-chat-schedule-actions';
import {useMediaBatch} from '@/features/chat/use-media-batch';
import {minScheduleDateTimeLocal} from '@/features/schedules/schedule-utils';
import {formatDay} from '@/lib/format';

/**
 * The virtualized message timeline of MessageView (date separators,
 * lifecycle lines, scheduled bubbles, message bubbles). Moved verbatim
 * out of message-view.tsx; the virtualizer and the jump-to-message helper
 * move with it, and the timeline scroll hook stays the single owner of
 * scroll decisions. The loading-older pill stays in message-view.tsx: it
 * is a sticky overlay of the scroll container, not part of the rows.
 */
export function MessageTimelineList({
  timelineItems,
  scrollRef,
  timelineContentRef,
  lang,
  deviceId,
  // Task 2.7 (U13): the media inside the bubbles belongs to the
  // (connection, device) pair, not the bare device id.
  connectionId,
  isDeviceReady,
  canWriteChats,
  canRevokeOwnChats,
  isSendingBlocked,
  reactionPickerMessageId,
  onToggleReactionPicker,
  onCloseReactionPicker,
  onReact,
  onReply,
  onForward,
  onRevoke,
  replyTarget,
  mediaBatch,
  scheduleActions,
  canManageSchedules,
  showAgentName,
}: {
  timelineItems: TimelineItem[];
  scrollRef: RefObject<HTMLDivElement | null>;
  timelineContentRef: RefObject<HTMLDivElement | null>;
  lang: LanguagePreference;
  deviceId: string;
  connectionId?: string;
  isDeviceReady: boolean;
  canWriteChats: boolean;
  canRevokeOwnChats: boolean;
  isSendingBlocked: boolean;
  reactionPickerMessageId: string | null;
  onToggleReactionPicker: (id: string) => void;
  onCloseReactionPicker: () => void;
  onReact: (message: MessageInfo, emoji: string) => void;
  onReply: (message: MessageInfo) => void;
  onForward: (message: MessageInfo) => void;
  onRevoke: (message: MessageInfo) => void;
  replyTarget: (message: MessageInfo) => MessageInfo | null | undefined;
  mediaBatch: ReturnType<typeof useMediaBatch>;
  scheduleActions: ReturnType<typeof useChatScheduleActions>;
  canManageSchedules: boolean;
  showAgentName?: boolean;
}) {
  // Virtualized timeline: only the visible window (+ overscan) is in the DOM.
  // Bubbles are variable height, so rows are measured live; the existing
  // timeline scroll hook stays the single owner of scroll decisions
  // (fetch-older trigger, anchor preservation, stick-to-bottom).
  const timelineVirtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: timelineItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 96,
    overscan: 6,
    gap: 8,
    getItemKey: (index) => timelineItems[index].key,
  });
  const timelineVirtualRows = timelineVirtualizer.getVirtualItems();
  const timelineItemsRef = useRef(timelineItems);
  timelineItemsRef.current = timelineItems;

  const handleJumpToMessage = useCallback((messageId: string) => {
    const container = scrollRef.current;
    if (!container) return;
    // The target may be outside the rendered window: scroll the virtualizer
    // to it first so the row exists, then centre it precisely.
    const index = timelineItemsRef.current.findIndex(
      (item) => item.kind === 'message' && item.message.id === messageId,
    );
    if (index === -1) return;
    timelineVirtualizer.scrollToIndex(index, {align: 'center'});
    window.setTimeout(() => {
      const escapedId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(messageId) : messageId;
      container.querySelector<HTMLElement>(`[data-message-id="${escapedId}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }, 60);
  }, [timelineVirtualizer]);

  return (
    <div
      ref={timelineContentRef}
      style={{height: `${timelineVirtualizer.getTotalSize()}px`, position: 'relative'}}
      className="w-full"
    >
      {timelineVirtualRows.map((virtualRow) => {
        const item = timelineItems[virtualRow.index];
        const index = virtualRow.index;
        const showDate =
          index === 0 || dayKey(item.timestamp) !== dayKey(timelineItems[index - 1].timestamp);
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={timelineVirtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${virtualRow.start}px)`,
            }}
            className="flex flex-col gap-2"
          >
            {showDate && (
              <div className="mx-auto my-1.5 flex w-full max-w-4xl justify-center px-4 sm:px-8 lg:px-14">
                <span className="rounded-lg bg-card/95 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-2xs">
                  {formatDay(item.timestamp, lang)}
                </span>
              </div>
            )}
            {item.kind === 'lifecycle' ? (
              <LifecycleTimelineLine event={item.event} />
            ) : item.kind === 'scheduled' ? (
              <div className="mx-auto flex w-full max-w-4xl justify-end px-4 sm:px-8 lg:px-14">
                <ScheduledMessageBubble
                  item={item.item}
                  lang={lang}
                  statusLabels={scheduleActions.statusLabels}
                  recurrenceLabels={scheduleActions.recurrenceLabels}
                  canEditTime={item.item.can_manage ?? canManageSchedules}
                  canManageStatus={item.item.can_manage ?? canManageSchedules}
                  isBusy={scheduleActions.isBusy}
                  isEditing={scheduleActions.editingId === item.item.id}
                  editingTime={scheduleActions.editingTime}
                  minLocal={minScheduleDateTimeLocal()}
                  isConfirmingCancel={scheduleActions.confirmCancelId === item.item.id}
                  onStartEditing={scheduleActions.startEditing}
                  onEditingTimeChange={scheduleActions.setEditingTime}
                  onCancelEditing={scheduleActions.cancelEditing}
                  onSaveTime={scheduleActions.saveTime}
                  onAction={scheduleActions.doAction}
                  onToggleCancelConfirm={scheduleActions.toggleCancelConfirm}
                />
              </div>
            ) : (
              <MessageBubble
                message={item.message}
                quoted={replyTarget(item.message)}
                deviceId={deviceId}
                connectionId={connectionId}
                isDeviceReady={isDeviceReady}
                canReactAndReply={canWriteChats && !isSendingBlocked}
                isReactionPickerOpen={reactionPickerMessageId === item.message.id}
                onToggleReactionPicker={onToggleReactionPicker}
                onCloseReactionPicker={onCloseReactionPicker}
                onReact={onReact}
                onReply={onReply}
                onForward={canWriteChats ? onForward : undefined}
                onRevoke={canRevokeOwnChats ? onRevoke : undefined}
                onJumpToMessage={handleJumpToMessage}
                selectMode={mediaBatch.selectMode}
                isSelected={mediaBatch.selectedIds.has(item.message.id)}
                onToggleSelect={mediaBatch.toggleSelectItem}
                showAgentName={showAgentName}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
