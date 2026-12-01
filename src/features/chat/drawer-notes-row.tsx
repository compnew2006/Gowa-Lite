/**
 * One note row: render + edit + history + delete (phase 5, task 5.8 / A10).
 *
 * Split from `src/features/chat/drawer-notes-panel.tsx` (phase 5, task
 * 5.8 / A10): one responsibility per module; `drawer-notes-panel.tsx`
 * stays as a thin re-export facade so existing import paths keep
 * working. No behaviour or text change (i18n keys as-is).
 */

import {useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useQuery} from '@tanstack/react-query';
import {Check, History, Loader2, Pencil, Pin, PinOff, Trash2} from 'lucide-react';
import {listNoteEditHistory} from '@/api/client';
import type {ConversationNote, NoteEditHistoryEntry} from '@/api/types';
import {Button} from '@/components/ui/button';
import {FormattedText} from '@/features/chat/formatted-text';
import {formatDate} from '@/lib/format';
import {toApiError} from '@/lib/http';
import {useI18n, type AppTranslations} from '@/lib/i18n';
import {cn} from '@/lib/utils';

function getAuthorInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

// Task 2.11 (U14): the relative labels live in i18n (chats.noteRelative*)
// instead of inline ar/en strings. `lang` is still needed for the
// Intl.DateTimeFormat fallback below 7 days.
function formatRelativeNoteTime(
  iso: string,
  t: AppTranslations,
  lang: 'ar' | 'en',
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 45) return t.chats.noteRelativeNow;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t.chats.noteRelativeMinutes(diffMin);
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return t.chats.noteRelativeHours(diffHours);
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return t.chats.noteRelativeDays(diffDays);
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function NoteRow({
  note,
  deviceId,
  // Review fix (2.7 residue): the history key is tagged with the chat's
  // real connection so it matches message-view's key and the lifecycle
  // invalidation reaches it. The history REQUEST stays bare (follow-up):
  // its route resolves strictly and fails closed on a duplicated device.
  connectionId,
  chatJid,
  canPin,
  canEdit,
  canDelete,
  isBusy,
  onTogglePin,
  onSaveEdit,
  onDelete,
}: {
  note: ConversationNote;
  deviceId: string;
  connectionId?: string;
  chatJid: string;
  canPin: boolean;
  canEdit: boolean;
  canDelete: boolean;
  isBusy: boolean;
  onTogglePin: (note: ConversationNote) => void;
  onSaveEdit: (noteId: number, content: string) => Promise<void>;
  onDelete: (noteId: number) => void;
}) {
  const {lang, t} = useI18n();
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(note.content);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const editRef = useRef<HTMLTextAreaElement>(null);

  // P2-7: per-note edit history, fetched only when the section is opened.
  const historyQuery = useQuery({
    queryKey: ['unified-chat-notes-history', connectionId ?? TRANSITIONAL_CONNECTION_ID, deviceId, chatJid, note.id],
    queryFn: () => listNoteEditHistory(deviceId, chatJid, note.id),
    enabled: showHistory,
  });
  const historyEntries: NoteEditHistoryEntry[] = historyQuery.data?.history ?? [];

  useEffect(() => {
    if (!editing) setEditDraft(note.content);
  }, [note.content, editing]);

  useEffect(() => {
    if (editing) window.setTimeout(() => editRef.current?.focus(), 0);
  }, [editing]);

  const wasEdited = note.updated_at !== note.created_at;

  const handleEditKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (editDraft.trim()) {
        void onSaveEdit(note.id, editDraft.trim()).then(() => setEditing(false));
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setEditing(false);
      setEditDraft(note.content);
    }
  };

  return (
    <article
      className={cn(
        'group px-4 py-3 transition-colors',
        note.is_pinned ? 'bg-secondary/40' : 'hover:bg-secondary/25',
      )}
    >
      <div className="flex items-start gap-2.5">
        <div
          aria-hidden="true"
          className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-[10px] font-semibold text-foreground"
        >
          {getAuthorInitials(note.created_by_name)}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
              <span className="truncate font-semibold text-foreground">{note.created_by_name}</span>
              <span className="text-muted-foreground" aria-hidden="true">·</span>
              <time
                dateTime={note.created_at}
                title={formatDate(note.created_at, lang)}
                className="text-[11px] text-muted-foreground tabular-nums"
              >
                {formatRelativeNoteTime(note.created_at, t, lang)}
              </time>
              {wasEdited && (
                <>
                  <span className="text-muted-foreground" aria-hidden="true">·</span>
                  <span className="text-[11px] text-muted-foreground">{t.chats.editedMarker}</span>
                  <time
                    dateTime={note.updated_at}
                    title={formatDate(note.updated_at, lang)}
                    className="text-[11px] text-muted-foreground tabular-nums"
                  >
                    {formatDate(note.updated_at, lang)}
                  </time>
                </>
              )}
            </div>

            {!editing && (
              <div
                className={cn(
                  'flex shrink-0 items-center gap-0.5 transition-opacity',
                  note.is_pinned || confirmingDelete || showHistory
                    ? 'opacity-100'
                    : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100',
                )}
              >
                {/* P2-7: per-note edit history (editor + time + before/after). */}
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setShowHistory((prev) => !prev)}
                  title={showHistory ? t.chats.noteHistoryHide : t.chats.noteHistoryShow}
                  aria-label={showHistory ? t.chats.noteHistoryHide : t.chats.noteHistoryShow}
                  aria-expanded={showHistory}
                  className={cn(
                    'flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-secondary disabled:opacity-40',
                    showHistory ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <History className="size-3.5" />
                </button>

                {canPin && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onTogglePin(note)}
                    title={note.is_pinned ? t.chats.unpinNote : t.chats.pinNote}
                    aria-label={note.is_pinned ? t.chats.unpinNote : t.chats.pinNote}
                    className={cn(
                      'flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-secondary disabled:opacity-40',
                      note.is_pinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {note.is_pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                  </button>
                )}

                {canEdit && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setConfirmingDelete(false);
                      setEditing(true);
                    }}
                    title={t.editAction}
                    aria-label={t.editAction}
                    className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40"
                  >
                    <Pencil className="size-3.5" />
                  </button>
                )}

                {canDelete && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setConfirmingDelete((prev) => !prev)}
                    title={t.deleteAction}
                    aria-label={t.deleteAction}
                    className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {editing ? (
            <div className="mt-2 space-y-2">
              <textarea
                ref={editRef}
                rows={3}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={handleEditKeyDown}
                className="w-full resize-none rounded-lg border border-input bg-background px-2.5 py-2 text-[13px] leading-relaxed text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setEditing(false);
                    setEditDraft(note.content);
                  }}
                >
                  {t.cancel}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={isBusy || !editDraft.trim()}
                  onClick={() =>
                    void onSaveEdit(note.id, editDraft.trim()).then(() => setEditing(false))
                  }
                >
                  <Check className="size-3.5" />
                  <span>{t.save}</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-1 text-[13px] leading-relaxed text-foreground/90">
              <FormattedText text={note.content} />
            </div>
          )}

          {showHistory && !editing && (
            <div className="mt-2 rounded-lg border border-border/70 bg-secondary/30 px-2.5 py-2">
              <p className="text-[11px] font-semibold text-muted-foreground">
                {t.chats.noteHistoryTitle}
              </p>
              {historyQuery.isLoading ? (
                <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  <span>{t.loading}</span>
                </div>
              ) : historyQuery.isError ? (
                <p className="mt-1 text-xs text-destructive">
                  {toApiError(historyQuery.error).message}
                </p>
              ) : historyEntries.length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t.chats.noteHistoryEmpty}
                </p>
              ) : (
                <ul className="mt-1.5 space-y-2.5">
                  {historyEntries.map((entry) => (
                    <li key={entry.id} className="space-y-1 text-xs leading-relaxed">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="font-semibold text-foreground">
                          {entry.edited_by_name}
                        </span>
                        <span className="text-muted-foreground" aria-hidden="true">·</span>
                        <time
                          dateTime={entry.edited_at}
                          title={formatDate(entry.edited_at, lang)}
                          className="text-[11px] text-muted-foreground tabular-nums"
                        >
                          {formatDate(entry.edited_at, lang)}
                        </time>
                      </div>
                      <p className="text-foreground/85">
                        <span className="font-medium text-muted-foreground">
                          {t.chats.noteHistoryBefore}:{' '}
                        </span>
                        <FormattedText text={entry.previous_content} />
                      </p>
                      <p className="text-foreground/85">
                        <span className="font-medium text-muted-foreground">
                          {t.chats.noteHistoryAfter}:{' '}
                        </span>
                        <FormattedText text={entry.new_content} />
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {confirmingDelete && !editing && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5">
              <span className="text-xs font-medium text-destructive">
                {t.chats.confirmDeleteNotePrompt}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setConfirmingDelete(false)}
                >
                  {t.cancel}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="h-6 px-2 text-[11px]"
                  disabled={isBusy}
                  onClick={() => {
                    setConfirmingDelete(false);
                    onDelete(note.id);
                  }}
                >
                  {t.deleteAction}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
