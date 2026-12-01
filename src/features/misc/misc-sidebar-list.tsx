import {Loader2, PhoneOff} from 'lucide-react';
import {Button} from '@/components/ui/button';
import type {NewsletterMetadata} from '@/api/types';
import {MiscChannelRow} from '@/features/misc/misc-channel-row';
import type {MiscSidebarMode} from '@/features/misc/misc-sidebar-forms';
import type {StatusContactGroup} from '@/features/misc/status-helpers';
import {StatusGroupList} from '@/features/misc/status-workspace';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';

// Phase 6.2: sidebar list body moved verbatim from src/pages/misc.tsx — the
// status / following / discover / lookup / calls lists. The page keeps the
// queries, the directory + lookup mutations and the account selector; this
// component only renders the list for the active mode.
export function MiscSidebarList({
  mode,
  deviceId,
  deviceIsLoading,
  visibleStatusGroups,
  totalStatusGroupsCount,
  statusesIsLoading,
  statusesError,
  statusDeviceErrors,
  selectedStatusGroupKey,
  onSelectStatusGroup,
  followingIsLoading,
  followingError,
  visibleFollowed,
  dirResults,
  dirHasNext,
  dirNextCursor,
  isDirectoryPending,
  onLoadMoreDirectory,
  lookupResult,
  selectedChannel,
  liveJidSet,
  onSelectChannel,
  activeDeviceName,
  onShowCallsDetail,
}: {
  mode: MiscSidebarMode;
  deviceId: string;
  deviceIsLoading: boolean;
  visibleStatusGroups: StatusContactGroup[];
  totalStatusGroupsCount: number;
  statusesIsLoading: boolean;
  statusesError: unknown;
  statusDeviceErrors: Array<{device_id: string; display_name: string; message: string}>;
  selectedStatusGroupKey: string | null;
  onSelectStatusGroup: (key: string) => void;
  followingIsLoading: boolean;
  followingError: unknown;
  visibleFollowed: NewsletterMetadata[];
  dirResults: NewsletterMetadata[];
  dirHasNext: boolean;
  dirNextCursor: string | undefined;
  isDirectoryPending: boolean;
  onLoadMoreDirectory: () => void;
  lookupResult: NewsletterMetadata | null;
  selectedChannel: NewsletterMetadata | null;
  liveJidSet: Set<string>;
  onSelectChannel: (channel: NewsletterMetadata) => void;
  activeDeviceName: string;
  onShowCallsDetail: () => void;
}) {
  const {t} = useI18n();

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      {mode === 'status' ? (
        !deviceId && !deviceIsLoading ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">{t.deviceSelector.noDevicesTitle}</p>
            <p className="mt-1">{t.deviceSelector.noDevicesDesc}</p>
          </div>
        ) : (
          <StatusGroupList
            groups={visibleStatusGroups}
            totalGroupsCount={totalStatusGroupsCount}
            isLoading={statusesIsLoading}
            error={statusesError}
            deviceErrors={statusDeviceErrors}
            selectedGroupKey={selectedStatusGroupKey}
            onSelectGroup={onSelectStatusGroup}
          />
        )
      ) : deviceIsLoading ? (
        <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <span>{t.loading}</span>
        </div>
      ) : !deviceId ? (
        <div className="p-6 text-center text-xs text-muted-foreground">
          <p className="font-medium text-foreground">{t.deviceSelector.noDevicesTitle}</p>
          <p className="mt-1">{t.deviceSelector.noDevicesDesc}</p>
        </div>
      ) : mode === 'following' ? (
        followingIsLoading ? (
          <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span>{t.loading}</span>
          </div>
        ) : followingError ? (
          <div className="p-6 text-center text-xs text-destructive">
            {toApiError(followingError).message}
          </div>
        ) : visibleFollowed.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            {t.misc.followingEmpty}
          </div>
        ) : (
          <ul className="divide-y divide-border/60 space-y-0.5">
            {visibleFollowed.map((channel) => (
              <MiscChannelRow
                key={channel.id}
                channel={channel}
                isSelected={selectedChannel?.id === channel.id}
                isLive={liveJidSet.has(channel.id)}
                onSelect={() => onSelectChannel(channel)}
              />
            ))}
          </ul>
        )
      ) : mode === 'discover' ? (
        dirResults.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            {t.misc.discoverEmptyHint}
          </div>
        ) : (
          <div className="space-y-2">
            <ul className="divide-y divide-border/60 space-y-0.5">
              {dirResults.map((channel) => (
                <MiscChannelRow
                  key={channel.id}
                  channel={channel}
                  isSelected={selectedChannel?.id === channel.id}
                  isLive={liveJidSet.has(channel.id)}
                  onSelect={() => onSelectChannel(channel)}
                />
              ))}
            </ul>
            {dirHasNext && dirNextCursor && (
              <div className="flex justify-center pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isDirectoryPending}
                  onClick={onLoadMoreDirectory}
                >
                  {t.misc.loadMoreDirectory}
                </Button>
              </div>
            )}
          </div>
        )
      ) : mode === 'lookup' ? (
        lookupResult ? (
          <ul className="divide-y divide-border/60 space-y-0.5">
            <MiscChannelRow
              channel={lookupResult}
              isSelected={selectedChannel?.id === lookupResult.id}
              isLive={liveJidSet.has(lookupResult.id)}
              onSelect={() => onSelectChannel(lookupResult)}
            />
          </ul>
        ) : (
          <div className="p-6 text-center text-xs text-muted-foreground">
            {t.misc.lookupEmptyHint}
          </div>
        )
      ) : (
        <ul className="divide-y divide-border/60 space-y-0.5">
          <li>
            <button
              type="button"
              onClick={onShowCallsDetail}
              className="flex w-full cursor-pointer items-center gap-3 rounded-xl bg-secondary px-3 py-2.5 text-start"
            >
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <PhoneOff className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-medium text-foreground">
                  {t.misc.callRejectTitle}
                </p>
                <p className="truncate text-xs text-muted-foreground">{activeDeviceName}</p>
              </div>
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
