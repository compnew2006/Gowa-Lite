import {Search} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {useI18n} from '@/lib/i18n';

export type MiscSidebarMode = 'status' | 'following' | 'discover' | 'lookup' | 'calls';

// Phase 6.2: mode search/lookup forms moved verbatim from src/pages/misc.tsx.
// The discover directory form stays in the page: tests pin the single
// <select> (directory view) in src/pages/misc.tsx itself. The page keeps the
// directory + lookup mutations; this component only renders the forms.
export function MiscSidebarForms({
  mode,
  statusSearch,
  onStatusSearchChange,
  followingSearch,
  onFollowingSearchChange,
  lookupInput,
  onLookupInputChange,
  onLookupSubmit,
  isLookupPending,
  deviceId,
}: {
  mode: MiscSidebarMode;
  statusSearch: string;
  onStatusSearchChange: (value: string) => void;
  followingSearch: string;
  onFollowingSearchChange: (value: string) => void;
  lookupInput: string;
  onLookupInputChange: (value: string) => void;
  onLookupSubmit: () => void;
  isLookupPending: boolean;
  deviceId: string;
}) {
  const {t} = useI18n();

  return (
    <>
      {mode === 'status' && (
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={statusSearch}
            onChange={(e) => onStatusSearchChange(e.target.value)}
            placeholder={t.misc.statusSearchPlaceholder}
            className="h-9 w-full rounded-full bg-secondary ps-10 pe-4 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>
      )}

      {mode === 'following' && (
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={followingSearch}
            onChange={(e) => onFollowingSearchChange(e.target.value)}
            placeholder={t.misc.directorySearchPlaceholder}
            className="h-9 w-full rounded-full bg-secondary ps-10 pe-4 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>
      )}

      {mode === 'lookup' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!deviceId || !lookupInput.trim()) return;
            onLookupSubmit();
          }}
          className="flex items-center gap-1.5 pt-0.5"
        >
          <Input
            dir="ltr"
            className="h-8 min-w-0 flex-1 text-xs"
            value={lookupInput}
            onChange={(e) => onLookupInputChange(e.target.value)}
            placeholder={t.misc.lookupChannelPlaceholder}
            required
          />
          <Button
            type="submit"
            size="sm"
            disabled={!deviceId || isLookupPending || !lookupInput.trim()}
          >
            <Search className="size-3.5" />
            <span>{t.misc.lookupChannelBtn}</span>
          </Button>
        </form>
      )}
    </>
  );
}
