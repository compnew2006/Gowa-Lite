import {useMemo, useState} from 'react';
import {AlertCircle, Search} from 'lucide-react';
import {scopedDeviceKey} from '../../../shared/gateway-identity.ts';
import type {RegistryDevice} from '@/api/types';
import {AccountRowButton} from '@/features/accounts/account-row';
import {useI18n} from '@/lib/i18n';
import {matchesNormalizedQuery} from '@/lib/phone';

/** Same match fields as the accounts page search (name/alias/id/phone/JID). */
export function filterAccountListDevices(
  devices: RegistryDevice[],
  query: string,
): RegistryDevice[] {
  if (!query.trim()) return devices;
  return devices.filter((dev) =>
    matchesNormalizedQuery(
      [dev.resolved_name, dev.alias, dev.display_name, dev.id, dev.phone_number, dev.jid],
      query,
    ),
  );
}

/**
 * The accounts list for the misc sidebar: the standard account rows (see
 * AccountRowButton / AccountsPage) instead of a dropdown widget, so
 * accounts look the same in misc as on every other screen. Picking a row
 * changes the active device, exactly like the dropdown did. The list is
 * capped in height with its own scroll so the mode pills and the content
 * list below stay reachable with many accounts.
 */
export function AccountListSelect({
  devices,
  selectedDeviceId,
  selectedConnectionId,
  onSelectDevice,
}: {
  devices: RegistryDevice[];
  selectedDeviceId: string;
  // Stage 6 (multi-gateway): the same device id on two connections is two
  // rows — selection is by pair, and onSelectDevice receives the scoped
  // `connection::device` key (useActiveDevice parses it).
  selectedConnectionId?: string;
  onSelectDevice: (id: string) => void;
}) {
  const {t} = useI18n();
  const [search, setSearch] = useState('');
  const visibleDevices = useMemo(
    () => filterAccountListDevices(devices, search),
    [devices, search],
  );
  const selectedDevice =
    devices.find(
      (d) => d.id === selectedDeviceId && (d.connection_id ?? '') === (selectedConnectionId ?? ''),
    ) ??
    devices.find((d) => d.id === selectedDeviceId) ??
    null;
  const isOffline = selectedDevice && selectedDevice.state !== 'logged_in';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t.deviceSelector.label}
        </span>
        <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
          {devices.length}
        </span>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.accounts.searchPlaceholder}
          aria-label={t.accounts.searchPlaceholder}
          className="h-9 w-full rounded-full bg-secondary ps-10 pe-4 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
        />
      </div>
      {visibleDevices.length === 0 ? (
        <p className="p-3 text-center text-xs text-muted-foreground">{t.accounts.noMatches}</p>
      ) : (
        <ul className="max-h-60 divide-y divide-border/60 space-y-0.5 overflow-y-auto pe-0.5">
          {visibleDevices.map((dev) => (
            <li key={scopedDeviceKey(dev.connection_id ?? '', dev.id)}>
              <AccountRowButton
                device={dev}
                isSelected={
                  dev.id === selectedDeviceId &&
                  (dev.connection_id ?? '') === (selectedConnectionId ?? '')
                }
                onSelect={(_id, device) =>
                  onSelectDevice(scopedDeviceKey(device.connection_id ?? '', device.id))
                }
              />
            </li>
          ))}
        </ul>
      )}
      {isOffline && (
        <p className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertCircle className="size-3 shrink-0" />
          <span className="truncate">{t.deviceSelector.offlineNotice}</span>
        </p>
      )}
    </div>
  );
}
