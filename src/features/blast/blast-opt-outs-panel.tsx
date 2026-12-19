import {useEffect, useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {ChevronLeft, ChevronRight, Loader2, Plus, Trash2} from 'lucide-react';
import {toast} from 'sonner';
import {addBlastOptOut, deleteBlastOptOut, listBlastOptOuts} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {blastLastPageOffset, blastPageInfo} from '@/features/blast/blast-utils';
import {formatDate} from '@/lib/format';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';

/**
 * Opt-out list of the selected tenant: anyone here is excluded
 * from every campaign, even with an older opt-in in the CSV.
 * Super-admin only surface — every call carries tenant_id.
 */
const PAGE_SIZE = 50;

export function BlastOptOutsPanel({tenantId}: {tenantId: string}) {
  const {t, lang} = useI18n();
  const queryClient = useQueryClient();
  const [phone, setPhone] = useState('');
  const [offset, setOffset] = useState(0);

  // Paged contract {data, total, limit, offset}: page through the
  // full total instead of silently stopping at a server cap.
  const optOutsQuery = useQuery({
    queryKey: ['blast-opt-outs', tenantId, offset],
    queryFn: () => listBlastOptOuts(tenantId, PAGE_SIZE, offset),
  });
  const optOuts = optOutsQuery.data?.data ?? [];
  const optOutsTotal = optOutsQuery.data?.total ?? 0;
  const page = blastPageInfo(optOutsTotal, PAGE_SIZE, offset, optOuts.length);

  // Deleting the last row of a page steps back to the last page
  // with rows instead of stranding the operator on an empty page.
  useEffect(() => {
    if (optOutsQuery.data && offset > 0 && offset >= optOutsTotal) {
      setOffset(blastLastPageOffset(optOutsTotal, PAGE_SIZE));
    }
  }, [optOutsQuery.data, optOutsTotal, offset]);

  const invalidate = () => {
    void queryClient.invalidateQueries({queryKey: ['blast-opt-outs', tenantId]});
  };

  const addMutation = useMutation({
    mutationFn: (value: string) => addBlastOptOut(tenantId, value),
    onSuccess: () => {
      toast.success(t.blast.optOutAddedToast);
      setPhone('');
      setOffset(0);
      invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const deleteMutation = useMutation({
    mutationFn: (value: string) => deleteBlastOptOut(tenantId, value),
    onSuccess: (removal) => {
      // State the server outcome honestly (rounds 16-17): a
      // still-suppressed recipient is never a bare success, and
      // a refusal (removed=false) never claims a deletion. The
      // list always refetches so it matches what happened.
      if (removal.still_suppressed) {
        toast.warning(
          removal.removed
            ? t.blast.optOutRemovedStillSuppressedToast
            : t.blast.optOutNotRemovedStillSuppressedToast,
        );
      } else {
        toast.success(t.blast.optOutDeletedToast);
      }
      invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const handleAdd = (event: FormEvent) => {
    event.preventDefault();
    const value = phone.trim();
    if (value) addMutation.mutate(value);
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs leading-relaxed text-muted-foreground">{t.blast.optOutsHint}</p>

      <form onSubmit={handleAdd} className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-52 flex-1 flex-col gap-1.5">
            <Label htmlFor="blast-opt-out-phone">{t.blast.optOutPhone}</Label>
            <Input
              id="blast-opt-out-phone"
              dir="ltr"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={t.blast.optOutPhonePlaceholder}
            />
          </div>
          <Button type="submit" disabled={!phone.trim() || addMutation.isPending}>
            {addMutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Plus className="size-4" />
            )}
            <span>{t.blast.optOutAdd}</span>
        </Button>
      </form>

      {optOutsQuery.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : optOutsQuery.error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{t.blast.optOutsLoadError}</span>
          <Button variant="outline" size="sm" onClick={() => void optOutsQuery.refetch()}>
            {t.retry}
          </Button>
        </div>
      ) : optOutsTotal === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
          {t.blast.optOutsEmpty}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full min-w-[24rem] text-start text-sm">
            <thead className="bg-secondary text-secondary-foreground">
              <tr>
                <th className="px-3 py-2 text-start text-xs font-semibold">{t.blast.colPhone}</th>
                <th className="px-3 py-2 text-start text-xs font-semibold">{t.blast.optOutSource}</th>
                <th className="px-3 py-2 text-start text-xs font-semibold">{t.blast.optOutCreatedAt}</th>
                <th className="px-3 py-2" aria-label={t.deleteAction} />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {optOuts.map((optOut) => (
                <tr key={optOut.phone}>
                  <td dir="ltr" className="px-3 py-2 text-start tabular-nums">
                    {optOut.phone}
                  </td>
                  <td className="px-3 py-2">{optOut.source}</td>
                  <td className="px-3 py-2">{formatDate(optOut.created_at, lang)}</td>
                  <td className="px-3 py-2 text-end">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${t.deleteAction} — ${optOut.phone}`}
                        title={t.deleteAction}
                        disabled={deleteMutation.isPending}
                        onClick={() => {
                          if (window.confirm(t.blast.optOutDeleteConfirm(optOut.phone))) {
                            deleteMutation.mutate(optOut.phone);
                          }
                        }}
                      >
                        <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(page.hasPrev || page.hasNext) && (
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!page.hasPrev || optOutsQuery.isFetching}
            onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
          >
            {lang === 'ar' ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
            <span>{t.blast.prevPage}</span>
          </Button>
          <span dir="ltr" className="text-xs tabular-nums text-muted-foreground">
            {t.blast.pageRangeOf(page.from, page.to, page.total)}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!page.hasNext || optOutsQuery.isFetching}
            onClick={() => setOffset((value) => value + PAGE_SIZE)}
          >
            <span>{t.blast.nextPage}</span>
            {lang === 'ar' ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
          </Button>
        </div>
      )}
    </div>
  );
}
