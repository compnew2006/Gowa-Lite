import {Ban, File, FileText, Image, Link, Mic, Paperclip, PhoneIncoming, Sticker, Video} from 'lucide-react';
import type {ChatPreview} from '@/lib/chat-preview';

function mediaIcon(mediaType: string) {
  const className = 'size-3.5 shrink-0';
  switch (mediaType) {
    case 'image':
      return <Image className={className} aria-hidden="true" />;
    case 'video':
      return <Video className={className} aria-hidden="true" />;
    case 'audio':
      return <Mic className={className} aria-hidden="true" />;
    case 'sticker':
      return <Sticker className={className} aria-hidden="true" />;
    case 'document':
      return <FileText className={className} aria-hidden="true" />;
    case 'call':
      return <PhoneIncoming className={className} aria-hidden="true" />;
    case 'link':
    case 'url':
      return <Link className={className} aria-hidden="true" />;
    case 'file':
      return <File className={className} aria-hidden="true" />;
    default:
      return <Paperclip className={className} aria-hidden="true" />;
  }
}

/**
 * The last-message preview line under the chat name in the list row (P2-2).
 * Text previews show the text; media messages with no text — and call rows
 * (P2-2a, whose raw gateway text is replaced by the localized call label) —
 * show a media-type icon + short label. Renders nothing when there is no preview.
 */
export function ChatPreviewLine({
  preview,
  deletedLabel,
}: {
  preview: ChatPreview | null;
  deletedLabel?: string;
}) {
  if (!preview) return null;
  // Deleted-for-everyone snippet: red Ban + red deleted marker, then
  // the retained text/label as usual. A placeholder preview has no
  // text — the marker alone renders.
  const marker = preview.revoked ? (
    <span className="flex shrink-0 items-center gap-1 font-medium text-destructive dark:text-red-400">
      <Ban className="size-3.5 shrink-0" aria-hidden="true" />
      {deletedLabel && <span>{deletedLabel}</span>}
    </span>
  ) : null;
  if (preview.kind === 'text' && !preview.revoked) {
    return (
      <p
        data-testid="chat-preview"
        className="mt-0.5 truncate text-[12.5px] text-muted-foreground"
      >
        {preview.text}
      </p>
    );
  }
  return (
    <p
      data-testid="chat-preview"
      data-revoked={preview.revoked ? 'true' : undefined}
      className="mt-0.5 flex items-center gap-1 truncate text-[12.5px] text-muted-foreground"
    >
      {marker}
      {preview.kind === 'media' && mediaIcon(preview.mediaType)}
      <span className="truncate">
        {preview.kind === 'media' ? preview.label : preview.text}
      </span>
    </p>
  );
}
