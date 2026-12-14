import {useEffect, useMemo, useRef, useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {
  Columns2,
  MessagesSquare,
  PanelLeft,
  Plus,
  X,
} from 'lucide-react';
import {useNavigate, useSearchParams} from 'react-router-dom';
import {toast} from 'sonner';
import {
  GowaSetupNotice,
  isGowaConnectionError,
  SplitWorkspace,
  WorkspaceEmptyState,
} from '@/components/layout/split-workspace';
import {Button} from '@/components/ui/button';
import {useDevicesQuery} from '@/components/device-selector-bar';
import {InboxChatListPanel} from '@/features/chat/inbox-chat-list-panel';
import {DeferredMessageView} from '@/features/chat/deferred-message-view';
import {chatDisplayName} from '@/features/chat/display-name';
import {createUnifiedChatsQueryOptions} from '@/features/chat/inbox-queries';
import {chatUniqueKey} from '@/features/chat/selected-chat';

import {
  buildJidAccountsMap,
  getOtherAccountsForChat,
  type OtherAccountRef,
} from '@/features/chat/other-accounts';
import {useInboxController} from '@/features/chat/use-inbox-controller';
import {
  filterExistingDeviceIds,
  findAccountByDeviceKey,
  readSavedChatDeviceIds,
  saveChatDeviceIds,
} from '@/lib/active-device';
import {scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {useI18n} from '@/lib/i18n';
import {toWhatsAppJid} from '@/lib/phone';
import {cn} from '@/lib/utils';
import {hasUserAnyPermission, hasUserPermission, useAuthStore} from '@/stores/auth';

type WorkspaceMode = 'unified' | 'split';

interface SplitPaneConfig {
  id: string;
  deviceIds: string[];
}

const SIDEBAR_STORAGE_KEY = 'gowa-lite:chat-sidebar-width';

function SplitWorkspacePane({
  index,
  pane,
  globalJidAccountsMap,
  canRemove,
  canViewAll,
  canAssign,
  canClose,
  onDeviceIdsChange,
  onRemove,
}: {
  index: number;
  pane: SplitPaneConfig;
  globalJidAccountsMap: Map<string, OtherAccountRef[]>;
  canRemove: boolean;
  canViewAll: boolean;
  canAssign: boolean;
  canClose: boolean;
  onDeviceIdsChange: (deviceIds: string[]) => void;
  onRemove: () => void;
}) {
  const {t} = useI18n();
  const controller = useInboxController(pane.deviceIds, canViewAll);
  const {accounts, selectedChat, chatOpenNonce, selectChat, openChat, clearSelection, forgetChat} =
    controller;

  const paneLabel = useMemo(() => {
    if (pane.deviceIds.length === 0) return t.chats.columnTitle(index + 1);
    if (pane.deviceIds.length === 1) {
      // Task 2.2 (U3): the pane holds a scoped key — look it up by pair,
      // and show the connection name so two connections sharing one
      // device id are distinguishable.
      const acc = findAccountByDeviceKey(accounts, pane.deviceIds[0]);
      if (!acc) return pane.deviceIds[0];
      return acc.connection_name ? `${acc.display_name} — ${acc.connection_name}` : acc.display_name;
    }
    return t.chats.selectedAccountsCount(pane.deviceIds.length);
  }, [index, pane.deviceIds, accounts, t.chats]);

  return (
    <section className="flex min-h-0 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-semibold text-foreground">{paneLabel}</span>
          {selectedChat && (
            <>
              <span className="text-xs text-muted-foreground">·</span>
              <span className="truncate text-xs text-muted-foreground">
                {chatDisplayName(selectedChat, t.chats.unknownContact)}
              </span>
            </>
          )}
        </div>
        {canRemove && (
          <button
            type="button"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={onRemove}
            title={t.chats.removeColumn}
            aria-label={t.chats.removeColumn}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1">
        {selectedChat ? (
          <DeferredMessageView
            key={chatUniqueKey(selectedChat)}
            chat={selectedChat}
            openNonce={chatOpenNonce}
            alwaysShowBack
            otherAccounts={getOtherAccountsForChat(
              globalJidAccountsMap,
              selectedChat.device_id,
              selectedChat.jid,
            )}
            onSwitchAccount={openChat}
            onBack={clearSelection}
          />
        ) : (
          <InboxChatListPanel
            controller={controller}
            deviceIds={pane.deviceIds}
            jidAccountsMap={globalJidAccountsMap}
            canViewAll={canViewAll}
            canAssign={canAssign}
            canClose={canClose}
            onSelectedDeviceIdsChange={(ids) => {
              onDeviceIdsChange(ids);
              clearSelection();
            }}
            onChatDeleted={forgetChat}
            onSelect={selectChat}
            onStartChat={openChat}
          />
        )}
      </div>

    </section>
  );
}
export default function ChatsPage() {
  const {t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const canViewAll = hasUserPermission(user, 'chats:view_all');
  const canAssign = hasUserPermission(user, 'chats:assign');
  const canClose = hasUserPermission(user, 'chats:close');
  const canViewSettings = hasUserAnyPermission(user, ['settings:read', 'settings:write']);
  const [searchParams] = useSearchParams();
  const searchParamsKey = searchParams.toString();
  const lastAppliedParamsRef = useRef<string | null>(null);

  const [mode, setMode] = useState<WorkspaceMode>('unified');
  // P1-8: the chat account filter follows the same principle as the active
  // device — a saved selection survives navigation instead of resetting to
  // "all accounts". Restored ids are pruned once accounts load (below).
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>(() =>
    readSavedChatDeviceIds(),
  );  const controller = useInboxController(selectedDeviceIds, canViewAll);
  const {
    search, hasMedia, chats, accounts, apiErr, query, selectedChat, chatOpenNonce,
    openChat, clearSelection, forgetChat, selectChat,
  } = controller;
  const [mobileShowMessages, setMobileShowMessages] = useState(false);
  // D27 repair: filtered (visible) row count from the list panel;
  // null until first report, then it drives the second panel.
  const [visibleChatCount, setVisibleChatCount] = useState<number | null>(null);
  const [splitPanes, setSplitPanes] = useState<SplitPaneConfig[]>([]);

  const navigate = useNavigate();

  // P2-6: the chats page subscribes to the same shared ['devices'] query
  // as the scheduled page, and uses it as the source of which devices
  // exist (pruning the saved filter, split-pane defaults). The inbox
  // response's `accounts` still drives the chat data itself; the shared
  // query only replaces it where the question is "does this device still
  // exist". Until the shared query loads (or when the user lacks
  // accounts:read and it errors), the inbox accounts are the fallback so
  // a chat-only operator loses nothing.
  const devicesQuery = useDevicesQuery();
  // Task 2.2 (U3): the saved filter holds scoped `connection::device`
  // keys, so the known ids must be scoped too — bare ids made the
  // prune drop every saved filter on reload.
  const knownDeviceIds = useMemo(() => {
    const shared = devicesQuery.data ?? [];
    if (shared.length > 0) {
      return shared.map((d) => scopedDeviceKey(d.connection_id ?? '', d.id));
    }
    return accounts.map((a) => scopedDeviceKey(a.connection_id ?? '', a.id));
  }, [devicesQuery.data, accounts]);

  useEffect(() => {
    saveChatDeviceIds(selectedDeviceIds);
  }, [selectedDeviceIds]);

  // Drop restored ids whose device no longer exists (e.g. unlinked since
  // the last visit); an empty saved filter ("all accounts") stays empty.
  useEffect(() => {
    if (knownDeviceIds.length === 0 || selectedDeviceIds.length === 0) return;
    const pruned = filterExistingDeviceIds(
      selectedDeviceIds,
      knownDeviceIds,
    );
    if (pruned.length !== selectedDeviceIds.length) setSelectedDeviceIds(pruned);
  }, [knownDeviceIds, selectedDeviceIds]);

  useEffect(() => {
    if (lastAppliedParamsRef.current === searchParamsKey) return;
    lastAppliedParamsRef.current = searchParamsKey;

    const paramDevice = searchParams.get('device')?.trim() || '';
    const rawTarget = searchParams.get('jid')?.trim() || searchParams.get('phone')?.trim() || '';
    const resolvedJid = rawTarget ? toWhatsAppJid(rawTarget) : '';
    const lowerResolved = resolvedJid.toLowerCase();
    // Task 2.9 (U12): the gateway the link was built for — without it
    // openChat falls back to the first matching gateway.
    const paramConnection = searchParams.get('connection')?.trim() || '';

    if (paramDevice && resolvedJid && lowerResolved.endsWith('@g.us')) {
      navigate(
        `/groups?device=${encodeURIComponent(paramDevice)}&jid=${encodeURIComponent(resolvedJid)}${paramConnection ? `&connection=${encodeURIComponent(paramConnection)}` : ''}`,
        {replace: true},
      );
      return;
    }

    if (
      paramDevice &&
      resolvedJid &&
      !lowerResolved.endsWith('@newsletter') &&
      lowerResolved !== 'status@broadcast'
    ) {
      setMode('unified');
      if (openChat(paramDevice, resolvedJid, paramConnection || undefined)) {
        setMobileShowMessages(true);
      } else {
        // F-11: a direct link to an ungranted device used to fail
        // silently; say why (DEVICE_FORBIDDEN, localized).
        toast.error(t.errors.DEVICE_FORBIDDEN);
      }
    } else if (paramDevice) {
      const allowed = user?.allowed_device_ids;
      if (allowed?.length && !allowed.includes(paramDevice)) {
        toast.error(t.errors.DEVICE_FORBIDDEN);
        clearSelection();
        setMobileShowMessages(false);
        return;
      }
      setMode('unified');
      setSelectedDeviceIds([paramDevice]);
      clearSelection();
      setMobileShowMessages(false);
    }
  }, [clearSelection, navigate, openChat, searchParams, searchParamsKey, t, user?.allowed_device_ids]);

  const hasActiveFilter =
    selectedDeviceIds.length > 0 || Boolean(search.trim()) || hasMedia;

  const globalChatsQuery = useQuery(createUnifiedChatsQueryOptions({
    options: {
      enabled: hasActiveFilter && !(apiErr && isGowaConnectionError(apiErr)),
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
  }));

  const jidAccountsMap = useMemo(
    () => buildJidAccountsMap([...(globalChatsQuery.data?.data ?? []), ...chats]),
    [chats, globalChatsQuery.data?.data],
  );

  const handleSwitchMode = (nextMode: WorkspaceMode) => {
    setMode(nextMode);
    if (nextMode === 'split' && splitPanes.length === 0) {
      setSplitPanes([
        {id: 'pane-1', deviceIds: knownDeviceIds[0] ? [knownDeviceIds[0]] : []},
        {id: 'pane-2', deviceIds: knownDeviceIds[1] ? [knownDeviceIds[1]] : []},
      ]);
    }
  };

  const handleAddPane = () => {
    if (splitPanes.length >= 3) return;
    const usedIds = new Set(splitPanes.flatMap((p) => p.deviceIds));
    const unusedAccountId = knownDeviceIds.find((id) => !usedIds.has(id));
    setSplitPanes((prev) => [
      ...prev,
      {
        id: `pane-${Date.now()}`,
        deviceIds: unusedAccountId ? [unusedAccountId] : [],
      },
    ]);
  };

  if (apiErr && isGowaConnectionError(apiErr)) {
    return (
      <GowaSetupNotice
        apiErr={apiErr}
        isAdmin={canViewSettings}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const modeSwitcher = (
    <button
      type="button"
      onClick={() => handleSwitchMode(mode === 'unified' ? 'split' : 'unified')}
      title={mode === 'unified' ? t.chats.splitView : t.chats.unifiedView}
      aria-label={mode === 'unified' ? t.chats.splitView : t.chats.unifiedView}
      className={cn(
        'flex size-9 cursor-pointer items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-ring @max-[340px]:size-8',
        mode === 'split'
          ? 'bg-accent text-accent-foreground'
          : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
      )}
    >
      {mode === 'unified' ? <Columns2 className="size-4" /> : <PanelLeft className="size-4" />}
    </button>
  );

  if (mode === 'split') {
    return (
      <div className="flex h-full flex-col bg-background">
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-bold text-foreground">{t.chats.splitView}</h1>
          </div>
          <div className="flex items-center gap-2">
            {splitPanes.length < 3 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddPane}
                title={t.chats.addColumn}
                aria-label={t.chats.addColumn}
              >
                <Plus className="size-3.5" />
                {/* Icon-only at 390px: «Add column» + «Unified View»
                    beside the title overflowed/clipped the header. */}
                <span className="hidden sm:inline">{t.chats.addColumn}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => handleSwitchMode('unified')}
              title={t.chats.unifiedView}
              aria-label={t.chats.unifiedView}
            >
              <PanelLeft className="size-3.5" />
              <span className="hidden sm:inline">{t.chats.unifiedView}</span>
            </Button>
          </div>
        </div>

        <div
          className={cn(
            'grid min-h-0 flex-1 gap-px bg-border',
            splitPanes.length >= 3
              ? 'grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3'
              : 'grid-cols-1 lg:grid-cols-2',
          )}
        >
          {splitPanes.map((pane, idx) => (
            <SplitWorkspacePane
              key={pane.id}
              index={idx}
              pane={pane}
              globalJidAccountsMap={jidAccountsMap}
              canRemove={splitPanes.length > 2}
              canViewAll={canViewAll}
              canAssign={canAssign}
              canClose={canClose}
              onDeviceIdsChange={(deviceIds) => {
                setSplitPanes((prev) =>
                  prev.map((p) => (p.id === pane.id ? {...p, deviceIds} : p)),
                );
              }}
              onRemove={() => {
                setSplitPanes((prev) => prev.filter((p) => p.id !== pane.id));
              }}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <>
      <SplitWorkspace
        storageKey={SIDEBAR_STORAGE_KEY}
        showDetailOnMobile={mobileShowMessages}
        sidebar={
          <InboxChatListPanel
            controller={controller}
            deviceIds={selectedDeviceIds}
            jidAccountsMap={jidAccountsMap}
            canViewAll={canViewAll}
            canAssign={canAssign}
            canClose={canClose}
            headerTitle={t.chats.pageTitle}
            headerActions={modeSwitcher}
            onSelectedDeviceIdsChange={setSelectedDeviceIds}
            onChatDeleted={(deleted) => {
              if (forgetChat(deleted)) setMobileShowMessages(false);
            }}
            onSelect={(chat) => {
              selectChat(chat);
              setMobileShowMessages(true);
            }}
            onStartChat={(deviceId, jid, connectionId) => {
              if (openChat(deviceId, jid, connectionId)) setMobileShowMessages(true);
            }}
            onVisibleCountChange={setVisibleChatCount}
          />
        }
        detail={
          selectedChat ? (
            <DeferredMessageView
              key={chatUniqueKey(selectedChat)}
              chat={selectedChat}
              openNonce={chatOpenNonce}
              otherAccounts={getOtherAccountsForChat(
                jidAccountsMap,
                selectedChat.device_id,
                selectedChat.jid,
                selectedChat.connection_id,
              )}
              onSwitchAccount={(targetDeviceId, jid, connectionId) => {
                if (openChat(targetDeviceId, jid, connectionId)) setMobileShowMessages(true);
              }}
              onBack={() => setMobileShowMessages(false)}
            />
          ) : null
        }
        emptyState={
          // PR26 (D27) + repair: with no VISIBLE chats (empty inbox
          // or a client filter like favourites hiding every row) the
          // second panel stays calm — no «اختر محادثة» instruction
          // contradicting the list state.
          (visibleChatCount ?? chats.length) === 0 ? (
            <WorkspaceEmptyState icon={MessagesSquare} title={t.chats.inboxCalmTitle} />
          ) : (
            <WorkspaceEmptyState
              icon={MessagesSquare}
              title={t.chats.selectChatPrompt}
              hint={t.chats.selectChatHint}
            />
          )
        }
      />
    </>
  );
}
