import {memo, useMemo, useState} from 'react';
import {CheckCheck} from 'lucide-react';
import type {MessageInfo} from '@/api/types';
import {Dialog} from '@/components/ui/dialog';
import {albumCaptions} from '@/features/chat/album-grouping';
import {isPhoneLikeDisplayName, senderDisplayName} from '@/features/chat/display-name';
import {FormattedText} from '@/features/chat/formatted-text';
import {
  MessageBubbleActions,
  MessageReactionsBar,
  QuotedMessagePreview,
  useMessageCopy,
} from '@/features/chat/message-bubble';
import {MessageMedia} from '@/features/chat/message-media';
import {groupReactions} from '@/features/chat/message-reactions';
import {formatDate, formatShortTime} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

/**
 * Album bubble for a run of grouped images (see album-grouping.ts).
 *
 * Album actions (react / reply / forward / revoke / copy) apply to the
 * LAST live message of the album, and that message's reactions, quote
 * and edit marker render with the album — grouping guarantees a message
 * carrying reactions/a quote/an edit only sits inside an album in that
 * last position. Revoked images absorbed into the run are not rendered
 * here; the timeline list renders them right after this bubble as
 * ordinary message bubbles so their deletion notices stay visible.
 *
 * Grid: 2 = two columns, 3 = one wide cell over two, 4 = 2×2, more
 * than 4 = the first three cells plus a fourth cell darkened with a
 * "+N" counter (N = total − 3). Images behind the counter are not
 * mounted at all until the gallery opens, so they cost no requests.
 *
 * Captions: every live message's caption renders under the grid in
 * message order (WhatsApp style), including a caption on an image
 * hidden behind the counter; the copy action copies all captions.
 *
 * Gallery preview: the shared Dialog traps focus and closes on Escape
 * per instance, so a preview dialog nested inside the gallery dialog
 * would fight it (Escape would close both). Instead, clicking a gallery
 * cell closes the gallery and opens the preview from a lifted host
 * rendered by this component (controlled `previewOpen` on MessageMedia).
 */
export const MessageAlbumBubble = memo(function MessageAlbumBubble({
  messages,
  revokedMessages,
  quoted,
  deviceId,
  connectionId,
  isDeviceReady,
  canReactAndReply = true,
  isReactionPickerOpen,
  onToggleReactionPicker,
  onCloseReactionPicker,
  onReact,
  onReply,
  onForward,
  onRevoke,
  onJumpToMessage,
  showAgentName = true,
}: {
  messages: MessageInfo[];
  revokedMessages: MessageInfo[];
  quoted: MessageInfo | null | undefined;
  deviceId: string;
  connectionId?: string;
  isDeviceReady: boolean;
  canReactAndReply?: boolean;
  showAgentName?: boolean;
  isReactionPickerOpen: boolean;
  onToggleReactionPicker: (messageId: string) => void;
  onCloseReactionPicker: () => void;
  onReact: (message: MessageInfo, emoji: string) => void;
  onReply: (message: MessageInfo) => void;
  onForward?: (message: MessageInfo) => void;
  onRevoke?: (message: MessageInfo) => void;
  onJumpToMessage: (messageId: string) => void;
}) {
  const {lang, t} = useI18n();
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [previewMessage, setPreviewMessage] = useState<MessageInfo | null>(null);

  const lastMessage = messages[messages.length - 1];
  const isOut = lastMessage.is_from_me;
  const captions = useMemo(() => albumCaptions(messages), [messages]);
  const {copyTarget, copied, handleCopy} = useMessageCopy(
    lastMessage,
    captions.length > 0 ? captions.join('\n') : undefined,
  );

  const agentDisplayName = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].agent_display_name) return messages[index].agent_display_name;
    }
    return undefined;
  }, [messages]);

  const myReactionEmoji = lastMessage.reactions?.find((r) => r.is_from_me)?.emoji;
  const groupedReactions = useMemo(
    () => (lastMessage.reactions?.length ? groupReactions(lastMessage.reactions) : []),
    [lastMessage.reactions],
  );

  const total = messages.length;
  const visibleMessages = total > 4 ? messages.slice(0, 4) : messages;
  const hiddenCount = total - 3;
  const allMessageIds = [...messages, ...revokedMessages].map((message) => message.id).join(' ');

  const openGalleryPreview = (message: MessageInfo) => {
    setGalleryOpen(false);
    setPreviewMessage(message);
  };

  return (
    <div
      data-message-id={lastMessage.id}
      data-album-message-ids={allMessageIds}
      className="message-row group w-full px-4 sm:px-8 lg:px-14"
    >
      <div
        className={cn(
          'mx-auto flex w-full max-w-4xl items-end gap-1.5',
          isOut ? 'ltr:justify-end rtl:justify-start' : 'ltr:justify-start rtl:justify-end',
        )}
      >
        <div
          className={cn(
            'w-72 max-w-full rounded-xl px-3 py-2 text-[13.5px] leading-relaxed shadow-[0_1px_0.5px_rgba(11,20,26,0.12)] sm:w-80',
            isOut
              ? 'rounded-tr-xs bg-bubble-out text-foreground'
              : 'rounded-tl-xs bg-bubble-in text-foreground',
          )}
        >
          {isOut && showAgentName && agentDisplayName && (
            <p className="mb-1 text-start text-[11px] font-semibold text-primary/80">
              <bdi>{agentDisplayName}</bdi>
            </p>
          )}
          {!isOut && lastMessage.chat_jid.endsWith('@g.us') && (
            <p className="mb-1 text-start text-xs font-medium text-primary">
              {isPhoneLikeDisplayName(senderDisplayName(lastMessage)) ? (
                <bdi dir="ltr">{senderDisplayName(lastMessage, t.chats.unknownContact)}</bdi>
              ) : (
                <bdi>{senderDisplayName(lastMessage, t.chats.unknownContact)}</bdi>
              )}
            </p>
          )}

          {quoted !== undefined && (
            <QuotedMessagePreview quoted={quoted} isOut={isOut} onJumpToMessage={onJumpToMessage} />
          )}

          <div className="grid grid-cols-2 gap-1">
            {visibleMessages.map((message, index) => {
              const isCounterCell = total > 4 && index === 3;
              const isWideCell = total === 3 && index === 0;
              const cell = (
                <MessageMedia
                  key={message.id}
                  message={message}
                  deviceId={deviceId}
                  connectionId={connectionId}
                  frameClassName={cn(
                    'w-full',
                    isWideCell ? 'col-span-2 aspect-[2/1]' : 'aspect-square',
                  )}
                  imageFit="cover"
                  onPreviewRequest={isCounterCell ? () => setGalleryOpen(true) : undefined}
                  previewAriaLabel={
                    isCounterCell ? t.chats.albumOpenGalleryAria(total) : undefined
                  }
                />
              );
              if (!isCounterCell) return cell;
              return (
                <div key={message.id} className="relative">
                  {cell}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-black/55 text-2xl font-semibold backdrop-blur-[1px] motion-control sm:text-3xl text-white"
                  >
                    <span dir="ltr">+{hiddenCount}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {captions.map((caption, index) => (
            <div key={index} className="mt-1.5">
              <FormattedText text={caption} />
            </div>
          ))}

          <MessageReactionsBar
            groupedReactions={groupedReactions}
            interactive={canReactAndReply && isDeviceReady}
            onReact={(emoji) => onReact(lastMessage, emoji)}
          />

          <div className="mt-1 flex items-center justify-end gap-1 text-[10.5px] text-muted-foreground tabular-nums">
            <span>{formatDate(lastMessage.timestamp, lang)}</span>
            {lastMessage.is_edited && (
              <>
                <span aria-hidden="true">·</span>
                <span>{t.chats.editedMarker}</span>
                {lastMessage.edited_at && (
                  <time
                    dateTime={lastMessage.edited_at}
                    title={formatDate(lastMessage.edited_at, lang)}
                  >
                    {formatShortTime(lastMessage.edited_at, lang)}
                  </time>
                )}
              </>
            )}
            {isOut && <CheckCheck className="size-3.5 text-[#53bdeb]" aria-hidden="true" />}
          </div>
        </div>

        <MessageBubbleActions
          message={lastMessage}
          isOut={isOut}
          isRevoked={false}
          isDeviceReady={isDeviceReady}
          canReactAndReply={canReactAndReply}
          copyTarget={copyTarget}
          copied={copied}
          isReactionPickerOpen={isReactionPickerOpen}
          myReactionEmoji={myReactionEmoji}
          onToggleReactionPicker={onToggleReactionPicker}
          onCloseReactionPicker={onCloseReactionPicker}
          onReact={onReact}
          onReply={onReply}
          onCopy={() => void handleCopy()}
          onForward={onForward}
          onRevoke={onRevoke}
        />
      </div>

      <Dialog
        open={galleryOpen}
        onOpenChange={setGalleryOpen}
        title={t.chats.albumGalleryTitle(total)}
        className="max-w-3xl"
      >
        <div className="stagger-children grid max-h-[70vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
          {messages.map((message) => (
            <MessageMedia
              key={message.id}
              message={message}
              deviceId={deviceId}
              connectionId={connectionId}
              frameClassName="aspect-square w-full"
              imageFit="cover"
              onPreviewRequest={() => openGalleryPreview(message)}
            />
          ))}
        </div>
      </Dialog>

      {/* Lifted preview host: the gallery is already closed when this
          opens, so the two dialogs never nest (see component doc). The
          frame itself stays hidden; only its preview dialog shows. */}
      {previewMessage && (
        <div className="hidden" aria-hidden="true">
          <MessageMedia
            key={previewMessage.id}
            message={previewMessage}
            deviceId={deviceId}
            connectionId={connectionId}
            frameClassName="aspect-square w-full"
            previewOpen
            onPreviewOpenChange={(open) => {
              if (!open) setPreviewMessage(null);
            }}
          />
        </div>
      )}
    </div>
  );
});
