import {Suspense, lazy, useState, type ReactNode} from 'react';
import type {UnifiedChat} from '@/api/types';
import {ChatList} from '@/features/chat/chat-list';
import type {OtherAccountRef} from '@/features/chat/other-accounts';
import {useInboxController} from '@/features/chat/use-inbox-controller';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

const NewChatDialog = lazy(() =>
  import('@/features/chat/new-chat-dialog').then((m) => ({default: m.NewChatDialog})),
);

/**
 * The chat-list side of one inbox pane: ChatList + new-chat dialog, wired
 * to one useInboxController instance. The unified view and every split
 * pane render this same panel; only the device filter and the
 * select/delete/start-chat callbacks differ (mobile navigation in the
 * unified view, selection clearing in split panes). The DeferredMessageView
 * stays at the call sites: it lives in different layout slots with
 * different back behaviour, so unifying it would only add indirection.
 */
export function InboxChatListPanel({
  controller,
  deviceIds,
  jidAccountsMap,
  canViewAll,
  canAssign,
  canClose,
  headerTitle,
  headerActions,
  onSelectedDeviceIdsChange,
  onChatDeleted,
  onSelect,
  onStartChat,
  onVisibleCountChange,
}: {
  controller: ReturnType<typeof useInboxController>;
  deviceIds: string[];
  jidAccountsMap: Map<string, OtherAccountRef[]>;
  canViewAll: boolean;
  canAssign: boolean;
  canClose: boolean;
  headerTitle?: string;
  headerActions?: ReactNode;
  onSelectedDeviceIdsChange: (deviceIds: string[]) => void;
  onChatDeleted?: (chat: UnifiedChat) => void;
  onSelect: (chat: UnifiedChat) => void;
  onStartChat: (deviceId: string, jid: string, connectionId?: string) => void;
  onVisibleCountChange?: (count: number) => void;
}) {
  const user = useAuthStore((s) => s.user);
  const canWriteChats = hasUserPermission(user, 'chats:write');
  // Starting a chat = opening it AND sending the first message, so the
  // new-chat button/dialog need chats:create on top of chats:write. A
  // write-only user replies to existing chats and never sees the button.
  const canStartNewChat = canWriteChats && hasUserPermission(user, 'chats:create');
  const [newChatOpen, setNewChatOpen] = useState(false);
  const {
    search, setSearch, hasMedia, setHasMedia, unreadOnly, setUnreadOnly,
    favouritesOnly, setFavouritesOnly, archivedOnly, setArchivedOnly,
    selectedListId, setSelectedListId, activeTab, setActiveTab,
    assignedToFilter, setAssignedToFilter, isBulkPending, selectedKey,
    paginated, query, chats, accounts, deviceErrors, connectionErrors, noEnabledConnections, partialResults, apiErr,
    handleBulkLifecycle,
  } = controller;

  return (
    <>
      <ChatList
        headerTitle={headerTitle}
        headerActions={headerActions}
        chats={chats}
        chatLists={paginated.chatLists}
        accounts={accounts}
        jidAccountsMap={jidAccountsMap}
        deviceErrors={deviceErrors}
        connectionErrors={connectionErrors}
        noEnabledConnections={noEnabledConnections}
        partialResults={partialResults}
        selectedKey={selectedKey}
        selectedDeviceIds={deviceIds}
        search={search}
        hasMedia={hasMedia}
        unreadOnly={unreadOnly}
        favouritesOnly={favouritesOnly}
        archivedOnly={archivedOnly}
        selectedListId={selectedListId}
        archivedCount={paginated.archivedCount}
        activeTab={activeTab}
        tabCounts={paginated.tabCounts}
        canViewAll={canViewAll}
        canAssign={canAssign}
        canClose={canClose}
        assignedToFilter={assignedToFilter}
        isBulkPending={isBulkPending}
        totalChatsCount={paginated.totalCount}
        hasMore={paginated.hasMore}
        isLoadingMore={paginated.isLoadingMore}
        isLoading={query.isLoading}
        isFetching={query.isFetching}
        errorMessage={apiErr ? apiErr.message : null}
        onTabChange={setActiveTab}
        onAssignedToFilterChange={setAssignedToFilter}
        onBulkLifecycle={handleBulkLifecycle}
        onSelectedDeviceIdsChange={onSelectedDeviceIdsChange}
        onSearchChange={setSearch}
        onHasMediaChange={setHasMedia}
        onUnreadOnlyChange={setUnreadOnly}
        onFavouritesOnlyChange={setFavouritesOnly}
        onArchivedOnlyChange={setArchivedOnly}
        onSelectedListIdChange={setSelectedListId}
        onRefresh={() => void paginated.refresh()}
        onLoadMore={() => void paginated.loadMore()}
        onOpenNewChat={canStartNewChat ? () => setNewChatOpen(true) : undefined}
        onChatDeleted={onChatDeleted}
        onSelect={onSelect}
        onVisibleCountChange={onVisibleCountChange}
      />
      {canStartNewChat && newChatOpen && (
        <Suspense fallback={null}>
          <NewChatDialog
            open={newChatOpen}
            onOpenChange={setNewChatOpen}
            accounts={accounts}
            defaultDeviceId={deviceIds[0]}
            onStartChat={onStartChat}
          />
        </Suspense>
      )}
    </>
  );
}
