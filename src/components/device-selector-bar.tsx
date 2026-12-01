import {useCallback, useEffect, useRef, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../shared/gateway-identity.ts';
import {useQuery} from '@tanstack/react-query';
import {AlertCircle, RefreshCw, Smartphone} from 'lucide-react';
import {Link} from 'react-router-dom';
import {listDevices} from '@/api/client';
import type {RegistryDevice} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {
  parseScopedDeviceKey,
  scopedDeviceKey,
} from '../../shared/gateway-identity.ts';
import {
  readSavedActiveDevicePair,
  saveActiveDeviceId,
  saveActiveDevicePair,
} from '@/lib/active-device';
import {useI18n} from '@/lib/i18n';
import {toApiError} from '@/lib/http';

/**
 * P2-6: the one shared devices query. Every page that needs the device
 * list (chats, scheduled, accounts, account, misc, schedule dialogs)
 * subscribes to this `['devices', connectionId]` key instead of issuing its own fetch,
 * so all of them see the same list from the same fetch. `refetchInterval`
 * is only used by the accounts page's live polling.
 */
export function useDevicesQuery(options?: {refetchInterval?: number; connectionId?: string}) {
  return useQuery({
    queryKey: ['devices', options?.connectionId ?? TRANSITIONAL_CONNECTION_ID],
    queryFn: listDevices,
    retry: 1,
    ...(options?.refetchInterval !== undefined
      ? {refetchInterval: options.refetchInterval}
      : {}),
  });
}

export function useActiveDevice(preferredDeviceId?: string) {
  // Stage 6 (multi-gateway): the active device is a
  // (connectionId, deviceId) pair — the same device id can exist on two
  // connections. `selectedDeviceId` stays bare for existing callers
  // (page queries are device-scoped server-side); the pair is what the
  // selectors and the persisted choice use.
  const [selectedPair, setSelectedPairState] = useState<{
    connectionId: string;
    deviceId: string;
  }>(() => {
    if (preferredDeviceId) return {connectionId: '', deviceId: preferredDeviceId};
    return readSavedActiveDevicePair() ?? {connectionId: '', deviceId: ''};
  });
  const selectedDeviceId = selectedPair.deviceId;
  const selectedConnectionId = selectedPair.connectionId;
  // A device passed explicitly (URL param / user pick) stays selected even
  // while offline; a device restored from storage must still be logged in.
  const userChoseRef = useRef(Boolean(preferredDeviceId));
  const setSelectedDevicePair = useCallback((connectionId: string, deviceId: string) => {
    userChoseRef.current = true;
    setSelectedPairState({connectionId, deviceId});
  }, []);
  const {
    data: devices = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useDevicesQuery();

  // Accepts a bare id (legacy callers) or a scoped `connection::device`
  // key (what the selectors now emit). A bare id keeps the current
  // connection when the device exists on it, else the device's known
  // connection from the list, else ''.
  const setSelectedDeviceId = useCallback(
    (id: string) => {
      const parsed = parseScopedDeviceKey(id);
      if (parsed) {
        setSelectedDevicePair(parsed.connectionId, parsed.deviceId);
        return;
      }
      userChoseRef.current = true;
      setSelectedPairState((prev) => {
        if (prev.deviceId === id) return prev;
        const match =
          devices.find(
            (d) => d.id === id && (d.connection_id ?? '') === prev.connectionId,
          ) ?? devices.find((d) => d.id === id);
        return {connectionId: match?.connection_id ?? '', deviceId: id};
      });
    },
    [devices, setSelectedDevicePair],
  );

  useEffect(() => {
    if (selectedPair.deviceId) {
      saveActiveDevicePair(selectedPair.connectionId, selectedPair.deviceId);
    } else {
      saveActiveDeviceId('');
    }
  }, [selectedPair]);

  useEffect(() => {
    if (isLoading) return;
    if (devices.length === 0) {
      if (selectedPair.deviceId) setSelectedPairState({connectionId: '', deviceId: ''});
      return;
    }
    if (preferredDeviceId && devices.some((d) => d.id === preferredDeviceId)) {
      const preferred =
        devices.find(
          (d) => d.id === preferredDeviceId && (d.connection_id ?? '') === selectedPair.connectionId,
        ) ?? devices.find((d) => d.id === preferredDeviceId)!;
      if (
        selectedPair.deviceId !== preferredDeviceId ||
        selectedPair.connectionId !== (preferred.connection_id ?? '')
      ) {
        userChoseRef.current = true;
        setSelectedPairState({
          connectionId: preferred.connection_id ?? '',
          deviceId: preferredDeviceId,
        });
      }
      return;
    }
    const current =
      devices.find(
        (d) => d.id === selectedPair.deviceId && (d.connection_id ?? '') === selectedPair.connectionId,
      ) ??
      (selectedPair.connectionId === ''
        ? devices.find((d) => d.id === selectedPair.deviceId)
        : undefined);
    if (current && (userChoseRef.current || current.state === 'logged_in')) return;
    const saved = readSavedActiveDevicePair();
    const fallback =
      (saved
        ? devices.find(
            (d) =>
              d.id === saved.deviceId &&
              (d.connection_id ?? '') === saved.connectionId &&
              d.state === 'logged_in',
          )
        : undefined) ??
      devices.find((d) => d.state === 'logged_in') ??
      devices[0];
    if (
      fallback &&
      (fallback.id !== selectedPair.deviceId ||
        (fallback.connection_id ?? '') !== selectedPair.connectionId)
    ) {
      userChoseRef.current = false;
      setSelectedPairState({
        connectionId: fallback.connection_id ?? '',
        deviceId: fallback.id,
      });
    }
  }, [devices, isLoading, preferredDeviceId, selectedPair]);

  // Task 2.3 (U4): the bare fallback picks the first device with the id
  // — on two connections that is the wrong gateway. Fall back to a bare
  // match only when no connection was chosen at all (legacy '' pair).
  const selectedDevice: RegistryDevice | null =
    devices.find(
      (d) => d.id === selectedDeviceId && (d.connection_id ?? '') === selectedConnectionId,
    ) ??
    (selectedConnectionId === ''
      ? devices.find((d) => d.id === selectedDeviceId)
      : undefined) ??
    null;

  return {
    devices,
    selectedDevice,
    selectedDeviceId,
    selectedConnectionId,
    selectedDevicePair: selectedPair,
    setSelectedDeviceId,
    setSelectedDevicePair,
    isLoading,
    isFetching,
    error,
    refetch,
  };
}

export function SidebarAccountSelect({
  devices,
  selectedDevice,
  selectedDeviceId,
  onSelectDevice,
}: {
  devices: RegistryDevice[];
  selectedDevice: RegistryDevice | null;
  selectedDeviceId: string;
  onSelectDevice: (id: string) => void;
}) {
  const {t} = useI18n();
  if (devices.length === 0) return null;
  const isOffline = selectedDevice && selectedDevice.state !== 'logged_in';
  // Stage 6 (multi-gateway): option values are scoped `connection::device`
  // keys — the same device id on two connections is two distinct options,
  // labelled with the connection name.
  const selectedKey = selectedDevice
    ? scopedDeviceKey(selectedDevice.connection_id ?? '', selectedDevice.id)
    : '';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />
        <select
          aria-label={t.deviceSelector.label}
          value={selectedKey}
          onChange={(e) => onSelectDevice(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-secondary/70 px-2.5 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {devices.map((dev) => {
            const key = scopedDeviceKey(dev.connection_id ?? '', dev.id);
            const title = dev.resolved_name || dev.alias || dev.display_name || dev.id;
            const statusText =
              dev.state === 'logged_in'
                ? t.deviceSelector.stateLoggedIn
                : t.deviceSelector.stateOffline;
            return (
              <option key={key} value={key}>
                {title} ({dev.phone_number || dev.id})
                {dev.connection_name ? ` — ${dev.connection_name}` : ''} · {statusText}
              </option>
            );
          })}
        </select>
      </div>
      {isOffline && (
        <p className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertCircle className="size-3 shrink-0" />
          <span className="truncate">{t.deviceSelector.offlineNotice}</span>
        </p>
      )}
    </div>
  );
}

export function DeviceSelectorBar({
  devices,
  selectedDevice,
  selectedDeviceId,
  onSelectDevice,
  isLoading,
  isFetching,
  error,
  onRefresh,
  actions,
}: {
  devices: RegistryDevice[];
  selectedDevice: RegistryDevice | null;
  selectedDeviceId: string;
  onSelectDevice: (id: string) => void;
  isLoading: boolean;
  isFetching?: boolean;
  error: unknown;
  onRefresh?: () => void;
  actions?: React.ReactNode;
}) {
  const {t} = useI18n();

  if (isLoading) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-9 w-28" />
      </div>
    );
  }

  if (error) {
    const err = toApiError(error);
    return (
      <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-destructive">
            <AlertCircle className="size-4 shrink-0" />
            <span>{err.message}</span>
          </div>
          <div className="flex items-center gap-2">
            {onRefresh && (
              <Button variant="outline" size="sm" onClick={onRefresh}>
                <RefreshCw className="size-3.5" />
                <span>{t.retry}</span>
              </Button>
            )}
            <Link
              to="/settings"
              className="inline-flex h-8 items-center rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted whitespace-nowrap shrink-0"
            >
              {t.chats.goToSettings}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (devices.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-center">
        <Smartphone className="mx-auto size-8 text-muted-foreground" />
        <p className="mt-2 text-sm font-semibold text-foreground">
          {t.deviceSelector.noDevicesTitle}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{t.deviceSelector.noDevicesDesc}</p>
        <div className="mt-4">
          <Link
            to="/accounts"
            className="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 whitespace-nowrap"
          >
            {t.deviceSelector.goToAccounts}
          </Link>
        </div>
      </div>
    );
  }

  const isOffline = selectedDevice && selectedDevice.state !== 'logged_in';

  // Task 2.3 (U4): option values are scoped `connection::device` keys —
  // the same device id on two connections is two distinct options,
  // labelled with the connection name (same as SidebarAccountSelect).
  const selectedKey = selectedDevice
    ? scopedDeviceKey(selectedDevice.connection_id ?? '', selectedDevice.id)
    : '';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <label
            htmlFor="active-device-select"
            className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground whitespace-nowrap"
          >
            <Smartphone className="size-3.5" />
            <span>{t.deviceSelector.label}</span>
          </label>
          <select
            id="active-device-select"
            value={selectedKey}
            onChange={(e) => onSelectDevice(e.target.value)}
            className="h-9 min-w-[220px] max-w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {devices.map((dev) => {
              const key = scopedDeviceKey(dev.connection_id ?? '', dev.id);
              const title = dev.resolved_name || dev.alias || dev.display_name || dev.id;
              const statusText =
                dev.state === 'logged_in'
                  ? t.deviceSelector.stateLoggedIn
                  : t.deviceSelector.stateOffline;
              return (
                <option key={key} value={key}>
                  {title} ({dev.phone_number || dev.id})
                  {dev.connection_name ? ` — ${dev.connection_name}` : ''} — {statusText}
                </option>
              );
            })}
          </select>
          {onRefresh && (
            <Button
              variant="outline"
              size="icon"
              onClick={onRefresh}
              disabled={isFetching}
              title={isFetching ? t.deviceSelector.refreshingTitle : t.refresh}
              aria-label={t.refresh}
            >
              <RefreshCw className={`size-4 ${isFetching ? 'animate-spin' : ''}`} />
            </Button>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>

      {isOffline && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertCircle className="size-3.5 shrink-0" />
          <span>{t.deviceSelector.offlineNotice}</span>
        </div>
      )}
    </div>
  );
}
