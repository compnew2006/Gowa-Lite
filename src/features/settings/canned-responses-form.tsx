import {useState, type FormEvent} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Loader2, Pencil, Plus, Save, Trash2, X} from 'lucide-react';
import {toast} from 'sonner';
import {
  createCannedResponse,
  deleteCannedResponse,
  updateCannedResponse,
} from '@/api/requests/canned-responses';
import type {CannedResponse} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {
  CANNED_RESPONSES_QUERY_KEY,
  useCannedResponses,
} from '@/features/chat/canned-responses-picker';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';

/**
 * Track A2: "Canned responses" section inside the Settings page (a section,
 * not a new page). Admin-only management (canWrite = settings:write);
 * without it the list is read-only. Shares the ['canned-responses'] query
 * key with the composer picker, so a delete here invalidates the picker's
 * cache and the response disappears from the composer immediately.
 */
export function CannedResponsesForm({canWrite}: {canWrite: boolean}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const responsesQuery = useCannedResponses();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [editing, setEditing] = useState<CannedResponse | null>(null);
  const [deleting, setDeleting] = useState<CannedResponse | null>(null);

  const invalidate = () =>
    queryClient.invalidateQueries({queryKey: CANNED_RESPONSES_QUERY_KEY});

  const resetForm = () => {
    setTitle('');
    setBody('');
    setEditing(null);
  };

  const createMutation = useMutation({
    mutationFn: () => createCannedResponse({title: title.trim(), body: body.trim()}),
    onSuccess: () => {
      toast.success(t.settings.cannedResponseSavedToast);
      resetForm();
      void invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const updateMutation = useMutation({
    mutationFn: () =>
      updateCannedResponse(editing!.id, {title: title.trim(), body: body.trim()}),
    onSuccess: () => {
      toast.success(t.settings.cannedResponseSavedToast);
      resetForm();
      void invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteCannedResponse(id),
    onSuccess: () => {
      toast.success(t.settings.cannedResponseDeletedToast);
      setDeleting(null);
      void invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const startEdit = (response: CannedResponse) => {
    setEditing(response);
    setTitle(response.title);
    setBody(response.body);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite || !title.trim() || !body.trim()) return;
    if (editing) {
      updateMutation.mutate();
    } else {
      createMutation.mutate();
    }
  };

  const saving = createMutation.isPending || updateMutation.isPending;
  const responses = responsesQuery.data ?? [];

  return (
    <section
      data-testid="canned-responses-form"
      className="flex max-w-2xl flex-col gap-5 rounded-xl border border-border bg-card p-6"
    >
      <div>
        <h2 className="text-base font-bold text-foreground">{t.settings.cannedResponsesTitle}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t.settings.cannedResponsesSubtitle}
        </p>
      </div>

      {!canWrite && (
        <p className="text-xs text-muted-foreground">{t.settings.readOnlyNotice}</p>
      )}

      {responsesQuery.isLoading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
        </p>
      ) : responsesQuery.isError ? (
        // Task 2.8 (U9): a failed fetch is not "no responses yet" —
        // say so and offer a retry instead of the empty state.
        <div data-testid="canned-responses-error" className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-destructive">
            {t.settings.cannedResponsesLoadError}
          </p>
          <p className="text-xs text-muted-foreground">
            {toApiError(responsesQuery.error).message}
          </p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void responsesQuery.refetch()}
            >
              {t.retry}
            </Button>
          </div>
        </div>
      ) : responses.length === 0 ? (
        <p data-testid="canned-responses-empty" className="text-xs text-muted-foreground">
          {t.settings.cannedResponsesEmpty}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {responses.map((response) => (
            <li
              key={response.id}
              data-testid={`canned-response-item-${response.id}`}
              className="flex items-start justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">{response.title}</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
                  {response.body}
                </p>
              </div>
              {canWrite && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid={`canned-response-edit-${response.id}`}
                    onClick={() => startEdit(response)}
                    title={t.settings.cannedResponseEditBtn}
                    aria-label={`${t.settings.cannedResponseEditBtn} ${response.title}`}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <Pencil className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid={`canned-response-delete-${response.id}`}
                    onClick={() => setDeleting(response)}
                    title={t.settings.cannedResponseDeleteBtn}
                    aria-label={`${t.settings.cannedResponseDeleteBtn} ${response.title}`}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {canWrite && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3 border-t border-border pt-4">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="canned-response-title"
              className="text-xs font-semibold text-foreground"
            >
              {t.settings.cannedResponseTitleLabel}
            </label>
            <input
              id="canned-response-title"
              type="text"
              data-testid="canned-response-title-input"
              value={title}
              maxLength={100}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t.settings.cannedResponseTitlePlaceholder}
              className="h-9 rounded-lg border border-border bg-transparent px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="canned-response-body"
              className="text-xs font-semibold text-foreground"
            >
              {t.settings.cannedResponseBodyLabel}
            </label>
            <textarea
              id="canned-response-body"
              data-testid="canned-response-body-input"
              value={body}
              rows={3}
              maxLength={4000}
              onChange={(event) => setBody(event.target.value)}
              placeholder={t.settings.cannedResponseBodyPlaceholder}
              className="rounded-lg border border-border bg-transparent px-2.5 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2">
            {editing && (
              <Button
                type="button"
                variant="outline"
                data-testid="canned-response-cancel-btn"
                onClick={resetForm}
              >
                <X className="size-4" />
                <span>{t.settings.cannedResponseCancelEditBtn}</span>
              </Button>
            )}
            <Button
              type="submit"
              disabled={saving || !title.trim() || !body.trim()}
              data-testid={editing ? 'canned-response-save-btn' : 'canned-response-add-btn'}
            >
              {saving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : editing ? (
                <Save className="size-4" />
              ) : (
                <Plus className="size-4" />
              )}
              <span>
                {editing ? t.settings.cannedResponseSaveEditBtn : t.settings.cannedResponseAddBtn}
              </span>
            </Button>
          </div>
        </form>
      )}

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t.settings.cannedResponseDeleteTitle}
        description={deleting ? t.settings.cannedResponseDeleteDesc(deleting.title) : undefined}
        className="sm:max-w-sm"
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => setDeleting(null)}>
            {t.cancel}
          </Button>
          <Button
            variant="destructive"
            data-testid="canned-response-confirm-delete-btn"
            disabled={deleteMutation.isPending}
            onClick={() => deleting && deleteMutation.mutate(deleting.id)}
          >
            {t.confirmDelete}
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
