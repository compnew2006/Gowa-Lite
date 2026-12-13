import {useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode} from 'react';
import {CheckSquare, Heart, ListFilter, MessageSquarePlus, RefreshCw, Search} from 'lucide-react';
import {scopedDeviceKey} from '../../../shared/gateway-identity.ts';
import {
  MIXED_CONNECTION_FILTER_VALUE,
  connectionFilterValue,
} from '@/lib/connection-filter';
import type {
  AccountSummary,
  ChatListSummary,
  UnifiedChatTab,
  UnifiedTabCounts,
} from '@/api/types';
import {AccountMultiSelect} from '@/features/accounts/account-multi-select';
import {BulkActionBar} from '@/features/chat/bulk-action-bar';
import {BulkAssignDialog, type BulkAssignDevicePair} from '@/features/chat/bulk-assign-dialog';
import type {BulkLifecycleAction} from '@/features/chat/use-inbox-controller';
import {formatNumber} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';
import {useAuthStore} from '@/stores/auth';

/**
 * Header + tabs + search/filter strip of ChatList (including the bulk
 * action bar and bulk-assign dialog, which live inside the strip).
 * Moved verbatim out of chat-list.tsx; same props, same DOM.
 */
export function ChatListToolbar({
  headerTitle,
  headerActions,
  canBulk,
  bulkMode,
  onToggleBulkMode,
  onOpenNewChat,
  onRefresh,
  isFetching,
  activeTab,
  tabCounts,
  canViewAll,
  onTabChange,
  assignedToFilter,
  onAssignedToFilterChange,
  search,
  onSearchChange,
  hasMedia,
  onHasMediaChange,
  chatLists,
  accounts,
  selectedDeviceIds,
  onSelectedDeviceIdsChange,
  unreadOnly,
  setUnreadOnly,
  favouritesOnly,
  setFavouritesOnly,
  selectedListId,
  setSelectedListId,
  isAllFilterReset,
  showAccountFilter,
  resetAllFilters,
  selectedBulkCount,
  canAssign,
  canClose,
  isBulkPending,
  onRunBulk,
  onOpenBulkAssign,
  onSelectAllVisible,
  onCancelBulk,
  bulkAssignOpen,
  setBulkAssignOpen,
  bulkAssignDevicePairs,
  onBulkAssignConfirm,
}: {
  headerTitle?: string;
  headerActions?: ReactNode;
  canBulk: boolean;
  bulkMode: boolean;
  onToggleBulkMode: () => void;
  onOpenNewChat?: () => void;
  onRefresh: () => void;
  isFetching: boolean;
  activeTab?: UnifiedChatTab;
  tabCounts?: UnifiedTabCounts;
  canViewAll?: boolean;
  onTabChange?: (tab: UnifiedChatTab) => void;
  assignedToFilter?: 'all' | 'me';
  onAssignedToFilterChange?: (filter: 'all' | 'me') => void;
  search: string;
  onSearchChange: (value: string) => void;
  hasMedia: boolean;
  onHasMediaChange: (value: boolean) => void;
  chatLists: ChatListSummary[];
  accounts: AccountSummary[];
  selectedDeviceIds: string[];
  onSelectedDeviceIdsChange: (deviceIds: string[]) => void;
  unreadOnly: boolean;
  setUnreadOnly: (value: boolean | ((prev: boolean) => boolean)) => void;
  favouritesOnly: boolean;
  setFavouritesOnly: (value: boolean | ((prev: boolean) => boolean)) => void;
  selectedListId: number | null;
  setSelectedListId: (value: number | null) => void;
  isAllFilterReset: boolean;
  showAccountFilter: boolean;
  resetAllFilters: () => void;
  selectedBulkCount: number;
  canAssign: boolean;
  canClose: boolean;
  isBulkPending: boolean;
  onRunBulk: (action: BulkLifecycleAction) => void;
  onOpenBulkAssign: () => void;
  onSelectAllVisible: () => void;
  onCancelBulk: () => void;
  bulkAssignOpen: boolean;
  setBulkAssignOpen: (open: boolean) => void;
  // Review fix (2.7 residue): tagged (connection, device) pairs — the
  // dialog's assignable-agent list is per pair.
  bulkAssignDevicePairs: BulkAssignDevicePair[];
  onBulkAssignConfirm: (targetUserId: number, note?: string) => void;
}) {
  const {isRtl, lang, t} = useI18n();
  const user = useAuthStore((s) => s.user);
  // Stage 6 (multi-gateway): the connection filter drives the existing
  // pair filter — picking a connection selects that connection's device
  // pairs, "All" clears the selection, so chats and devices filter
  // together and the filter lives in the query key as pairs. The selected
  // connection is derived from the pair selection (no new state).
  const connections = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of accounts) {
      if (acc.connection_id && !map.has(acc.connection_id)) {
        map.set(acc.connection_id, acc.connection_name ?? acc.connection_id);
      }
    }
    return [...map.entries()].map(([id, name]) => ({id, name}));
  }, [accounts]);
  // Task 2.11 (U15): derived from the pair selection via the shared
  // helper — when the selection spans two gateways the value is the
  // '__mixed__' sentinel, not '' (which the dropdown renders as
  // "All connections" while the list is actually filtered).
  const selectedConnectionId = useMemo(
    () => connectionFilterValue(selectedDeviceIds),
    [selectedDeviceIds],
  );
  const handleConnectionFilterChange = (connectionId: string) => {
    // The mixed option is disabled and never selectable; guard anyway so
    // a programmatic value can never wipe the mixed selection.
    if (connectionId === MIXED_CONNECTION_FILTER_VALUE) return;
    if (!connectionId) {
      onSelectedDeviceIdsChange([]);
      return;
    }
    onSelectedDeviceIdsChange(
      accounts
        .filter((acc) => acc.connection_id === connectionId)
        .map((acc) => scopedDeviceKey(acc.connection_id as string, acc.id)),
    );
  };
  const tabRefs = useRef<Partial<Record<UnifiedChatTab, HTMLButtonElement | null>>>({});
  const availableTabs = useMemo(() => {
    const list: Array<{id: UnifiedChatTab; label: string; count?: number}> = [];
    if (canViewAll) {
      list.push({id: 'all', label: t.chats.tabAll, count: tabCounts?.all});
    }
    list.push({id: 'me', label: t.chats.tabMe, count: tabCounts?.me});
    list.push({id: 'open', label: t.chats.tabOpen, count: tabCounts?.open});
    list.push({id: 'pending', label: t.chats.tabPending, count: tabCounts?.pending});
    list.push({id: 'closed', label: t.chats.tabClosed, count: tabCounts?.closed});
    return list;
  }, [
    canViewAll,
    t.chats.tabAll,
    t.chats.tabClosed,
    t.chats.tabMe,
    t.chats.tabOpen,
    t.chats.tabPending,
    tabCounts,
  ]);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (availableTabs.length <= 1 || !onTabChange) return;
    let nextIndex = -1;
    const prevKey = isRtl ? 'ArrowRight' : 'ArrowLeft';
    const nextKey = isRtl ? 'ArrowLeft' : 'ArrowRight';
    if (event.key === nextKey) {
      nextIndex = (currentIndex + 1) % availableTabs.length;
    } else if (event.key === prevKey) {
      nextIndex = (currentIndex - 1 + availableTabs.length) % availableTabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = availableTabs.length - 1;
    }
    if (nextIndex !== -1) {
      event.preventDefault();
      const targetTab = availableTabs[nextIndex];
      onTabChange(targetTab.id);
      tabRefs.current[targetTab.id]?.focus();
    }
  };

  return (
    <>
      {/* Top Sidebar Header */}
      {headerTitle && (
        <div className="@container flex h-[58px] shrink-0 items-center justify-between gap-2 px-3">
          <h1 className="min-w-0 truncate text-lg font-bold tracking-tight text-foreground sm:text-xl @max-[340px]:text-[15px]">
            {headerTitle}
          </h1>
          <div className="flex shrink-0 items-center gap-1">
            {canBulk && (
              <button
                type="button"
                onClick={onToggleBulkMode}
                aria-pressed={bulkMode}
                title={bulkMode ? t.chats.bulkCancelSelect : t.chats.bulkSelectToggle}
                aria-label={bulkMode ? t.chats.bulkCancelSelect : t.chats.bulkSelectToggle}
                className={cn(
                  'flex size-9 cursor-pointer @max-[340px]:size-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  bulkMode
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                <CheckSquare className="size-4" />
              </button>
            )}
            {onOpenNewChat && (
              <button
                type="button"
                onClick={onOpenNewChat}
                title={t.chats.newChatBtn}
                aria-label={t.chats.newChatBtn}
                className="flex size-9 cursor-pointer @max-[340px]:size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <MessageSquarePlus className="size-4" />
              </button>
            )}
            {headerActions}
            <button
              type="button"
              onClick={onRefresh}
              disabled={isFetching}
              title={t.chats.refreshChatsTitle}
              aria-label={t.chats.refreshChatsTitle}
              className="flex size-9 cursor-pointer @max-[340px]:size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              <RefreshCw className={cn('size-4', isFetching && 'animate-spin')} />
            </button>
          </div>
        </div>
      )}

      {/* Tabs, Search & Filter Strip — the bottom hairline matches the
          filter strips on the accounts / groups / account / misc sidebars
          (VIS-SEP-01): the strip ends, the list begins. */}
      <div
        className={cn('flex flex-col gap-2 border-b border-border/60 px-3 pb-2', !headerTitle && 'pt-3')}
        data-testid="chat-list-filter-strip"
      >

        {activeTab && onTabChange && (
          <div
            role="tablist"
            aria-label={t.chats.tabsLabel}
            className="flex flex-nowrap items-center justify-between gap-0.5 border-b border-border/80 pb-1.5"
          >
            {availableTabs.map((tabItem, idx) => {
              const isActive = activeTab === tabItem.id;
              return (
                <button
                  key={tabItem.id}
                  ref={(el) => {
                    tabRefs.current[tabItem.id] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => onTabChange(tabItem.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={cn(
                    'flex min-w-0 cursor-pointer items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                    isActive
                      ? 'bg-accent text-accent-foreground font-semibold'
                      : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground',
                  )}
                >
                  <span className="truncate">{tabItem.label}</span>
                  {typeof tabItem.count === 'number' && tabItem.count > 0 && (
                    <span
                      className={cn(
                        'text-[11px] font-semibold tabular-nums',
                        isActive ? 'text-accent-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {formatNumber(tabItem.count, lang)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {activeTab === 'open' && canViewAll && onAssignedToFilterChange && (
          <div className="flex items-center gap-1 rounded-lg bg-secondary/60 p-1 text-xs">
            <button
              type="button"
              onClick={() => onAssignedToFilterChange('all')}
              className={cn(
                'flex-1 cursor-pointer rounded-md px-2 py-1 font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                assignedToFilter === 'all'
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t.chats.meFilterAllAssigned}
            </button>
            <button
              type="button"
              onClick={() => onAssignedToFilterChange('me')}
              className={cn(
                'flex-1 cursor-pointer rounded-md px-2 py-1 font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                assignedToFilter === 'me'
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t.chats.meFilterMineOnly}
            </button>
          </div>
        )}

        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            aria-label={t.chats.searchChatsAria}
            placeholder={t.chats.searchChatsPlaceholder}
            className="h-9 w-full rounded-full bg-secondary ps-10 pe-4 text-sm text-foreground placeholder:text-muted-foreground transition-colors hover:bg-muted focus-visible:bg-card focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>

        <div
          role="group"
          aria-label={t.chats.displayFiltersLabel}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
            {t.chats.displayFiltersLabel}:
          </span>
          <button
            type="button"
            onClick={() => {
              onHasMediaChange(false);
              resetAllFilters();
              onSelectedDeviceIdsChange([]);
            }}
            className={cn(
              'h-8 cursor-pointer rounded-full border px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              isAllFilterReset
                ? 'border-primary/25 bg-accent text-accent-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
            )}
          >
            {t.chats.displayFiltersAll}
          </button>

          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly((prev) => !prev)}
            className={cn(
              'inline-flex h-8 cursor-pointer items-center rounded-full border px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              unreadOnly
                ? 'border-primary/25 bg-accent text-accent-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
            )}
          >
            {t.chats.unreadOnly}
          </button>

          <button
            type="button"
            aria-pressed={favouritesOnly}
            onClick={() => setFavouritesOnly((prev) => !prev)}
            className={cn(
              'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              favouritesOnly
                ? 'border-primary/25 bg-accent text-accent-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
            )}
          >
            <Heart className={cn('size-3', favouritesOnly && 'fill-current')} />
            <span>{t.chats.filterFavourites}</span>
          </button>

          <button
            type="button"
            aria-pressed={hasMedia}
            onClick={() => onHasMediaChange(!hasMedia)}
            className={cn(
              'h-8 cursor-pointer rounded-full border px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              hasMedia
                ? 'border-primary/25 bg-accent text-accent-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
            )}
          >
            {t.chats.mediaOnly}
          </button>

          {chatLists.length > 0 && (
            <div className="relative flex shrink-0 items-center">
              <ListFilter className="pointer-events-none absolute start-2.5 size-3.5 text-muted-foreground" />
              <select
                aria-label={t.chats.allListsOption}
                value={selectedListId ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedListId(val ? Number(val) : null);
                }}
                className={cn(
                  'h-8 cursor-pointer rounded-full border ps-7 pe-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  selectedListId !== null
                    ? 'border-primary/25 bg-accent text-accent-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                <option value="">{t.chats.allListsOption}</option>
                {chatLists.map((listItem) => (
                  <option key={listItem.id} value={listItem.id}>
                    {listItem.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {showAccountFilter && (
            <AccountMultiSelect
              accounts={accounts}
              selectedDeviceIds={selectedDeviceIds}
              onChange={onSelectedDeviceIdsChange}
              compactPill
            />
          )}

          {connections.length > 1 && (
            <div className="relative flex shrink-0 items-center">
              <select
                aria-label={t.chats.filterByConnectionAria}
                value={selectedConnectionId}
                onChange={(e) => handleConnectionFilterChange(e.target.value)}
                className={cn(
                  'h-8 cursor-pointer rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  selectedConnectionId
                    ? 'border-primary/25 bg-accent text-accent-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                <option value="">{t.chats.connectionFilterAll}</option>
                {selectedConnectionId === MIXED_CONNECTION_FILTER_VALUE && (
                  <option value={MIXED_CONNECTION_FILTER_VALUE} disabled>
                    {t.chats.connectionFilterMixed}
                  </option>
                )}
                {connections.map((conn) => (
                  <option key={conn.id} value={conn.id}>
                    {conn.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!headerTitle && (
            <div className="ms-auto flex items-center gap-1">
              {canBulk && (
                <button
                  type="button"
                  onClick={onToggleBulkMode}
                  aria-pressed={bulkMode}
                  title={bulkMode ? t.chats.bulkCancelSelect : t.chats.bulkSelectToggle}
                  aria-label={bulkMode ? t.chats.bulkCancelSelect : t.chats.bulkSelectToggle}
                  className={cn(
                    'flex size-7 cursor-pointer items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                    bulkMode
                      ? 'bg-accent text-accent-foreground'
                      : 'bg-secondary text-muted-foreground hover:text-foreground',
                  )}
                >
                  <CheckSquare className="size-3.5" />
                </button>
              )}
              {onOpenNewChat && (
                <button
                  type="button"
                  onClick={onOpenNewChat}
                  title={t.chats.newChatBtn}
                  aria-label={t.chats.newChatBtn}
                  className="flex size-7 cursor-pointer items-center justify-center rounded-lg bg-secondary text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <MessageSquarePlus className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={onRefresh}
                disabled={isFetching}
                title={t.chats.refreshChatsTitle}
                aria-label={t.chats.refreshChatsTitle}
                className="flex size-7 cursor-pointer items-center justify-center rounded-lg bg-secondary text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
              </button>
            </div>
          )}
        </div>

        {bulkMode && (
          <BulkActionBar
            selectedCount={selectedBulkCount}
            activeTab={activeTab}
            canAssign={canAssign}
            canClose={canClose}
            isBulkPending={isBulkPending}
            onRunBulk={(action) => void onRunBulk(action)}
            onOpenBulkAssign={onOpenBulkAssign}
            onSelectAllVisible={onSelectAllVisible}
            onCancel={onCancelBulk}
          />
        )}
        <BulkAssignDialog
          open={bulkAssignOpen}
          onOpenChange={setBulkAssignOpen}
          devicePairs={bulkAssignDevicePairs}
          selectedCount={selectedBulkCount}
          currentUserId={user?.id}
          canViewAll={Boolean(canViewAll)}
          isPending={Boolean(isBulkPending)}
          onConfirm={(targetUserId, note) => void onBulkAssignConfirm(targetUserId, note)}
        />
      </div>
    </>
  );
}
