import {cn} from '@/lib/utils';

export function Skeleton({className}: {className?: string}) {
  return <div className={cn('skeleton-shimmer animate-pulse rounded-lg bg-muted', className)} />;
}
