import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type RefObject,
} from 'react';
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  FileText,
  Film,
  Info,
  Loader2,
  Lock,
  MessageSquareText,
  Mic,
  Music,
  Paperclip,
  RotateCcw,
  Send,
  Smile,
  X,
} from 'lucide-react';
import {toast} from 'sonner';
import type {AgentNameSettings, CannedResponse, MessageInfo} from '@/api/types';
import {Button} from '@/components/ui/button';
import {isPhoneLikeDisplayName, senderDisplayName} from '@/features/chat/display-name';
import {CannedResponsesPicker} from '@/features/chat/canned-responses-picker';
import {EmojiPicker} from '@/features/chat/emoji-picker';
import {isCallMessage} from '@/lib/chat-preview';
import {formatBytes} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {insertAtCursor} from '@/lib/insert-at-cursor';

export const MAX_CHAT_MEDIA_BYTES = 20 * 1024 * 1024;

export interface ComposerLockState {
  reason: 'blocked' | 'closed' | 'assigned_other' | 'claim_required';
  ownerName?: string;
  closedByName?: string | null;
}

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.ps1',
  '.vbs',
  '.scr',
  '.sh',
  '.dll',
  '.pif',
  '.jar',
  '.hta',
  '.cpl',
  '.lnk',
]);

export function validateChatMediaFile(file: File): 'ok' | 'too_large' | 'blocked' {
  const dot = file.name.lastIndexOf('.');
  if (dot !== -1) {
    const ext = file.name.slice(dot).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) {
      return 'blocked';
    }
  }
  if (file.size <= 0 || file.size > MAX_CHAT_MEDIA_BYTES) {
    return 'too_large';
  }
  return 'ok';
}

export function MessageComposer({
  inputRef,
  deviceDisplayName,
  isDeviceReady,
  canWrite = true,
  canSchedule = true,
  lockState,
  autoReopenHint = false,
  canReopenFromComposer = false,
  canUnblockFromComposer = false,
  isLifecyclePending = false,
  onReopenFromComposer,
  onUnblockFromComposer,
  draft,
  cannedResponses = [],
  attachment,
  replyingTo,
  isSending,
  onDraftChange,
  onAttachmentChange,
  onCancelReply,
  onOpenSchedule,
  onSubmit,
  agentNameSettings,
  skipAgentSignature = false,
  onSkipAgentSignatureChange,
  recordingPresence = false,
  recordingPresencePending = false,
  onToggleRecordingPresence,
  videoNote,
  onVideoNoteChange,
  allowVideoNote = true,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  deviceDisplayName: string;
  isDeviceReady: boolean;
  canWrite?: boolean;
  canSchedule?: boolean;
  lockState?: ComposerLockState;
  autoReopenHint?: boolean;
  canReopenFromComposer?: boolean;
  canUnblockFromComposer?: boolean;
  isLifecyclePending?: boolean;
  onReopenFromComposer?: () => void;
  onUnblockFromComposer?: () => void;
  draft: string;
  cannedResponses?: CannedResponse[];
  attachment: File | null;
  replyingTo: MessageInfo | null;
  isSending: boolean;
  onDraftChange: (value: string) => void;
  onAttachmentChange: (file: File | null) => void;
  onCancelReply: () => void;
  onOpenSchedule: () => void;
  onSubmit: (event: FormEvent) => void;
  // Agent name with the message: in customer mode the composer
  // previews the signed text and offers the one-message skip when
  // the tenant policy allows it.
  agentNameSettings?: AgentNameSettings;
  skipAgentSignature?: boolean;
  onSkipAgentSignatureChange?: (skip: boolean) => void;
  // Recording presence (presence only — no audio is recorded).
  // The button renders only when the parent wires the toggle.
  recordingPresence?: boolean;
  recordingPresencePending?: boolean;
  onToggleRecordingPresence?: () => void;
  // Circular video note for a video attachment (no caption).
  // Controlled by the parent when provided; internal otherwise.
  videoNote?: boolean;
  onVideoNoteChange?: (videoNote: boolean) => void;
  // False for status/newsletter chats, where a video note is not
  // a thing — the toggle never renders there.
  allowVideoNote?: boolean;
}) {
  const {lang, t} = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [cannedOpen, setCannedOpen] = useState(false);
  const [internalVideoNote, setInternalVideoNote] = useState(false);
  const videoNoteActive = videoNote ?? internalVideoNote;
  const setVideoNote = onVideoNoteChange ?? setInternalVideoNote;
  // A new/removed attachment is a new draft: the video-note choice
  // never carries over to the next file.
  const previousAttachmentRef = useRef<File | null>(attachment);
  useEffect(() => {
    if (previousAttachmentRef.current !== attachment) {
      previousAttachmentRef.current = attachment;
      if (videoNoteActive) setVideoNote(false);
    }
  }, [attachment, setVideoNote, videoNoteActive]);
  // Never stay locked in video-note mode without a video attachment
  // it applies to (status/newsletter, non-video file, removal).
  useEffect(() => {
    if (
      videoNoteActive &&
      (!allowVideoNote || !attachment?.type.startsWith('video/'))
    ) {
      setVideoNote(false);
    }
  }, [allowVideoNote, attachment, setVideoNote, videoNoteActive]);
  // Last known cursor/selection in the composer input. Clicking the emoji
  // toggle or an emoji blurs the input, so the selection is tracked on
  // select/click/key/change instead of being read only at insert time.
  const lastSelectionRef = useRef<{start: number; end: number} | null>(null);

  // Below sm the input is ~130px at 390px, so «Write your reply via
  // <account>...» clips even for short account names. Narrow screens
  // get the short placeholder; the account stays in the chat header
  // («Account: <name>») and in the input title.
  const [isNarrow, setIsNarrow] = useState(
    () => typeof window !== 'undefined' && (window.matchMedia?.('(max-width: 639px)').matches ?? false),
  );
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 639px)');
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setIsNarrow(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // F-20: multiline composer — grows with the draft up to ~5 lines,
  // then scrolls. Enter sends, Shift+Enter adds a line.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [draft, inputRef]);

  const recordSelection = () => {
    const input = inputRef.current;
    if (!input) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (start !== null && end !== null) {
      lastSelectionRef.current = {start, end};
    }
  };

  const insertText = (text: string) => {
    const input = inputRef.current;
    const selection =
      lastSelectionRef.current ??
      (input
        ? {
            start: input.selectionStart ?? draft.length,
            end: input.selectionEnd ?? draft.length,
          }
        : {start: draft.length, end: draft.length});
    const {value, cursor} = insertAtCursor(draft, text, selection.start, selection.end);
    lastSelectionRef.current = {start: cursor, end: cursor};
    onDraftChange(value);
    window.setTimeout(() => {
      if (!input) return;
      input.focus();
      try {
        input.setSelectionRange(cursor, cursor);
      } catch {
        // setSelectionRange throws on some input types; the text input used
        // here supports it, so this is only a safety net.
      }
    }, 0);
  };

  const insertEmoji = (emoji: string) => {
    insertText(emoji);
  };

  // A2: one canned response per click — the picker closes after inserting
  // the full body (unlike the emoji picker, which stays open for more).
  const insertCannedResponse = (body: string) => {
    insertText(body);
    setCannedOpen(false);
  };

  const handleSubmit = (event: FormEvent) => {
    setEmojiOpen(false);
    setCannedOpen(false);
    onSubmit(event);
  };

  useEffect(() => {
    if (!attachment || !attachment.type.startsWith('image/') || attachment.type === 'image/svg+xml') {
      setImagePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(attachment);
    setImagePreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [attachment]);

  const stageFile = (file: File | undefined | null) => {
    if (!file) return;
    const check = validateChatMediaFile(file);
    if (check === 'blocked') {
      toast.error(t.chats.mediaBlockedError);
      return;
    }
    if (check === 'too_large') {
      toast.error(t.chats.mediaTooLargeError);
      return;
    }
    onAttachmentChange(file);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedFiles = event.clipboardData?.files;
    if (!pastedFiles || pastedFiles.length === 0) return;
    event.preventDefault();
    if (!canWrite || !isDeviceReady || isSending || lockState) return;
    stageFile(pastedFiles[0]);
  };

  if (!canWrite && !canSchedule && !lockState) {
    return null;
  }

  if (lockState) {
    const lockMessage =
      lockState.reason === 'blocked'
        ? t.chats.composerBlockedBanner
        : lockState.reason === 'closed'
          ? t.chats.composerLockedClosed(lockState.closedByName)
          : lockState.reason === 'assigned_other'
            ? t.chats.composerLockedOther(lockState.ownerName || '')
            : t.chats.composerLockedClaimRequired;

    const showReopenBtn =
      lockState.reason === 'closed' && canReopenFromComposer && onReopenFromComposer;
    const showUnblockBtn =
      lockState.reason === 'blocked' && canUnblockFromComposer && onUnblockFromComposer;

    return (
      <div className="wa-wallpaper shrink-0 px-3 pb-3 pt-1.5">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5 shadow-2xs">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 text-xs text-muted-foreground">
            {lockState.reason === 'blocked' ? (
              <Ban className="size-4 shrink-0 text-destructive" />
            ) : (
              <Lock className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            )}
            <span className="leading-relaxed text-foreground/90">{lockMessage}</span>
          </div>
          {showReopenBtn && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isLifecyclePending}
              onClick={onReopenFromComposer}
              className="h-8 whitespace-nowrap shrink-0 px-3 text-xs"
            >
              {isLifecyclePending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RotateCcw className="size-3.5" />
              )}
              <span>{t.chats.reopenAction}</span>
            </Button>
          )}
          {showUnblockBtn && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isLifecyclePending}
              onClick={onUnblockFromComposer}
              className="h-8 whitespace-nowrap shrink-0 px-3 text-xs"
            >
              {isLifecyclePending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Ban className="size-3.5" />
              )}
              <span>{t.chats.unblockAction}</span>
            </Button>
          )}
        </div>
      </div>
    );
  }

  const isAudioAttachment = Boolean(attachment?.type.startsWith('audio/'));
  const isVideoAttachment = Boolean(attachment?.type.startsWith('video/'));
  const canSend =
    canWrite && isDeviceReady && !isSending && (Boolean(draft.trim()) || Boolean(attachment));
  // Customer-visible signature preview. The server is the dedup
  // authority (first message after a customer reply / agent
  // change / 30-minute silence), so the bar shows the signed form
  // plus the rule instead of promising this exact message signs.
  const agentDisplayName = agentNameSettings?.display_name?.trim() ?? '';
  const showSignatureBar =
    canWrite &&
    agentNameSettings?.mode === 'customer' &&
    agentDisplayName !== '' &&
    draft.trim() !== '';
  const signedPreview =
    agentNameSettings?.format === 'suffix'
      ? `${draft.trim()}\n— ${agentDisplayName}`
      : `*${agentDisplayName}:* ${draft.trim()}`;
  const replySender = replyingTo
    ? replyingTo.is_from_me
      ? t.you
      : senderDisplayName(replyingTo, t.chats.unknownContact)
    : '';

  return (
    <div className="wa-wallpaper shrink-0 px-3 pb-3 pt-1.5">
      {autoReopenHint && canWrite && (
        <div className="mx-auto mb-2 flex max-w-4xl items-center gap-2 rounded-xl border border-amber-500/35 bg-card/95 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          <Info className="size-4 shrink-0" />
          <span>{t.chats.composerAutoReopenHint}</span>
        </div>
      )}

      {!isDeviceReady && (
        <div className="mx-auto mb-2 flex max-w-4xl items-center gap-2 rounded-xl border border-destructive/30 bg-card/95 px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="size-4 shrink-0" />
          <span>{t.chats.offlineSendBanner(deviceDisplayName)}</span>
        </div>
      )}

      {showSignatureBar && (
        <div
          data-testid="agent-signature-preview"
          className="mx-auto mb-2 flex max-w-4xl flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 shadow-xs"
        >
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-muted-foreground">
              {skipAgentSignature
                ? t.chats.agentSignatureSkippedNote
                : t.chats.agentSignaturePreviewLabel}
            </p>
            <p className="truncate text-xs text-foreground">
              <bdi>{skipAgentSignature ? draft.trim() : signedPreview}</bdi>
            </p>
            {!skipAgentSignature && (
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {t.chats.agentSignaturePreviewNote}
              </p>
            )}
          </div>
          {agentNameSettings?.allow_skip && onSkipAgentSignatureChange && (
            <button
              type="button"
              aria-pressed={skipAgentSignature}
              onClick={() => onSkipAgentSignatureChange(!skipAgentSignature)}
              className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                skipAgentSignature
                  ? 'border-primary/60 bg-accent/60 text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted/40'
              }`}
            >
              {t.chats.agentSignatureSkip}
            </button>
          )}
        </div>
      )}

      {replyingTo && !attachment && (
        <div className="surface-rise mx-auto mb-2 flex max-w-4xl items-center justify-between gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 shadow-raised">
          <div className="min-w-0 flex-1 border-s-3 border-primary ps-2.5">
            <p className="truncate text-xs font-semibold text-primary">
              {/* Sender isolated like the group/quoted sender: embedded
                  bare in the Arabic «الرد على …» string, a phone
                  number's digit groups render visually reversed
                  (wasla PR #103 retest). */}
              {t.chats.replyingTo}{' '}
              {isPhoneLikeDisplayName(replySender) ? (
                <bdi dir="ltr">{replySender}</bdi>
              ) : (
                <bdi>{replySender}</bdi>
              )}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {isCallMessage(replyingTo.content, replyingTo.media_type)
                ? t.chats.mediaLabels.call
                : replyingTo.content ||
                  replyingTo.filename ||
                  t.chats.mediaLabels[replyingTo.media_type] ||
                  replyingTo.media_type ||
                  t.messageFallback}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label={t.chats.cancelReply}
            title={t.chats.cancelReply}
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      {attachment && (
        <div className="surface-rise mx-auto mb-2 flex max-w-4xl items-center justify-between gap-3 rounded-xl border border-border bg-card/95 px-3 py-2 shadow-raised">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {imagePreviewUrl ? (
              <img
                src={imagePreviewUrl}
                alt={attachment.name}
                className="size-11 shrink-0 rounded-lg border border-border object-cover"
              />
            ) : (
              <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
                {isVideoAttachment ? (
                  <Film className="size-5" />
                ) : isAudioAttachment ? (
                  <Music className="size-5" />
                ) : (
                  <FileText className="size-5" />
                )}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-foreground">{attachment.name}</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                {formatBytes(attachment.size, lang)}
                {isAudioAttachment ? ` · ${t.chats.audioCaptionHint}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSending}
            onClick={() => onAttachmentChange(null)}
            aria-label={t.chats.removeAttachment}
            title={t.chats.removeAttachment}
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      {attachment && isVideoAttachment && allowVideoNote && canWrite && (
        <div className="mx-auto mb-2 flex max-w-4xl flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 shadow-xs">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t.chats.videoNoteHint}
            </p>
          </div>
          <button
            type="button"
            aria-pressed={videoNoteActive}
            disabled={!isDeviceReady || isSending}
            onClick={() => {
              const next = !videoNoteActive;
              setVideoNote(next);
              // A video note has no caption: clear the draft so it
              // cannot ride along or confuse the send.
              if (next) onDraftChange('');
            }}
            className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 ${
              videoNoteActive
                ? 'border-primary/60 bg-accent/60 text-foreground'
                : 'border-border text-muted-foreground hover:bg-muted/40'
            }`}
          >
            {t.chats.videoNoteToggle}
          </button>
        </div>
      )}

      {recordingPresence && canWrite && (
        <div
          role="status"
          className="mx-auto mb-2 flex max-w-4xl items-center gap-2 rounded-xl border border-destructive/30 bg-card/95 px-3 py-1.5 text-xs text-destructive"
        >
          <span className="size-2 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse" />
          <span>{t.chats.recordingPresenceActive}</span>
        </div>
      )}

      <div className="relative mx-auto max-w-4xl">
        {canWrite && emojiOpen && (
          <EmojiPicker onSelect={insertEmoji} onClose={() => setEmojiOpen(false)} />
        )}
        {canWrite && cannedOpen && (
          <CannedResponsesPicker
            responses={cannedResponses}
            onSelect={insertCannedResponse}
            onClose={() => setCannedOpen(false)}
          />
        )}
        <form
          onSubmit={handleSubmit}
          className="composer-shell flex items-end gap-1.5 rounded-3xl border border-border bg-card px-2.5 py-1.5 shadow-card"
        >
        {canWrite && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(event) => {
                stageFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={!isDeviceReady || isSending}
              onClick={() => fileInputRef.current?.click()}
              title={t.chats.attachMedia}
              aria-label={t.chats.attachMedia}
              className="flex size-8 shrink-0 sm:size-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground motion-control hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Paperclip className="size-4" />
            </button>
            <button
              type="button"
              data-emoji-toggle
              disabled={!isDeviceReady || isSending || videoNoteActive}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setCannedOpen(false);
                setEmojiOpen((open) => !open);
              }}
              title={t.chats.emojiPickerTitle}
              aria-label={t.chats.emojiPickerTitle}
              aria-expanded={emojiOpen}
              aria-haspopup="dialog"
              className="flex size-8 shrink-0 sm:size-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground motion-control hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Smile className="size-4" />
            </button>
            <button
              type="button"
              data-canned-toggle
              disabled={!isDeviceReady || isSending || videoNoteActive}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setEmojiOpen(false);
                setCannedOpen((open) => !open);
              }}
              title={t.chats.cannedResponsesTitle}
              aria-label={t.chats.cannedResponsesTitle}
              aria-expanded={cannedOpen}
              aria-haspopup="dialog"
              className="flex size-8 shrink-0 sm:size-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground motion-control hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <MessageSquareText className="size-4" />
            </button>

            {onToggleRecordingPresence && (
              <button
                type="button"
                data-recording-presence-toggle
                aria-pressed={recordingPresence}
                disabled={!isDeviceReady || isSending || recordingPresencePending}
                onClick={onToggleRecordingPresence}
                title={
                  recordingPresence
                    ? t.chats.recordingPresenceStop
                    : t.chats.recordingPresenceStart
                }
                aria-label={
                  recordingPresence
                    ? t.chats.recordingPresenceStop
                    : t.chats.recordingPresenceStart
                }
                className={`flex size-8 shrink-0 sm:size-9 cursor-pointer items-center justify-center rounded-full motion-control focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 ${
                  recordingPresence
                    ? 'bg-destructive text-white hover:bg-destructive/90'
                    : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
                }`}
              >
                {recordingPresencePending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Mic className="size-4" />
                )}
              </button>
            )}

            <textarea
              ref={inputRef}
              rows={1}
              placeholder={
                !isDeviceReady
                  ? t.chats.accountCurrentlyOffline
                  : videoNoteActive
                    ? t.chats.videoNoteCaptionPlaceholder
                    : attachment
                      ? t.chats.captionPlaceholder
                    : isNarrow
                      ? t.chats.replyPlaceholderShort
                      : t.chats.replyPlaceholder(deviceDisplayName)
              }
              title={isNarrow ? t.chats.replyPlaceholder(deviceDisplayName) : undefined}
              value={draft}
              disabled={!isDeviceReady || isSending || videoNoteActive}
              onChange={(event) => {
                onDraftChange(event.target.value);
                recordSelection();
              }}
              onSelect={recordSelection}
              onClick={recordSelection}
              onKeyUp={recordSelection}
              onPaste={handlePaste}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                } else if (event.key === 'Escape') {
                  if (recordingPresence && onToggleRecordingPresence) {
                    event.preventDefault();
                    onToggleRecordingPresence();
                  } else if (emojiOpen) {
                    event.preventDefault();
                    setEmojiOpen(false);
                  } else if (cannedOpen) {
                    event.preventDefault();
                    setCannedOpen(false);
                  } else if (attachment) {
                    event.preventDefault();
                    onAttachmentChange(null);
                  } else if (replyingTo) {
                    event.preventDefault();
                    onCancelReply();
                  }
                }
              }}
              className="max-h-[132px] min-h-9 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1.5 py-2 text-sm leading-5 text-foreground placeholder:text-[13px] placeholder:text-muted-foreground focus:outline-none disabled:opacity-50 sm:placeholder:text-sm"
            />
          </>
        )}

        {canSchedule && (
          <button
            type="button"
            disabled={isSending}
            onClick={onOpenSchedule}
            title={t.chats.scheduleMessageBtn}
            aria-label={t.chats.scheduleMessageBtn}
            className="flex size-8 shrink-0 sm:size-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground motion-control hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <CalendarClock className="size-4" />
          </button>
        )}

        {canWrite && (
          <button
            type="submit"
            aria-label={t.chats.send}
            title={t.chats.send}
            disabled={!canSend}
            className={`flex size-8 shrink-0 sm:size-9 cursor-pointer items-center justify-center rounded-full bg-live text-white motion-control hover:bg-primary disabled:cursor-not-allowed disabled:opacity-40 ${canSend ? 'shadow-raised' : 'scale-95'}`}
          >
            {isSending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </button>
        )}
        </form>
      </div>
    </div>
  );
}
