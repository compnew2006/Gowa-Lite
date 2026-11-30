import {cn} from '@/lib/utils';

// Stage 6 (multi-gateway): the connection badge. Text, never colour alone —
// two accounts can share a display name (same device id on two
// connections), so the connection name is what tells them apart. The full
// name is always in `title` because the badge truncates.
export function ConnectionBadge({
  connectionName,
  className,
}: {
  connectionName?: string | null;
  className?: string;
}) {
  if (!connectionName) return null;
  return (
    <span
      title={connectionName}
      className={cn(
        'inline-flex min-w-0 max-w-[120px] shrink-0 items-center truncate rounded-full border border-border bg-muted/60 px-1.5 py-px text-[10.5px] font-medium text-muted-foreground',
        className,
      )}
    >
      {connectionName}
    </span>
  );
}
