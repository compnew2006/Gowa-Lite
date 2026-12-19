import {useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Loader2, Plus, Trash2} from 'lucide-react';
import {toast} from 'sonner';
import {addBlastOptOut, deleteBlastOptOut, listBlastOptOuts} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {formatDate} from '@/lib/format';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';

/**
 * Opt-out list: anyone here is excluded from every campaign, even
 * with an older opt-in in the CSV. Reading needs blast:read (the
 * page gate); adding/removing needs blast:manage.
 */
export function BlastOptOutsPanel({canManage}: {canManage: boolean}) {
  const {t, lang} = useI18n();
  const queryClient = useQueryClient();
  const [phone, setPhone] = useState('');

  const optOutsQuery = useQuery({
    queryKey: ['blast-opt-outs'],
    queryFn: listBlastOptOuts,
  });
  const optOuts = optOutsQuery.data ?? [];

  const invalidate = () => {
    void queryClient.invalidateQueries({queryKey: ['blast-opt-outs']});
  };

  const addMutation = useMutation({
    mutationFn: (value: string) => addBlastOptOut(value),
    onSuccess: () => {
      toast.success(t.blast.optOutAddedToast);
      setPhone('');
      invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const deleteMutation = useMutation({
    mutationFn: (value: string) => deleteBlastOptOut(value),
    onSuccess: () => {
      toast.success(t.blast.optOutDeletedToast);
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

      {canManage && (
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
      )}

      {optOutsQuery.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : optOutsQuery.error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{t.blast.optOutsLoadError}</span>
          <Button variant="outline" size="sm" onClick={() => void optOutsQuery.refetch()}>
            {t.retry}
          </Button>
        </div>
      ) : optOuts.length === 0 ? (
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
                {canManage && <th className="px-3 py-2" aria-label={t.deleteAction} />}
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
                  {canManage && (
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
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
