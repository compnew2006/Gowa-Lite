import type {NewsletterMetadata} from '@/api/types';
import {NewsletterAvatar} from '@/features/groups/newsletter-workspace-panel';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

// Phase 6.2: channel row moved verbatim from src/pages/misc.tsx
// (renderChannelRow). The page keeps the queries and selection state; this
// row only renders one followed/discovered/looked-up channel.
export function MiscChannelRow({
  channel,
  isSelected,
  isLive,
  onSelect,
}: {
  channel: NewsletterMetadata;
  isSelected: boolean;
  isLive: boolean;
  onSelect: () => void;
}) {
  const {t} = useI18n();
  const title = channel.thread_metadata?.name?.text?.trim() || channel.id;
  const subs = channel.thread_metadata?.subscribers_count ?? 0;
  const pictureUrl = channel.thread_metadata?.picture?.url || channel.thread_metadata?.preview?.url;

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          'flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors',
          isSelected ? 'bg-secondary' : 'hover:bg-secondary/60',
        )}
      >
        <NewsletterAvatar name={title} pictureUrl={pictureUrl} sizeClass="size-11" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[14.5px] font-medium text-foreground">{title}</span>
            <span className="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">
              {t.misc.subscribersCount(subs)}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {isLive && (
              <>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-live" />
                  <span>{t.misc.liveActiveBadge}</span>
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span dir="ltr" className="truncate font-mono">
              {channel.id}
            </span>
          </div>
        </div>
      </button>
    </li>
  );
}
