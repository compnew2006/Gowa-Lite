import {useEffect, useMemo, useRef, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID, scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {
  CircleDashed,
  Compass,
  PhoneOff,
  Radio,
  RefreshCw,
  Search,
} from 'lucide-react';
import {toast} from 'sonner';
import {
  getNewsletterInfo,
  listDeviceNewsletters,
  listMiscStatuses,
  listNewsletterLiveUpdates,
  searchNewsletterDirectory,
} from '@/api/client';
import type {NewsletterMetadata, UnifiedNewsletterItem} from '@/api/types';
import {useActiveDevice} from '@/components/device-selector-bar';
import {
  GowaSetupNotice,
  isGowaConnectionError,
  SplitWorkspace,
  WorkspaceEmptyState,
} from '@/components/layout/split-workspace';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
import {AccountListSelect} from '@/features/accounts/account-list-select';
import {NewsletterWorkspacePanel} from '@/features/groups/newsletter-workspace-panel';
import {MiscCallsDetail} from '@/features/misc/misc-calls-detail';
import {MiscSidebarForms, type MiscSidebarMode} from '@/features/misc/misc-sidebar-forms';
import {MiscSidebarList} from '@/features/misc/misc-sidebar-list';
import {filterStatusGroups, groupStatusesByContact} from '@/features/misc/status-helpers';
import {StatusDetailPanel} from '@/features/misc/status-workspace';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {matchesNormalizedQuery} from '@/lib/phone';
import {cn} from '@/lib/utils';
import {hasUserAnyPermission, hasUserPermission, useAuthStore} from '@/stores/auth';

const SIDEBAR_STORAGE_KEY = 'gowa-lite:misc-sidebar-width';

export default function MiscPage() {
  const {lang, t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const canViewStatuses = hasUserPermission(user, 'misc:status.read');
  const canManageChannels = hasUserPermission(user, 'misc:channels.manage');
  const canRejectCalls = hasUserPermission(user, 'misc:calls.reject');
  const canViewSettings = hasUserAnyPermission(user, ['settings:read', 'settings:write']);
  const queryClient = useQueryClient();

  const deviceState = useActiveDevice();
  const deviceId = deviceState.selectedDeviceId;
  const connectionId = deviceState.selectedConnectionId;
  const activeDevice = deviceState.selectedDevice;
  const latestDeviceIdRef = useRef(deviceId);
  latestDeviceIdRef.current = deviceId;

  const allowedTabs = useMemo(() => {
    const list: Array<{id: MiscSidebarMode; label: string; icon: typeof CircleDashed}> = [];
    if (canViewStatuses) {
      list.push({id: 'status', label: t.misc.tabStatus, icon: CircleDashed});
    }
    if (canManageChannels) {
      list.push(
        {id: 'following', label: t.misc.tabFollowing, icon: Radio},
        {id: 'discover', label: t.misc.tabDiscover, icon: Compass},
        {id: 'lookup', label: t.misc.tabLookup, icon: Search},
      );
    }
    if (canRejectCalls) {
      list.push({id: 'calls', label: t.misc.tabCalls, icon: PhoneOff});
    }
    return list;
  }, [canManageChannels, canRejectCalls, canViewStatuses, t.misc]);

  const [mode, setMode] = useState<MiscSidebarMode>(() => allowedTabs[0]?.id ?? 'status');

  useEffect(() => {
    if (allowedTabs.length > 0 && !allowedTabs.some((tab) => tab.id === mode)) {
      setMode(allowedTabs[0].id);
    }
  }, [allowedTabs, mode]);
  const [statusSearch, setStatusSearch] = useState('');
  const [selectedStatusGroupKey, setSelectedStatusGroupKey] = useState<string | null>(null);
  const [followingSearch, setFollowingSearch] = useState('');
  const [selectedChannel, setSelectedChannel] = useState<NewsletterMetadata | null>(null);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Discover state
  const [dirView, setDirView] = useState('RECOMMENDED');
  const [dirSearch, setDirSearch] = useState('');
  const [dirCountries, setDirCountries] = useState('');
  const [dirCategories, setDirCategories] = useState('');
  const [dirResults, setDirResults] = useState<NewsletterMetadata[]>([]);
  const [dirNextCursor, setDirNextCursor] = useState<string | undefined>(undefined);
  const [dirHasNext, setDirHasNext] = useState(false);

  // Direct channel lookup state
  const [lookupInput, setLookupInput] = useState('');
  const [lookupResult, setLookupResult] = useState<NewsletterMetadata | null>(null);

  // Status tab shows the single active account only, like every other
  // misc tab: the server scopes the fetch to that device.
  // Task 2.7 (U13): keys are tagged with the scoped pair, and the
  // fetches name the connection — the same device id on two gateways
  // must not share one cached list or fetch the wrong gateway's data.
  const statusesKey = scopedDeviceKey(connectionId, deviceId);
  const statusesQuery = useQuery({
    queryKey: ['misc-statuses', statusesKey],
    queryFn: () => listMiscStatuses(deviceId ? [statusesKey] : []),
    enabled: canViewStatuses && mode === 'status' && Boolean(deviceId),
    retry: 1,
    refetchInterval: 60_000,
  });

  const isChannelTab = mode === 'following' || mode === 'discover' || mode === 'lookup';

  const followingQuery = useQuery({
    queryKey: ['newsletters', statusesKey],
    queryFn: () => listDeviceNewsletters(deviceId, connectionId),
    enabled: Boolean(deviceId) && canManageChannels && isChannelTab,
    retry: 1,
  });

  const liveUpdatesQuery = useQuery({
    queryKey: ['newsletter-live-updates', statusesKey],
    queryFn: () => listNewsletterLiveUpdates(deviceId, connectionId),
    enabled: Boolean(deviceId) && canManageChannels && isChannelTab,
    retry: false,
  });

  const directoryMutation = useMutation({
    mutationFn: ({cursor, append}: {cursor?: string; append: boolean}) => {
      const targetDeviceId = deviceId;
      return searchNewsletterDirectory(targetDeviceId, {
        view: dirView || undefined,
        search_text: dirSearch.trim() || undefined,
        country_codes: dirCountries.trim() || undefined,
        categories: dirCategories.trim() || undefined,
        cursor,
        limit: 20,
      }).then((res) => ({res, append, targetDeviceId}));
    },
    onSuccess: ({res, append, targetDeviceId}) => {
      if (targetDeviceId !== latestDeviceIdRef.current) return;
      setDirResults((prev) => {
        if (!append) return res.data;
        const seen = new Set(prev.map((n) => n.id));
        const merged = [...prev];
        for (const item of res.data) {
          if (!seen.has(item.id)) merged.push(item);
        }
        return merged;
      });
      setDirNextCursor(res.page_info?.end_cursor);
      setDirHasNext(Boolean(res.page_info?.has_next_page && res.page_info?.end_cursor));
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const lookupChannelMutation = useMutation({
    mutationFn: () => {
      const targetDeviceId = deviceId;
      const val = lookupInput.trim();
      const isInvite = val.includes('http') || !val.includes('@');
      return getNewsletterInfo(
        targetDeviceId,
        isInvite ? {invite: val} : {newsletter_id: val},
      ).then((res) => ({res, targetDeviceId}));
    },
    onSuccess: ({res, targetDeviceId}) => {
      if (targetDeviceId !== latestDeviceIdRef.current) return;
      setLookupResult(res);
      if (res) {
        setSelectedChannel(res);
        setMobileShowDetail(true);
      }
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const statusGroups = useMemo(
    () => groupStatusesByContact(statusesQuery.data?.data ?? []),
    [statusesQuery.data?.data],
  );

  const visibleStatusGroups = useMemo(
    () => filterStatusGroups(statusGroups, deviceId || 'all', statusSearch),
    [statusGroups, deviceId, statusSearch],
  );

  const selectedStatusGroup = useMemo(
    () => statusGroups.find((group) => group.key === selectedStatusGroupKey) ?? null,
    [statusGroups, selectedStatusGroupKey],
  );

  const followedNewsletters = useMemo(() => followingQuery.data ?? [], [followingQuery.data]);
  const followedIds = useMemo(
    () => new Set(followedNewsletters.map((n) => n.id)),
    [followedNewsletters],
  );
  const liveJidSet = useMemo(
    () => new Set((liveUpdatesQuery.data ?? []).map((s) => s.jid)),
    [liveUpdatesQuery.data],
  );

  const visibleFollowed = useMemo(() => {
    if (!followingSearch.trim()) return followedNewsletters;
    return followedNewsletters.filter((ch) =>
      matchesNormalizedQuery(
        [
          ch.thread_metadata?.name?.text,
          ch.thread_metadata?.description?.text,
          ch.id,
        ],
        followingSearch,
      ),
    );
  }, [followedNewsletters, followingSearch]);

  const workspaceItem = useMemo<UnifiedNewsletterItem | null>(() => {
    if (!selectedChannel || !deviceId) return null;
    const title = selectedChannel.thread_metadata?.name?.text?.trim() || selectedChannel.id;
    return {
      kind: 'newsletter',
      connection_id: TRANSITIONAL_CONNECTION_ID,
      device_id: deviceId,
      device_display_name:
        activeDevice?.resolved_name || activeDevice?.alias || activeDevice?.display_name || deviceId,
      device_state: activeDevice?.state ?? 'disconnected',
      jid: selectedChannel.id,
      name: title,
      subscribers_count: selectedChannel.thread_metadata?.subscribers_count ?? 0,
      live_active: liveJidSet.has(selectedChannel.id),
      newsletter: selectedChannel,
    };
  }, [activeDevice, deviceId, liveJidSet, selectedChannel]);

  const deviceErr = deviceState.error ? toApiError(deviceState.error) : null;
  if (deviceErr && isGowaConnectionError(deviceErr)) {
    return (
      <GowaSetupNotice
        apiErr={deviceErr}
        isAdmin={canViewSettings}
        onRetry={() => void deviceState.refetch()}
      />
    );
  }

  const showDetailOnMobile =
    mobileShowDetail &&
    (mode === 'calls' ||
      (mode === 'status' ? Boolean(selectedStatusGroup) : Boolean(workspaceItem)));

  const detailNode =
    mode === 'status' ? (
      selectedStatusGroup ? (
        <StatusDetailPanel
          key={selectedStatusGroup.key}
          group={selectedStatusGroup}
          onBack={() => setMobileShowDetail(false)}
        />
      ) : null
    ) : mode === 'calls' && deviceId ? (
      <MiscCallsDetail
        deviceId={deviceId}
        deviceName={activeDevice?.resolved_name || activeDevice?.display_name || deviceId}
        onBack={() => setMobileShowDetail(false)}
      />
    ) : workspaceItem ? (
      <NewsletterWorkspacePanel
        key={`${workspaceItem.device_id}::${workspaceItem.jid}`}
        item={workspaceItem}
        isFollowed={followedIds.has(workspaceItem.jid)}
        onBack={() => {
          setMobileShowDetail(false);
          if (mode === 'following' && !followedIds.has(workspaceItem.jid)) {
            setSelectedChannel(null);
          }
        }}
        onChanged={() => {
          void queryClient.invalidateQueries({queryKey: ['newsletters', statusesKey]});
          void queryClient.invalidateQueries({queryKey: ['newsletter-live-updates', statusesKey]});
          void queryClient.invalidateQueries({queryKey: ['unified-groups']});
        }}
      />
    ) : null;

  return (
    <SplitWorkspace
      storageKey={SIDEBAR_STORAGE_KEY}
      showDetailOnMobile={showDetailOnMobile}
      sidebar={
        <div className="flex h-full min-h-0 flex-col bg-card">
          {/* 58px Sidebar Header */}
          <div className="flex h-[58px] shrink-0 items-center justify-between gap-2 px-4">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-xl font-bold tracking-tight text-foreground">
                {t.misc.pageTitle}
              </h1>
              {mode === 'status' ? (
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  {statusesQuery.data?.data.length ?? 0}
                </span>
              ) : (
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  {followedNewsletters.length}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                void deviceState.refetch();
                if (mode === 'status') {
                  void statusesQuery.refetch();
                } else if (deviceId) {
                  void followingQuery.refetch();
                  void liveUpdatesQuery.refetch();
                }
              }}
              disabled={
                deviceState.isFetching ||
                followingQuery.isFetching ||
                statusesQuery.isFetching
              }
              title={t.refresh}
              aria-label={t.refresh}
              className="flex size-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw
                className={cn(
                  'size-4',
                  (deviceState.isFetching ||
                    followingQuery.isFetching ||
                    statusesQuery.isFetching) &&
                    'animate-spin',
                )}
              />
            </button>
          </div>

          {/* Account List & Mode Pills */}
          <div className="flex flex-col gap-2.5 border-b border-border/60 px-3 pb-3">
            {deviceState.isLoading ? (
              <div className="space-y-0.5" aria-busy="true">
                {Array.from({length: 3}).map((_, index) => (
                  <Skeleton key={index} className="h-14 w-full" />
                ))}
              </div>
            ) : deviceState.error ? (
              <p className="text-[11px] text-destructive">
                {toApiError(deviceState.error).message}
              </p>
            ) : deviceState.devices.length === 0 ? (
              <div className="text-xs text-muted-foreground">
                <p className="font-medium text-foreground">{t.deviceSelector.noDevicesTitle}</p>
                <p className="mt-0.5">{t.deviceSelector.noDevicesDesc}</p>
              </div>
            ) : (
              <AccountListSelect
                devices={deviceState.devices}
                selectedDeviceId={deviceId}
                selectedConnectionId={deviceState.selectedConnectionId}
                onSelectDevice={(id) => {
                  deviceState.setSelectedDeviceId(id);
                  setSelectedStatusGroupKey(null);
                  setSelectedChannel(null);
                  setDirResults([]);
                  setLookupResult(null);
                  setMobileShowDetail(false);
                }}
              />
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              {allowedTabs.map((tab) => {
                const Icon = tab.icon;
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setMode(tab.id);
                      if (tab.id === 'calls') {
                        setMobileShowDetail(true);
                      } else if (tab.id === 'status') {
                        setMobileShowDetail(Boolean(selectedStatusGroupKey));
                      } else {
                        setMobileShowDetail(Boolean(selectedChannel));
                      }
                    }}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
                      active
                        ? 'bg-accent text-accent-foreground'
                        : 'bg-secondary text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Icon className="size-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <MiscSidebarForms
              mode={mode}
              statusSearch={statusSearch}
              onStatusSearchChange={setStatusSearch}
              followingSearch={followingSearch}
              onFollowingSearchChange={setFollowingSearch}
              lookupInput={lookupInput}
              onLookupInputChange={setLookupInput}
              onLookupSubmit={() => lookupChannelMutation.mutate()}
              isLookupPending={lookupChannelMutation.isPending}
              deviceId={deviceId}
            />

            {mode === 'discover' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!deviceId) return;
                  directoryMutation.mutate({append: false});
                }}
                className="space-y-2 pt-0.5"
              >
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    aria-label={t.misc.directoryViewLabel}
                    value={dirView}
                    onChange={(e) => setDirView(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <option value="RECOMMENDED">{t.misc.viewRecommended}</option>
                    <option value="TRENDING">{t.misc.viewTrending}</option>
                    <option value="POPULAR">{t.misc.viewPopular}</option>
                    <option value="NEW">{t.misc.viewNew}</option>
                    <option value="FEATURED">{t.misc.viewFeatured}</option>
                  </select>
                  <Input
                    dir="ltr"
                    className="h-8 text-xs"
                    value={dirCountries}
                    onChange={(e) => setDirCountries(e.target.value)}
                    placeholder={t.misc.directoryCountryPlaceholder}
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <Input
                    className="h-8 text-xs"
                    value={dirSearch}
                    onChange={(e) => setDirSearch(e.target.value)}
                    placeholder={t.misc.directorySearchPlaceholder}
                  />
                  <Input
                    dir="ltr"
                    className="h-8 text-xs"
                    value={dirCategories}
                    onChange={(e) => setDirCategories(e.target.value)}
                    placeholder={t.misc.directoryCategoryPlaceholder}
                  />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  className="w-full"
                  disabled={!deviceId || directoryMutation.isPending}
                >
                  <Compass className="size-3.5" />
                  <span>
                    {directoryMutation.isPending ? t.loading : t.misc.searchDirectoryBtn}
                  </span>
                </Button>
              </form>
            )}

          </div>

          <MiscSidebarList
            mode={mode}
            deviceId={deviceId}
            deviceIsLoading={deviceState.isLoading}
            visibleStatusGroups={visibleStatusGroups}
            totalStatusGroupsCount={statusGroups.length}
            statusesIsLoading={statusesQuery.isLoading || deviceState.isLoading}
            statusesError={statusesQuery.error}
            statusDeviceErrors={statusesQuery.data?.device_errors ?? []}
            selectedStatusGroupKey={selectedStatusGroupKey}
            onSelectStatusGroup={(key) => {
              setSelectedStatusGroupKey(key);
              setMobileShowDetail(true);
            }}
            followingIsLoading={followingQuery.isLoading}
            followingError={followingQuery.error}
            visibleFollowed={visibleFollowed}
            dirResults={dirResults}
            dirHasNext={dirHasNext}
            dirNextCursor={dirNextCursor}
            isDirectoryPending={directoryMutation.isPending}
            onLoadMoreDirectory={() =>
              directoryMutation.mutate({cursor: dirNextCursor, append: true})
            }
            lookupResult={lookupResult}
            selectedChannel={selectedChannel}
            liveJidSet={liveJidSet}
            onSelectChannel={(channel) => {
              setSelectedChannel(channel);
              setMobileShowDetail(true);
            }}
            activeDeviceName={activeDevice?.resolved_name || activeDevice?.display_name || deviceId}
            onShowCallsDetail={() => setMobileShowDetail(true)}
          />
        </div>
      }
      detail={detailNode}
      emptyState={
        mode === 'status' ? (
          <WorkspaceEmptyState
            icon={CircleDashed}
            title={t.misc.selectStatusPrompt}
            hint={t.misc.selectStatusHint}
          />
        ) : (
          <WorkspaceEmptyState
            icon={Radio}
            title={t.misc.selectChannelPrompt}
            hint={t.misc.selectChannelHint}
          />
        )
      }
    />
  );
}
