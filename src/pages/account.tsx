import {useMemo, useState} from 'react';
import {scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {useQuery} from '@tanstack/react-query';
import {RefreshCw, Search} from 'lucide-react';
import {useSearchParams} from 'react-router-dom';
import {listAccountContacts} from '@/api/client';
import {ContactAvatar} from '@/components/contact-avatar';
import {SidebarAccountSelect, useActiveDevice} from '@/components/device-selector-bar';
import {
  GowaSetupNotice,
  isGowaConnectionError,
  SplitWorkspace,
  WorkspaceEmptyState,
} from '@/components/layout/split-workspace';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
import {accountErrorMessage} from '@/features/accounts/account-display';
import {AccountLookupDetail} from '@/features/accounts/account-lookup-detail';
import {useAccountLookup} from '@/features/accounts/use-account-lookup';
import {formatJidPhone} from '@/features/chat/display-name';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {matchesNormalizedQuery} from '@/lib/phone';
import {cn} from '@/lib/utils';
import {hasUserAnyPermission, hasUserPermission, useAuthStore} from '@/stores/auth';

const SIDEBAR_STORAGE_KEY = 'gowa-lite:account-sidebar-width';

export default function AccountPage() {
  const {t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const canReadChats = hasUserPermission(user, 'chats:read');
  const canViewSettings = hasUserAnyPermission(user, ['settings:read', 'settings:write']);
  const [searchParams] = useSearchParams();
  const initialDeviceParam = searchParams.get('device') ?? undefined;

  const deviceState = useActiveDevice(initialDeviceParam);
  const deviceId = deviceState.selectedDeviceId;
  const connectionId = deviceState.selectedConnectionId;
  const activeDevice = deviceState.selectedDevice;

  const [contactSearch, setContactSearch] = useState('');
  const [selectedContactName, setSelectedContactName] = useState('');
  const [lookupTarget, setLookupTarget] = useState('');
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  const lookup = useAccountLookup(deviceId, connectionId);

  const contactsQuery = useQuery({
    // Task 2.7 (U13): the key is tagged with the scoped pair — the same
    // device id on two connections must not share one cached list.
    queryKey: ['account-contacts', scopedDeviceKey(connectionId, deviceId)],
    queryFn: () => listAccountContacts(deviceId, connectionId),
    enabled: Boolean(deviceId),
    retry: 1,
  });

  const contacts = useMemo(() => contactsQuery.data ?? [], [contactsQuery.data]);
  const filteredContacts = useMemo(() => {
    if (!contactSearch.trim()) return contacts;
    return contacts.filter((c) =>
      matchesNormalizedQuery([c.name, formatJidPhone(c.jid), c.jid], contactSearch),
    );
  }, [contacts, contactSearch]);

  const typedTarget = contactSearch.trim();
  // Keep the detail mounted while a lookup error is showing: clearing
  // the target used to unmount the panel silently (no message); now
  // the empty-target required message stays visible in the panel.
  const hasDetail = Boolean(lookupTarget.trim()) || Boolean(lookup.lookupError);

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

  return (
    <SplitWorkspace
      storageKey={SIDEBAR_STORAGE_KEY}
      showDetailOnMobile={mobileShowDetail && hasDetail}
      sidebar={
        <div className="flex h-full min-h-0 flex-col bg-card">
          {/* 58px Sidebar Header */}
          <div className="flex h-[58px] shrink-0 items-center justify-between gap-2 px-4">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-xl font-bold tracking-tight text-foreground">
                {t.account.pageTitle}
              </h1>
              {contacts.length > 0 && (
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  {contacts.length}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                void deviceState.refetch();
                if (deviceId) void contactsQuery.refetch();
              }}
              disabled={deviceState.isFetching || contactsQuery.isFetching}
              title={t.refresh}
              aria-label={t.refresh}
              className="flex size-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw
                className={cn(
                  'size-4',
                  (deviceState.isFetching || contactsQuery.isFetching) && 'animate-spin',
                )}
              />
            </button>
          </div>

          {/* Account Switcher & Unified Search/Inspect Input */}
          <div className="flex flex-col gap-2.5 border-b border-border/60 px-3 pb-3">
            <SidebarAccountSelect
              devices={deviceState.devices}
              selectedDevice={activeDevice}
              selectedDeviceId={deviceId}
              onSelectDevice={(id) => {
                lookup.resetForDevice(id);
                deviceState.setSelectedDeviceId(id);
                setLookupTarget('');
                setSelectedContactName('');
                setMobileShowDetail(false);
              }}
            />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!typedTarget) return;
                setSelectedContactName('');
                setLookupTarget(typedTarget);
                setMobileShowDetail(true);
                lookup.runLookup(typedTarget);
              }}
              className="relative"
            >
              <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder={t.account.searchAndLookupPlaceholder}
                className="h-9 w-full rounded-full bg-secondary ps-10 pe-4 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
            </form>
          </div>

          {/* Contacts & Direct Inspect Rows */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {typedTarget && (
              <button
                type="button"
                onClick={() => {
                  setSelectedContactName('');
                  setLookupTarget(typedTarget);
                  setMobileShowDetail(true);
                  lookup.runLookup(typedTarget);
                }}
                className="mb-1.5 flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-start text-xs font-medium text-primary transition-colors hover:bg-primary/10"
              >
                <Search className="size-4 shrink-0" />
                <span className="truncate">{t.account.inspectTypedTarget(typedTarget)}</span>
              </button>
            )}

            {deviceState.isLoading || contactsQuery.isLoading ? (
              <div className="space-y-0.5" aria-busy="true">
                {Array.from({length: 6}).map((_, index) => (
                  <Skeleton key={index} className="h-14 w-full" />
                ))}
              </div>
            ) : deviceErr ? (
              <div className="p-6 text-center text-sm text-destructive">{deviceErr.message}</div>
            ) : !deviceId ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                <p className="font-medium text-foreground">{t.deviceSelector.noDevicesTitle}</p>
                <p className="mt-1">{t.deviceSelector.noDevicesDesc}</p>
              </div>
            ) : contactsQuery.error ? (
              <div className="p-6 text-center text-xs text-destructive">
                {accountErrorMessage(contactsQuery.error, t, t.account.contactsLoadError)}
              </div>
            ) : filteredContacts.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                {t.account.contactsEmpty}
              </div>
            ) : (
              <ul className="divide-y divide-border/60 space-y-0.5">
                {filteredContacts.map((contact) => {
                  const phoneLabel = formatJidPhone(contact.jid);
                  const display = contact.name || phoneLabel || contact.jid;
                  const isSelected = lookupTarget === contact.jid;

                  return (
                    <li key={contact.jid}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedContactName(display);
                          setLookupTarget(contact.jid);
                          setMobileShowDetail(true);
                          lookup.runLookup(contact.jid);
                        }}
                        className={cn(
                          'flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-start transition-colors',
                          isSelected ? 'bg-secondary' : 'hover:bg-secondary/60',
                        )}
                      >
                        <ContactAvatar
                          deviceId={deviceId}
                          connectionId={connectionId}
                          jid={contact.jid}
                          name={display}
                          sizeClass="size-10"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14px] font-medium text-foreground">
                            {display}
                          </p>
                          <p
                            dir="ltr"
                            className="truncate font-mono text-[11px] tabular-nums text-muted-foreground"
                          >
                            {phoneLabel || contact.jid}
                          </p>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      }
      detail={
        hasDetail ? (
          <AccountLookupDetail
            deviceId={deviceId}
            connectionId={connectionId}
            lookupTarget={lookupTarget}
            selectedContactName={selectedContactName}
            onLookupTargetChange={setLookupTarget}
            onClearSelectedContactName={() => setSelectedContactName('')}
            onBack={() => setMobileShowDetail(false)}
            canReadChats={canReadChats}
            lookup={lookup}
          />
        ) : null
      }
      emptyState={
        <WorkspaceEmptyState
          icon={Search}
          title={t.account.selectContactPrompt}
          hint={t.account.selectContactHint}
        />
      }
    />
  );
}
