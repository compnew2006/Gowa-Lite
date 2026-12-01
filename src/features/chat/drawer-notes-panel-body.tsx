/**
 * Notes panel body: queries, mutations, filter/search, composer (phase 5, task 5.8 / A10).
 *
 * Split from `src/features/chat/drawer-notes-panel.tsx` (phase 5, task
 * 5.8 / A10): one responsibility per module; `drawer-notes-panel.tsx`
 * stays as a thin re-export facade so existing import paths keep
 * working. No behaviour or text change (i18n keys as-is).
 */

import {useMemo, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Loader2, Lock, Pin, Search, Send, StickyNote} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  createUnifiedChatNote,
  deleteUnifiedChatNote,
  listUnifiedChatNotes,
  updateUnifiedChatNote,
} from '@/api/client';
import type {ConversationNote, UnifiedChat} from '@/api/types';
import {Button} from '@/components/ui/button';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildConversationDeepLink} from '@/lib/deep-links';
import {toApiError} from '@/lib/http';
import {cn} from '@/lib/utils';
import {hasUserPermission, isAdminUser, useAuthStore} from '@/stores/auth';
import {NoteRow} from './drawer-notes-row.tsx';

export function NotesPanelBody({
  chat,
  isContentRedacted = false,
}: {
  chat: UnifiedChat;
  isContentRedacted?: boolean;
}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const canWriteNotes = hasUserPermission(currentUser, 'notes:write');
  const canDeleteAnyNote = hasUserPermission(currentUser, 'notes:delete');
  const isAdmin = isAdminUser(currentUser);
  const [filter, setFilter] = useState<'all' | 'pinned'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [newContent, setNewContent] = useState('');
  const [pinOnCreate, setPinOnCreate] = useState(false);

  const notesQuery = useQuery({
    // Review fix (2.7 residue): same tagging as the history key above —
    // this must match message-view's real-connection key, or the
    // lifecycle invalidation misses the drawer after a claim/close.
    queryKey: ['unified-chat-notes', chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid],
    queryFn: () => listUnifiedChatNotes(chat.device_id, chat.jid),
    enabled: !isContentRedacted,
  });

  const invalidateNotes = () => {
    void queryClient.invalidateQueries({
      queryKey: ['unified-chat-notes', chat.connection_id ?? TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid],
    });
  };

  const createMutation = useMutation({
    mutationFn: () =>
      createUnifiedChatNote(chat.device_id, chat.jid, {
        content: newContent.trim(),
        is_pinned: pinOnCreate,
      }),
    onSuccess: () => {
      setNewContent('');
      setPinOnCreate(false);
      toastWithView(t.chats.noteAddedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      invalidateNotes();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const updateMutation = useMutation({
    mutationFn: ({
      noteId,
      content,
      is_pinned,
    }: {
      noteId: number;
      content?: string;
      is_pinned?: boolean;
    }) => updateUnifiedChatNote(chat.device_id, chat.jid, noteId, {content, is_pinned}),
    onSuccess: (_data, vars) => {
      if (vars.content !== undefined)
        toastWithView(t.chats.noteUpdatedToast, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
        });
      else if (vars.is_pinned !== undefined) {
        toastWithView(vars.is_pinned ? t.chats.notePinnedToast : t.chats.noteUnpinnedToast, {
          label: t.scheduled.viewAction,
          to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
          navigate,
        });
      }
      invalidateNotes();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const deleteMutation = useMutation({
    mutationFn: (noteId: number) => deleteUnifiedChatNote(chat.device_id, chat.jid, noteId),
    onSuccess: () => {
      toastWithView(t.chats.noteDeletedToast, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(chat.device_id, chat.jid, chat.connection_id),
        navigate,
      });
      invalidateNotes();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const allNotes = notesQuery.data?.notes ?? [];
  const pinnedCount = useMemo(() => allNotes.filter((n) => n.is_pinned).length, [allNotes]);
  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allNotes.filter((note) => {
      if (filter === 'pinned' && !note.is_pinned) return false;
      if (!q) return true;
      return (
        note.content.toLowerCase().includes(q) || note.created_by_name.toLowerCase().includes(q)
      );
    });
  }, [allNotes, filter, searchQuery]);

  const pinnedNotes = useMemo(() => filteredNotes.filter((n) => n.is_pinned), [filteredNotes]);
  const regularNotes = useMemo(() => filteredNotes.filter((n) => !n.is_pinned), [filteredNotes]);
  const isBusy = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const canEditNote = (note: ConversationNote) =>
    canWriteNotes &&
    Boolean(currentUser) &&
    (currentUser!.id === note.created_by_id || isAdmin || canDeleteAnyNote);
  const canDeleteNote = (note: ConversationNote) =>
    Boolean(currentUser) &&
    (isAdmin || canDeleteAnyNote || (canWriteNotes && currentUser!.id === note.created_by_id));

  const renderNoteRows = (notes: ConversationNote[]) => (
    <div className="divide-y divide-border/70">
      {notes.map((note) => (
        <NoteRow
          key={note.id}
          note={note}
          deviceId={chat.device_id}
          connectionId={chat.connection_id}
          chatJid={chat.jid}
          canPin={canWriteNotes}
          canEdit={canEditNote(note)}
          canDelete={canDeleteNote(note)}
          isBusy={isBusy}
          onTogglePin={(item) => updateMutation.mutate({noteId: item.id, is_pinned: !item.is_pinned})}
          onSaveEdit={async (noteId, content) => {
            await updateMutation.mutateAsync({noteId, content});
          }}
          onDelete={(noteId) => deleteMutation.mutate(noteId)}
        />
      ))}
    </div>
  );

  const redacted = isContentRedacted || Boolean(notesQuery.data?.content_redacted);

  if (redacted) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-14 text-center">
        <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-secondary text-muted-foreground">
          <Lock className="size-5" />
        </div>
        <p className="text-sm font-medium text-foreground">{t.chats.redactedLockedHint}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t.chats.redactedNotesHint}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {allNotes.length > 0 && (
        <div className="shrink-0 space-y-2 border-b border-border px-3 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.chats.notesSearchPlaceholder}
              className="h-8 w-full rounded-lg bg-secondary ps-8 pe-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-secondary p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={cn(
                'flex-1 cursor-pointer rounded-md py-1 text-center font-medium transition-colors',
                filter === 'all' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t.chats.notesAllFilter}{' '}
              <span className="text-[11px] opacity-75 tabular-nums">({allNotes.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilter('pinned')}
              className={cn(
                'flex-1 cursor-pointer rounded-md py-1 text-center font-medium transition-colors',
                filter === 'pinned' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t.chats.notesPinnedFilter}{' '}
              <span className="text-[11px] opacity-75 tabular-nums">({pinnedCount})</span>
            </button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {notesQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span>{t.loading}</span>
          </div>
        ) : notesQuery.isError ? (
          <div className="p-4 text-center text-xs text-destructive">
            {toApiError(notesQuery.error).message}
          </div>
        ) : allNotes.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <StickyNote className="size-5" />
            </div>
            <p className="text-sm font-medium text-foreground">{t.chats.noNotesTitle}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t.chats.noNotesHint}
            </p>
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-muted-foreground">
            {filter === 'pinned' && !searchQuery.trim() ? t.chats.noPinnedNotes : t.chats.noNotesMatch}
          </div>
        ) : (
          <div className="divide-y divide-border/70">
            {pinnedNotes.length > 0 && (
              <div>
                <div className="border-b border-border/60 bg-secondary/20 px-4 py-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
                  {t.chats.notesPinnedSection} ·{' '}
                  <span className="tabular-nums">{pinnedNotes.length}</span>
                </div>
                {renderNoteRows(pinnedNotes)}
              </div>
            )}
            {regularNotes.length > 0 && (
              <div>
                {pinnedNotes.length > 0 && (
                  <div className="border-b border-border/60 bg-secondary/20 px-4 py-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
                    {t.chats.notesOtherSection} ·{' '}
                    <span className="tabular-nums">{regularNotes.length}</span>
                  </div>
                )}
                {renderNoteRows(regularNotes)}
              </div>
            )}
          </div>
        )}
      </div>

      {canWriteNotes && (
        <div className="shrink-0 border-t border-border bg-card p-3">
          <div className="rounded-xl border border-input bg-secondary/40 p-2.5 focus-within:border-ring">
            <textarea
              rows={2}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (newContent.trim() && !createMutation.isPending) createMutation.mutate();
                }
              }}
              placeholder={t.chats.writeNotePlaceholder}
              className="max-h-32 min-h-[44px] w-full resize-none bg-transparent text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setPinOnCreate((prev) => !prev)}
                aria-pressed={pinOnCreate}
                className={cn(
                  'inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors',
                  pinOnCreate
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                <Pin className="size-3" />
                <span>{t.chats.pinOnCreate}</span>
              </button>
              <Button
                type="button"
                size="sm"
                className="h-7 px-3 text-xs"
                disabled={!newContent.trim() || createMutation.isPending}
                onClick={() => createMutation.mutate()}
              >
                {createMutation.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Send className="size-3.5" />
                )}
                <span>{t.chats.addNoteSubmit}</span>
              </Button>
            </div>
          </div>
          <p className="mt-1.5 text-[10.5px] text-muted-foreground">{t.chats.noteShortcutHint}</p>
        </div>
      )}
    </div>
  );
}
