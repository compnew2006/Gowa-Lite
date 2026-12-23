import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import {AlertCircle, Archive, ArrowLeft, ArrowRight, Loader2, RefreshCw, Trash2} from 'lucide-react';
import {Link} from 'react-router-dom';
import type {
  AccountSummary,
  ChatListSummary,
  UnifiedChat,
  UnifiedChatTab,
  UnifiedTabCounts,
} from '@/api/types';
import {avatarToneClass} from '@/components/contact-avatar';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {AccountMultiSelect} from '@/features/accounts/account-multi-select';
import {ChatListAssignDialog} from '@/features/chat/chat-list-assign-dialog';
import {ChatListRow, EMPTY_OTHER_ACCOUNTS} from '@/features/chat/chat-list-row';
import {ChatListToolbar} from '@/features/chat/chat-list-toolbar';
import {ChatRowMenu} from '@/features/chat/chat-row-menu';
import {shouldAutoLoadMore} from '@/features/chat/scroll-behavior';
import {
  estimateChatRowHeight,
  formatSecondaryChatPhone,
  shouldShowRowLifecycle,
} from '@/features/chat/chat-ui-helpers';
import {chatDisplayName, displayPhoneFromJid} from '@/features/chat/display-name';
import {
  buildJidAccountsMap,
  getOtherAccountsForChat,
  type OtherAccountRef,
} from '@/features/chat/other-accounts';
import {chatUniqueKey} from '@/features/chat/selected-chat';
import {useChatListFilter} from '@/features/chat/use-chat-list-filter';
import type {BulkLifecycleAction} from '@/features/chat/use-inbox-controller';
import {useChatRowActions} from '@/features/chat/use-chat-row-actions';
import {formatNumber} from '@/lib/format';
import {useI18n} from '@/lib/i18n';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

export {avatarToneClass, chatUniqueKey};

export {AccountMultiSelect};
export {accountDotTone, shortAccountWidgetLabel} from '@/features/accounts/account-display';

export function ChatList({
  headerTitle,
  headerActions,
  chats,
  chatLists = [],
  accounts,
  jidAccountsMap,
  connectionErrors = [],
  noEnabledConnections = false,
  partialResults = false,
  selectedKey,
  selectedDeviceIds,
  search,
  hasMedia,
  unreadOnly,
  favouritesOnly,
  archivedOnly = false,
  selectedListId = null,
  archivedCount,
  activeTab,
  tabCounts,
  canViewAll = false,
  canAssign = false,
  canClose = false,
  assignedToFilter = 'all',
  isBulkPending = false,
  totalChatsCount,
  hasMore = false,
  isLoadingMore = false,
  isLoading,
  isFetching,
  errorMessage,
  onTabChange,
  onAssignedToFilterChange,
  onBulkLifecycle,
  onSelectedDeviceIdsChange,
  onSearchChange,
  onHasMediaChange,
  onUnreadOnlyChange,
  onFavouritesOnlyChange,
  onArchivedOnlyChange = () => {},
  onSelectedListIdChange = () => {},
  onRefresh,
  onLoadMore,
  onOpenNewChat,
  onChatCleared,
  onChatDeleted,
  onSelect,
  onVisibleCountChange,
}: {
  headerTitle?: string;
  headerActions?: ReactNode;
  chats: UnifiedChat[];
  chatLists?: ChatListSummary[];
  accounts: AccountSummary[];
  jidAccountsMap?: Map<string, OtherAccountRef[]>;
  deviceErrors?: Array<{device_id: string; display_name: string; message: string}>;
  // Phase 5: one entry per enabled connection whose fetch failed (the list
  // still shows the surviving connections' chats).
  connectionErrors?: Array<{connection_id: string; connection_name: string; message: string}>;
  noEnabledConnections?: boolean;
  // Task 4.1 (R2): the search scan stopped early on the total deadline —
  // the list shows only a prefix of the matches.
  partialResults?: boolean;
  selectedKey: string | null;
  selectedDeviceIds: string[];
  search: string;
  hasMedia: boolean;
  unreadOnly: boolean;
  favouritesOnly: boolean;
  // P2-7: controller-owned (they decide the server archived scope).
  archivedOnly?: boolean;
  selectedListId?: number | null;
  archivedCount?: number;
  activeTab?: UnifiedChatTab;
  tabCounts?: UnifiedTabCounts;
  canViewAll?: boolean;
  canAssign?: boolean;
  canClose?: boolean;
  assignedToFilter?: 'all' | 'me';
  isBulkPending?: boolean;
  totalChatsCount?: number;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  isLoading: boolean;
  isFetching: boolean;
  errorMessage: string | null;
  onTabChange?: (tab: UnifiedChatTab) => void;
  onAssignedToFilterChange?: (filter: 'all' | 'me') => void;
  onBulkLifecycle?: (
    action: BulkLifecycleAction,
    selectedChats: UnifiedChat[],
    // P2-8: explicit assignee + note for bulk assign to another agent.
    options?: {assignedUserId?: number; note?: string},
  ) => Promise<void>;
  onSelectedDeviceIdsChange: (deviceIds: string[]) => void;
  onSearchChange: (value: string) => void;
  onHasMediaChange: (value: boolean) => void;
  onUnreadOnlyChange: (value: boolean | ((prev: boolean) => boolean)) => void;
  onFavouritesOnlyChange: (value: boolean | ((prev: boolean) => boolean)) => void;
  onArchivedOnlyChange?: (value: boolean) => void;
  onSelectedListIdChange?: (value: number | null) => void;
  onRefresh: () => void;
  onLoadMore?: () => void;
  onOpenNewChat?: () => void;
  onChatCleared?: (chat: UnifiedChat) => void;
  onChatDeleted?: (chat: UnifiedChat) => void;
  onSelect: (chat: UnifiedChat) => void;
  // D27 repair: the page's second panel keys off the FILTERED list
  // (list/archived are client-side), not the raw chats.
  onVisibleCountChange?: (count: number) => void;
}) {
  const {isRtl, lang, t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const canWriteChats = hasUserPermission(user, 'chats:write');
  const canRevokeChats = hasUserPermission(user, 'chats:revoke');
  // PR26 (D27): «ربط واتساب» only for the authorized (accounts:write,
  // the same gate as the accounts page) — never widened here.
  const canLinkAccounts = hasUserPermission(user, 'accounts:write');
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkSelectedKeys, setBulkSelectedKeys] = useState<Set<string>>(() => new Set());
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);
  const listScrollRef = useRef<HTMLDivElement>(null);
  // onSelect / onLoadMore arrive as fresh inline closures from the page on
  // every render; routing them through refs keeps the row callbacks (and
  // therefore ChatListRow's memo) stable.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  const handleSelectRow = useCallback((chat: UnifiedChat) => {
    onSelectRef.current(chat);
  }, []);

  const filter = useChatListFilter({
    chats,
    search,
    hasMedia,
    unreadOnly,
    favouritesOnly,
    archivedOnly,
    setArchivedOnly: onArchivedOnlyChange,
    selectedListId,
    setSelectedListId: onSelectedListIdChange,
    archivedCount,
    chatLists,
    accounts,
    selectedDeviceIds,
  });
  // The toolbar "all" chip and clear-filters reset the server chips
  // too, not just the client list/archived state in the hook.
  const resetAllFilters = useCallback(() => {
    filter.resetAllFilters();
    onUnreadOnlyChange(false);
    onFavouritesOnlyChange(false);
  }, [filter.resetAllFilters, onFavouritesOnlyChange, onUnreadOnlyChange]);
  const rowActions = useChatRowActions({chats, onChatCleared, onChatDeleted});
  const visibleCount = filter.visibleChats.length;
  useEffect(() => {
    onVisibleCountChange?.(visibleCount);
  }, [onVisibleCountChange, visibleCount]);

  const resolvedJidAccountsMap = useMemo(
    () => jidAccountsMap ?? buildJidAccountsMap(chats),
    [chats, jidAccountsMap],
  );

  // Stable per-chat other-account arrays: getOtherAccountsForChat returns a
  // fresh array every call, which would defeat ChatListRow's memo.
  const otherAccountsByKey = useMemo(() => {
    const map = new Map<string, OtherAccountRef[]>();
    for (const chat of filter.visibleChats) {
      map.set(
        chatUniqueKey(chat),
        getOtherAccountsForChat(resolvedJidAccountsMap, chat.device_id, chat.jid),
      );
    }
    return map;
  }, [resolvedJidAccountsMap, filter.visibleChats]);
  const rowVirtualizer = useVirtualizer<HTMLDivElement, HTMLLIElement>({
    count: filter.visibleChats.length,
    getScrollElement: () => listScrollRef.current,
    // P2-7: per-row estimate from the fixed line design (name /
    // preview / secondary phone / marker line / other-account
    // line). The old flat 72px undershot the common 80–98px row,
    // so unmeasured rows re-measured taller while scrolling and
    // after load-more, jumping the list.
    estimateSize: (index) => {
      const chat = filter.visibleChats[index];
      if (!chat) return 80;
      const name = chatDisplayName(chat, t.chats.unknownContact);
      const hasUnread = (chat.unread_count ?? 0) > 0;
      const isMuted = Boolean(
        chat.muted_until_ms && (chat.muted_until_ms === -1 || chat.muted_until_ms > Date.now()),
      );
      return estimateChatRowHeight({
        hasPreview: Boolean(chat.last_message_text?.trim() || chat.last_message_type?.trim()),
        hasSecondaryPhone: Boolean(
          formatSecondaryChatPhone(name, displayPhoneFromJid(chat.jid)),
        ),
        hasMarkerLine: Boolean(
          filter.showRowAccountName ||
            shouldShowRowLifecycle(activeTab, chat.lifecycle?.status ?? 'pending') ||
            hasUnread ||
            chat.is_pinned ||
            isMuted ||
            chat.is_blocked ||
            chat.is_favourite ||
            chat.archived,
        ),
        hasUnreadBadge: hasUnread,
        hasOtherAccountsLine: (otherAccountsByKey.get(chatUniqueKey(chat))?.length ?? 0) > 0,
      });
    },
    overscan: 8,
    gap: 2,
    getItemKey: (index) => chatUniqueKey(filter.visibleChats[index]),
  });
  const virtualRows = rowVirtualizer.getVirtualItems();
  const lastVirtualIndex =
    virtualRows.length > 0 ? virtualRows[virtualRows.length - 1].index : -1;

  // Auto-fetch the next server page when the rendered window reaches the end,
  // so the user never has to scroll through empty space to find the button.
  // The manual load-more button below stays as the fallback.
  useEffect(() => {
    if (
      shouldAutoLoadMore({
        lastRenderedIndex: lastVirtualIndex,
        totalCount: filter.visibleChats.length,
        hasMore,
        isLoadingMore,
      })
    ) {
      onLoadMoreRef.current?.();
    }
  }, [hasMore, isLoadingMore, lastVirtualIndex, filter.visibleChats.length]);

  useEffect(() => {
    setBulkSelectedKeys(new Set());
  }, [activeTab]);

  const canBulk = Boolean(onBulkLifecycle) && (canClose || canAssign);

  const handleToggleBulkItem = useCallback((key: string) => {
    setBulkSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const selectedBulkChats = useMemo(
    () => filter.visibleChats.filter((c) => bulkSelectedKeys.has(chatUniqueKey(c))),
    [bulkSelectedKeys, filter.visibleChats],
  );

  const handleRunBulk = async (action: BulkLifecycleAction) => {
    if (!onBulkLifecycle || selectedBulkChats.length === 0 || isBulkPending) return;
    await onBulkLifecycle(action, selectedBulkChats);
    setBulkSelectedKeys(new Set());
    setBulkMode(false);
  };

  // P2-8: bulk assign to the agent picked in the dialog. The dialog closes
  // and the selection clears after the run, like the other bulk actions.
  // Review fix (2.7 residue): the pairs are tagged (connection, device)
  // — the same device id on two gateways offers two different agent
  // lists, and a bare device id would collide them in the cache.
  const bulkAssignDevicePairs = useMemo(
    () =>
      [
        ...new Map(
          selectedBulkChats.map((c) => [
            `${c.connection_id ?? ''}::${c.device_id}`,
            {connectionId: c.connection_id ?? '', deviceId: c.device_id},
          ]),
        ).values(),
      ],
    [selectedBulkChats],
  );

  const handleBulkAssignConfirm = async (targetUserId: number, note?: string) => {
    if (!onBulkLifecycle || selectedBulkChats.length === 0 || isBulkPending) return;
    await onBulkLifecycle('assign', selectedBulkChats, {assignedUserId: targetUserId, note});
    setBulkAssignOpen(false);
    setBulkSelectedKeys(new Set());
    setBulkMode(false);
  };

  const toggleBulkMode = useCallback(() => {
    setBulkMode((prev) => {
      if (prev) setBulkSelectedKeys(new Set());
      return !prev;
    });
  }, []);

  const handleCancelBulk = useCallback(() => {
    setBulkMode(false);
    setBulkSelectedKeys(new Set());
  }, []);

  const savedScrollTopRef = useRef(0);
  const restoreUntilRef = useRef(0);
  const rowVirtualizerRef = useRef(rowVirtualizer);
  rowVirtualizerRef.current = rowVirtualizer;
  useEffect(() => {
    const elx = listScrollRef.current;
    if (!elx || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let wasHidden = elx.clientHeight === 0;
    const observer = new ResizeObserver(() => {
      const hidden = elx.clientHeight === 0;
      const reshown = wasHidden && !hidden;
      wasHidden = hidden;
      if (hidden) {
        // Freeze the saved position while the conversation covers
        // the list: the virtualizer's anchoring on re-show must not
        // overwrite it before the restore below runs.
        restoreUntilRef.current = Number.POSITIVE_INFINITY;
      }
      if (reshown) {
        // D27 repair: rows measured while the list was display:none
        // (mobile conversation covering it) cache height 0, so the
        // virtualizer's total size collapses and the restored
        // scrollTop lands on a much later row (QA 06 -> QA 17).
        // Reset measurements to estimates; visible rows re-measure.
        rowVirtualizerRef.current.measure();
      }
      if (reshown && savedScrollTopRef.current > 0) {
        // Re-shown after the mobile conversation: restore now and
        // again after the virtualizer re-measures (its anchoring
        // otherwise drifts the position); ignore scroll saves in
        // that window so the drift does not overwrite the target.
        restoreUntilRef.current = Date.now() + 900;
        elx.scrollTop = savedScrollTopRef.current;
        // The virtualizer re-measures rows after re-show and its
        // scroll anchoring drifts the position; re-assert until it
        // settles (saves are ignored in this window, above).
        let ticks = 0;
        timer = setInterval(() => {
          elx.scrollTop = savedScrollTopRef.current;
          ticks += 1;
          if (ticks >= 7 && timer) clearInterval(timer);
        }, 100);
      }
    });
    observer.observe(elx);
    return () => {
      observer.disconnect();
      if (timer) clearInterval(timer);
    };
  }, []);

  const handleSelectAllVisible = useCallback(() => {
    setBulkSelectedKeys(new Set(filter.visibleChats.map((c) => chatUniqueKey(c))));
  }, [filter.visibleChats]);

  // PR26 (D27): distinct empty states. Order matters: no account at
  // all is the root cause; an active search/filter explains an empty
  // list before "no linked account" (chats may exist in storage);
  // archived keeps its own text; only then no-chats-yet.
  const defaultTab = canViewAll ? 'all' : 'pending';
  const hasSearchOrFilter =
    Boolean(search.trim()) ||
    hasMedia ||
    unreadOnly ||
    favouritesOnly ||
    filter.selectedListId !== null ||
    selectedDeviceIds.length > 0 ||
    (activeTab !== undefined && activeTab !== defaultTab) ||
    assignedToFilter === 'me';
  const hasLinkedAccount = accounts.some((a) => a.state === 'logged_in');
  const clearSearchAndFilters = useCallback(() => {
    onSearchChange('');
    onHasMediaChange(false);
    resetAllFilters();
    onSelectedDeviceIdsChange([]);
    onTabChange?.(defaultTab);
    onAssignedToFilterChange?.('all');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultTab, onAssignedToFilterChange, onHasMediaChange, onSearchChange, onSelectedDeviceIdsChange, onTabChange, resetAllFilters]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <ChatListToolbar
        headerTitle={headerTitle}
        headerActions={headerActions}
        canBulk={canBulk}
        bulkMode={bulkMode}
        onToggleBulkMode={toggleBulkMode}
        onOpenNewChat={onOpenNewChat}
        onRefresh={onRefresh}
        isFetching={isFetching}
        activeTab={activeTab}
        tabCounts={tabCounts}
        canViewAll={canViewAll}
        onTabChange={onTabChange}
        assignedToFilter={assignedToFilter}
        onAssignedToFilterChange={onAssignedToFilterChange}
        search={search}
        onSearchChange={onSearchChange}
        hasMedia={hasMedia}
        onHasMediaChange={onHasMediaChange}
        chatLists={chatLists}
        accounts={accounts}
        selectedDeviceIds={selectedDeviceIds}
        onSelectedDeviceIdsChange={onSelectedDeviceIdsChange}
        unreadOnly={unreadOnly}
        setUnreadOnly={onUnreadOnlyChange}
        favouritesOnly={favouritesOnly}
        setFavouritesOnly={onFavouritesOnlyChange}
        selectedListId={filter.selectedListId}
        setSelectedListId={filter.setSelectedListId}
        isAllFilterReset={filter.isAllFilterReset}
        showAccountFilter={filter.showAccountFilter}
        resetAllFilters={resetAllFilters}
        selectedBulkCount={selectedBulkChats.length}
        canAssign={canAssign}
        canClose={canClose}
        isBulkPending={isBulkPending}
        onRunBulk={(action) => void handleRunBulk(action)}
        onOpenBulkAssign={() => setBulkAssignOpen(true)}
        onSelectAllVisible={handleSelectAllVisible}
        onCancelBulk={handleCancelBulk}
        bulkAssignOpen={bulkAssignOpen}
        setBulkAssignOpen={setBulkAssignOpen}
        bulkAssignDevicePairs={bulkAssignDevicePairs}
        onBulkAssignConfirm={(targetUserId, note) => void handleBulkAssignConfirm(targetUserId, note)}
      />

      {/* Chat Rows (virtualized: only the visible window is in the DOM) */}
      <div
        ref={listScrollRef}
        onScroll={(event) => {
          if (
            event.currentTarget.clientHeight > 0 &&
            Date.now() >= restoreUntilRef.current
          ) {
            savedScrollTopRef.current = event.currentTarget.scrollTop;
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        {/* Phase 5: one amber bar per enabled connection whose fetch failed.
            Same pattern as the offline notice in device-selector-bar; the
            retry re-runs the whole list query via onRefresh. */}
        {connectionErrors.map((err) => (
          <div
            key={err.connection_id}
            className="mb-1 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            <AlertCircle className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{t.chats.connectionErrorTitle(err.connection_name)}</span>
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-amber-500/30 px-2 py-1 text-[11px] font-medium motion-control hover:bg-amber-500/10 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <RefreshCw className="size-3" />
              <span>{t.retry}</span>
            </button>
          </div>
        ))}

        {/* Task 4.1 (R2): the search scan stopped early on the total
            deadline — the list is only a prefix of the matches. Same
            amber-bar pattern as the connection-error bars above. */}
        {partialResults && (
          <div className="mb-1 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            <AlertCircle className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              {t.chats.partialResults} — {t.chats.partialResultsHint}
            </span>
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-amber-500/30 px-2 py-1 text-[11px] font-medium motion-control hover:bg-amber-500/10 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <RefreshCw className="size-3" />
              <span>{t.retry}</span>
            </button>
          </div>
        )}

        {filter.archivedOnly && (
          <button
            type="button"
            onClick={() => filter.setArchivedOnly(false)}
            className="mb-1 flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2.5 text-start text-sm font-semibold text-foreground motion-control hover:bg-secondary/70 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="flex size-8 items-center justify-center rounded-full bg-secondary text-foreground">
              {isRtl ? <ArrowRight className="size-4" /> : <ArrowLeft className="size-4" />}
            </span>
            <span className="flex-1 truncate">{t.chats.archivedFolderTitle}</span>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {formatNumber(totalChatsCount ?? filter.archivedCount, lang)}
            </span>
          </button>
        )}

        {!filter.archivedOnly &&
          !search.trim() &&
          !favouritesOnly &&
          filter.selectedListId === null &&
          !unreadOnly &&
          filter.archivedCount > 0 && (
            <button
              type="button"
              onClick={() => filter.setArchivedOnly(true)}
              className="mb-0.5 flex w-full cursor-pointer items-center gap-3.5 rounded-xl px-3.5 py-2.5 text-start motion-control hover:bg-secondary/60 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full text-primary">
                <Archive className="size-[18px]" />
              </span>
              <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium text-foreground">
                {t.chats.archivedFolderTitle}
              </span>
              <span className="shrink-0 text-xs font-semibold text-primary tabular-nums">
                {formatNumber(filter.archivedCount, lang)}
              </span>
            </button>
          )}

        {isLoading ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground"
          >
            <Loader2 className="size-4 animate-spin" />
            <span>{t.chats.loadingChats}</span>
          </div>
        ) : errorMessage ? (
          <div role="alert" className="empty-rise p-6 text-center">
            <p className="text-sm font-semibold text-destructive">
              {t.chats.chatsLoadErrorTitle}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{errorMessage}</p>
            <button
              type="button"
              onClick={onRefresh}
              className="mt-4 inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-border bg-secondary/70 px-4 text-xs font-medium text-foreground motion-control hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring whitespace-nowrap"
            >
              <RefreshCw className="size-3.5" />
              <span>{t.retry}</span>
            </button>
          </div>
        ) : filter.visibleChats.length === 0 ? (
          noEnabledConnections ? (
            <div className="empty-rise m-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-6 text-center">
              <p className="text-sm font-semibold text-foreground">
                {t.chats.noEnabledConnectionsTitle}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t.chats.noEnabledConnectionsDesc}
              </p>
              <Link
                to="/settings"
                className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground motion-control hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring whitespace-nowrap"
              >
                {t.chats.goToSettings}
              </Link>
            </div>
          ) : accounts.length === 0 || (!hasLinkedAccount && !hasSearchOrFilter && !filter.archivedOnly) ? (
            <div className="empty-rise p-6 text-center">
              <p className="text-sm font-semibold text-foreground">
                {t.chats.noLinkedAccountTitle}
              </p>
              <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
                {canLinkAccounts
                  ? t.chats.noLinkedAccountDesc
                  : t.chats.noLinkedAccountDescNoPerm}
              </p>
              {canLinkAccounts && (
                <Link
                  to="/accounts"
                  className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground motion-control hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring whitespace-nowrap"
                >
                  {t.chats.linkWhatsApp}
                </Link>
              )}
            </div>
          ) : filter.archivedOnly ? (
            <div className="empty-rise p-6 text-center">
              <p className="text-sm text-muted-foreground">{t.chats.archivedEmpty}</p>
              <button
                type="button"
                onClick={clearSearchAndFilters}
                className="mt-4 inline-flex h-9 cursor-pointer items-center rounded-lg border border-border bg-secondary/70 px-4 text-xs font-medium text-foreground motion-control hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring whitespace-nowrap"
              >
                {t.chats.clearSearchAndFilters}
              </button>
            </div>
          ) : hasSearchOrFilter ? (
            <div className="empty-rise p-6 text-center">
              <p className="text-sm font-semibold text-foreground">{t.chats.noResultsTitle}</p>
              <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
                {t.chats.noResultsDesc}
              </p>
              <button
                type="button"
                onClick={clearSearchAndFilters}
                className="mt-4 inline-flex h-9 cursor-pointer items-center rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground motion-control hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring whitespace-nowrap"
              >
                {t.chats.clearSearchAndFilters}
              </button>
            </div>
          ) : (
            <div className="empty-rise p-6 text-center">
              <p className="text-sm font-semibold text-foreground">{t.chats.noChatsYetTitle}</p>
              <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
                {t.chats.noChatsYetDesc}
              </p>
              {onOpenNewChat && (
                <button
                  type="button"
                  onClick={onOpenNewChat}
                  className="mt-4 inline-flex h-9 cursor-pointer items-center rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground motion-control hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring whitespace-nowrap"
                >
                  {t.chats.newChatBtn}
                </button>
              )}
            </div>
          )
        ) : (
          <ul
            style={{height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative'}}
            className="w-full divide-y divide-border/60"
            data-testid="chat-list"
          >
            {virtualRows.map((virtualRow) => {
              const chat = filter.visibleChats[virtualRow.index];
              const key = chatUniqueKey(chat);
              const isMenuOpen =
                Boolean(rowActions.menuState) && chatUniqueKey(rowActions.menuState!.chat) === key;
              return (
                <ChatListRow
                  key={virtualRow.key}
                  rowRef={rowVirtualizer.measureElement}
                  rowIndex={virtualRow.index}
                  rowTop={virtualRow.start}
                  chat={chat}
                  isSelected={selectedKey === key}
                  isMenuOpen={isMenuOpen}
                  bulkMode={bulkMode}
                  isBulkSelected={bulkSelectedKeys.has(key)}
                  currentUserId={user?.id}
                  activeTab={activeTab}
                  showAccountName={filter.showRowAccountName}
                  otherAccounts={otherAccountsByKey.get(key) ?? EMPTY_OTHER_ACCOUNTS}
                  onToggleBulkItem={handleToggleBulkItem}
                  onSelect={handleSelectRow}
                  onOpenMenu={rowActions.handleOpenMenu}
                />
              );
            })}
          </ul>
        )}

        {!isLoading && !errorMessage && hasMore && onLoadMore && (
          <div className="flex flex-col items-center gap-1.5 px-2 py-3">
            {typeof totalChatsCount === 'number' && totalChatsCount > chats.length && (
              <p className="text-[11px] text-muted-foreground tabular-nums">
                {t.chats.showingChatsProgress(chats.length, totalChatsCount)}
              </p>
            )}
            <button
              type="button"
              disabled={isLoadingMore}
              onClick={onLoadMore}
              className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-secondary/70 px-4 text-xs font-medium text-foreground motion-control hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
            >
              {isLoadingMore && <Loader2 className="size-3.5 animate-spin" />}
              <span>
                {isLoadingMore ? t.chats.loadingMoreChats : t.chats.loadMoreChats}
              </span>
            </button>
          </div>
        )}
      </div>

      <ChatRowMenu
        open={Boolean(rowActions.menuState)}
        chat={rowActions.menuState?.chat ?? null}
        anchor={rowActions.menuState?.anchor ?? null}
        canWrite={canWriteChats}
        canRevoke={canRevokeChats}
        onClose={() => rowActions.setMenuState(null)}
        onAction={(targetChat, action) => void rowActions.handleMenuAction(targetChat, action)}
      />

      <ChatListAssignDialog
        open={Boolean(rowActions.activeListAssignChat)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) rowActions.setListAssignChat(null);
        }}
        chat={rowActions.activeListAssignChat}
        lists={chatLists}
      />

      <Dialog
        open={Boolean(rowActions.confirmAction)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !rowActions.confirmBusy) rowActions.setConfirmAction(null);
        }}
        title={
          rowActions.confirmAction
            ? rowActions.confirmAction.kind === 'block'
              ? t.chats.blockConfirmTitle(chatDisplayName(rowActions.confirmAction.chat, t.chats.unknownContact))
              : rowActions.confirmAction.kind === 'unblock'
                ? t.chats.unblockConfirmTitle(chatDisplayName(rowActions.confirmAction.chat, t.chats.unknownContact))
                : rowActions.confirmAction.kind === 'clear'
                  ? t.chats.clearConfirmTitle(chatDisplayName(rowActions.confirmAction.chat, t.chats.unknownContact))
                  : t.chats.deleteConfirmTitle(chatDisplayName(rowActions.confirmAction.chat, t.chats.unknownContact))
            : ''
        }
        description={
          rowActions.confirmAction
            ? rowActions.confirmAction.kind === 'block'
              ? t.chats.blockConfirmDesc
              : rowActions.confirmAction.kind === 'unblock'
                ? t.chats.unblockConfirmDesc
                : rowActions.confirmAction.kind === 'clear'
                  ? t.chats.clearConfirmDesc
                  : t.chats.deleteConfirmDesc
            : undefined
        }
      >
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={rowActions.confirmBusy}
            onClick={() => rowActions.setConfirmAction(null)}
          >
            {t.cancel}
          </Button>
          <Button
            type="button"
            variant={rowActions.confirmAction?.kind === 'unblock' ? 'default' : 'destructive'}
            disabled={!rowActions.confirmAction || rowActions.confirmBusy}
            onClick={() => void rowActions.handleRunConfirmedAction()}
          >
            {rowActions.confirmBusy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : rowActions.confirmAction?.kind === 'delete' ? (
              <Trash2 className="size-4" />
            ) : null}
            <span>
              {rowActions.confirmAction?.kind === 'block'
                ? t.chats.blockChat
                : rowActions.confirmAction?.kind === 'unblock'
                  ? t.chats.unblockChat
                  : rowActions.confirmAction?.kind === 'clear'
                    ? t.chats.clearChat
                    : t.chats.deleteChat}
            </span>
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
