import {useCallback, useRef, useState, type DragEvent, type RefObject} from 'react';
import {toast} from 'sonner';
import {
  validateChatMediaFile,
} from '@/features/chat/message-composer';
import {useI18n} from '@/lib/i18n';

/**
 * Drag-and-drop of a media file onto the message view. Moved verbatim
 * out of message-view.tsx; no behaviour change.
 */
export function useMessageViewDragDrop({
  canWriteChats,
  isDeviceReady,
  isSendingBlocked,
  isAnySending,
  composerInputRef,
  onAttachment,
}: {
  canWriteChats: boolean;
  isDeviceReady: boolean;
  isSendingBlocked: boolean;
  isAnySending: boolean;
  composerInputRef: RefObject<HTMLTextAreaElement | null>;
  onAttachment: (file: File) => void;
}) {
  const {t} = useI18n();
  const dragCounterRef = useRef(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (
      !canWriteChats ||
      !isDeviceReady ||
      isSendingBlocked ||
      !event.dataTransfer.types.includes('Files')
    ) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (
      !canWriteChats ||
      !isDeviceReady ||
      isSendingBlocked ||
      !event.dataTransfer.types.includes('Files')
    ) {
      return;
    }
    event.preventDefault();
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragCounterRef.current = 0;
    setIsDragOver(false);
    if (!canWriteChats || !isDeviceReady || isAnySending || isSendingBlocked) return;
    const dropped = event.dataTransfer.files?.[0];
    if (!dropped) return;
    const check = validateChatMediaFile(dropped);
    if (check === 'blocked') {
      toast.error(t.chats.mediaBlockedError);
      return;
    }
    if (check === 'too_large') {
      toast.error(t.chats.mediaTooLargeError);
      return;
    }
    onAttachment(dropped);
    window.setTimeout(() => composerInputRef.current?.focus(), 0);
  };
  const resetDragState = useCallback(() => {
    dragCounterRef.current = 0;
    setIsDragOver(false);
  }, []);

  return {isDragOver, resetDragState, handleDragEnter, handleDragOver, handleDragLeave, handleDrop};
}
