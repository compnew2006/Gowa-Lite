import {useQuery} from '@tanstack/react-query';
import {Star} from 'lucide-react';
import {getUserRatings} from '@/api/requests/users';
import type {User} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Skeleton} from '@/components/ui/skeleton';
import {formatDate, formatNumber} from '@/lib/format';
import {useI18n} from '@/lib/i18n';

export function UserRatingsDialog({ratingsUser, accountNameMap, onClose}: {
  ratingsUser: User;
  accountNameMap: Map<string, string>;
  onClose: () => void;
}) {
  const {lang, t} = useI18n();
  const userRatingDetailQuery = useQuery({
    queryKey: ['user-ratings-detail', ratingsUser.id],
    queryFn: () => getUserRatings(ratingsUser.id),
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t.users.ratingsDialogTitle(ratingsUser.display_name)}
      description={t.users.ratingsDialogDesc}
      className="sm:max-w-lg"
    >
      {userRatingDetailQuery.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : !userRatingDetailQuery.data ? (
        <div className="flex flex-wrap items-center gap-2 py-2">
          <p role="alert" className="text-sm text-destructive">{t.users.ratingsLoadError}</p>
          <Button variant="outline" size="sm" onClick={() => void userRatingDetailQuery.refetch()}>
            {t.refresh}
          </Button>
        </div>
      ) : (
        <div className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto pe-1">
          <dl className="grid grid-cols-2 gap-4 border-y border-border py-3">
            <div>
              <dt className="text-xs text-muted-foreground">{t.users.ratingsAverageLabel}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">
                {userRatingDetailQuery.data.average === null
                  ? '—'
                  : formatNumber(userRatingDetailQuery.data.average, lang, {maximumFractionDigits: 1})}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t.users.ratingsTotalLabel}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">
                {formatNumber(userRatingDetailQuery.data.count, lang, {maximumFractionDigits: 1})}
              </dd>
            </div>
          </dl>

          {userRatingDetailQuery.data.by_account.length > 0 && (
            <div>
              <h4 className="mb-1.5 text-sm font-medium text-foreground">
                {t.users.ratingsByAccountTitle}
              </h4>
              <ul className="divide-y divide-border rounded-lg border border-border px-3">
                {userRatingDetailQuery.data.by_account.map((acc) => (
                  <li
                    key={acc.device_id}
                    className="flex items-center justify-between gap-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {accountNameMap.get(acc.device_id) || acc.device_name}
                      </p>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {t.accounts.closeRatings.ratingsCountSuffix(acc.count)}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 font-medium tabular-nums">
                      <Star className="size-3.5 text-primary" aria-hidden />
                      <bdi>
                        {formatNumber(acc.average, lang, {maximumFractionDigits: 1})} / {formatNumber(5, lang, {maximumFractionDigits: 1})}
                      </bdi>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h4 className="mb-1.5 text-sm font-medium text-foreground">
              {t.users.ratingsRecentTitle}
            </h4>
            {userRatingDetailQuery.data.recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t.users.ratingsEmpty}</p>
            ) : (
              <ul className="divide-y divide-border">
                {userRatingDetailQuery.data.recent.map((rating) => (
                  <li
                    key={rating.id}
                    className="flex items-center justify-between gap-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {accountNameMap.get(rating.device_id) || rating.device_name}
                      </p>
                      <time
                        dateTime={rating.rated_at}
                        className="text-xs text-muted-foreground"
                      >
                        {formatDate(rating.rated_at, lang)}
                      </time>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 font-medium tabular-nums">
                      <Star className="size-3.5 text-primary" aria-hidden />
                      <bdi>
                        {formatNumber(rating.score, lang, {maximumFractionDigits: 1})} / {formatNumber(5, lang, {maximumFractionDigits: 1})}
                      </bdi>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}