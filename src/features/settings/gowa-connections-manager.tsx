import {useMemo, useState} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from 'react-router-dom';
import {Pencil, Plus, Power, PowerOff, Trash2} from 'lucide-react';
import {toast} from 'sonner';
import {
  deleteGowaConnection,
  disableGowaConnection,
  enableGowaConnection,
  listGowaConnections,
} from '@/api/client';
import type {GowaConnection, GowaConnectionStatus} from '@/api/types';

import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {useDevicesQuery} from '@/components/device-selector-bar';
import {GowaConnectionForm} from '@/features/settings/gowa-connection-form';
import {invalidateConnectionScopedQueries} from '@/lib/connection-invalidation';
import {isBridgeStatusFresh, useBridgeStatusStore} from '@/lib/bridge-status';
import {useWsStore} from '@/lib/ws';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

const STATUS_STYLES: Record<GowaConnectionStatus, string> = {
  connected: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
  connecting: 'border-sky-500/30 bg-sky-500/10 text-sky-800 dark:text-sky-300',
  unreachable: 'border-destructive/30 bg-destructive/10 text-destructive',
  auth_failed: 'border-destructive/30 bg-destructive/10 text-destructive',
  disabled: 'border-border bg-muted/40 text-muted-foreground',
  unknown: 'border-border bg-muted/40 text-muted-foreground',
};

// Stage 6 (multi-gateway): Settings > Gowa Server Connection now holds
// MULTIPLE connections. Each card shows the name, the LTR URL, the status
// (text, never colour alone), the device count, and edit / enable-disable /
// delete. Add/edit reuses `GowaConnectionForm`; a save there is disabled
// until the current values test successfully (see the form).
export function GowaConnectionsManager({canWrite}: {canWrite: boolean}) {
  const {t} = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const connectionsQuery = useQuery({
    queryKey: ['gowa-connections'],
    queryFn: listGowaConnections,
    // Task 2.4 (U5): fallback polling while no BRIDGE_STATUS frame has
    // arrived yet — the live frame replaces this snapshot the moment it
    // lands (see liveStatusById below).
    refetchInterval: 30_000,
  });
  // Task 2.4 (U5): the latest BRIDGE_STATUS frame, when one has arrived.
  // Review fix (2.4 expiry): the frame is trusted ONLY while it is
  // fresh (~60s) AND the socket is still up — a dropped socket leaves
  // the last frame on screen forever, shadowing the newer REST
  // snapshot. Otherwise the REST snapshot (30s polling) wins.
  const liveConnections = useBridgeStatusStore((state) => state.connections);
  const liveReceivedAt = useBridgeStatusStore((state) => state.receivedAt);
  const wsStatus = useWsStore((state) => state.status);
  const liveIsFresh = isBridgeStatusFresh(liveReceivedAt) && wsStatus === 'connected';
  const liveStatusById = useMemo(() => {
    const byId = new Map<string, GowaConnectionStatus>();
    if (!liveIsFresh) return byId;
    for (const connection of liveConnections) {
      byId.set(connection.connection_id, connection.status);
    }
    return byId;
  }, [liveConnections, liveIsFresh]);
  const devicesQuery = useDevicesQuery();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<GowaConnection | null>(null);
  const [deleting, setDeleting] = useState<GowaConnection | null>(null);

  const connections = connectionsQuery.data ?? [];
  const deviceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const device of devicesQuery.data ?? []) {
      if (!device.connection_id) continue;
      counts.set(device.connection_id, (counts.get(device.connection_id) ?? 0) + 1);
    }
    return counts;
  }, [devicesQuery.data]);

  // Task 2.6 (U10): one shared invalidation for every connection-scoped
  // list — a gateway change must not leave groups, schedules, or
  // contacts showing the pre-change snapshot.
  const invalidate = () => {
    invalidateConnectionScopedQueries(queryClient);
  };

  const toggleMutation = useMutation({
    mutationFn: (connection: GowaConnection) =>
      connection.enabled ? disableGowaConnection(connection.id) : enableGowaConnection(connection.id),
    onSuccess: (saved) => {
      toastWithView(
        saved.enabled ? t.settings.gateways.enabledToast : t.settings.gateways.disabledToast,
        {label: t.scheduled.viewAction, to: '/settings', navigate},
      );
      invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteGowaConnection(id),
    onSuccess: () => {
      toastWithView(t.settings.gateways.deletedToast, {
        label: t.scheduled.viewAction,
        to: '/settings',
        navigate,
      });
      setDeleting(null);
      invalidate();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const formActive = adding || editing !== null;

  return (
    <section className="flex max-w-2xl flex-col gap-4" aria-label={t.settings.gateways.title}>
      {/* VIS-SEP-01: the uncarded section gets a header hairline, like the
          card headers of the policy / canned sections below. */}
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border pb-4">
        <div>
          <h2 className="text-base font-bold text-foreground">{t.settings.gateways.title}</h2>
          <p className="text-xs text-muted-foreground">{t.settings.gateways.subtitle}</p>
        </div>
        {canWrite && !formActive && (
          <Button type="button" onClick={() => setAdding(true)} data-testid="gateway-add-btn">
            <Plus className="size-4" />
            <span>{t.settings.gateways.addButton}</span>
          </Button>
        )}
      </div>

      {!canWrite && (
        <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground">
          {t.settings.readOnlyNotice}
        </div>
      )}

      {formActive && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold text-foreground">
            {editing ? t.settings.gateways.editTitle : t.settings.gateways.addTitle}
          </h3>
          <GowaConnectionForm
            key={editing?.id ?? 'new'}
            connection={editing ?? undefined}
            canWrite={canWrite}
            onSaved={() => {
              setAdding(false);
              setEditing(null);
            }}
            onCancel={() => {
              setAdding(false);
              setEditing(null);
            }}
          />
        </div>
      )}

      {connectionsQuery.isLoading ? (
        <div className="rounded-xl border border-border bg-card p-6 text-xs text-muted-foreground">
          {t.loading}
        </div>
      ) : connectionsQuery.isError ? (
        // Task 2.8 (U9): a failed fetch is not "no connections yet" —
        // say so, show the server's message, and offer a retry.
        <div
          data-testid="gateways-load-error"
          className="flex flex-col gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-6 text-xs"
        >
          <p className="font-semibold text-destructive">{t.settings.gateways.loadError}</p>
          <p className="text-muted-foreground">{toApiError(connectionsQuery.error).message}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void connectionsQuery.refetch()}
            >
              {t.retry}
            </Button>
          </div>
        </div>
      ) : connections.length === 0 && !formActive ? (
        <div className="rounded-xl border border-border bg-card p-6 text-xs text-muted-foreground">
          {t.settings.gateways.emptyList}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {connections.map((connection) => {
            // Task 2.4 (U5): prefer the live bridge status for this
            // connection when a frame has arrived; the REST snapshot is
            // only the fallback for before the first frame.
            const liveStatus = liveStatusById.get(connection.id);
            const status = liveStatus ?? connection.status;
            return (
            <li
              key={connection.id}
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
              data-testid={`gateway-card-${connection.id}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {connection.name}
                  </p>
                  <p dir="ltr" className="truncate text-left font-mono text-[11px] text-muted-foreground">
                    {connection.url}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLES[status]}`}
                >
                  {t.settings.gateways.status[status]}
                </span>
              </div>

              {/* VIS-SEP-01: the actions row is a card footer, separated
                  like the form footers (border-t) in this same page. */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <span className="text-xs text-muted-foreground">
                  {t.settings.gateways.devicesCount(deviceCounts.get(connection.id) ?? 0)}
                </span>
                {canWrite && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`gateway-edit-btn-${connection.id}`}
                      onClick={() => {
                        setAdding(false);
                        setEditing(connection);
                      }}
                    >
                      <Pencil className="size-3.5" />
                      <span>{t.editAction}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`gateway-toggle-btn-${connection.id}`}
                      disabled={toggleMutation.isPending}
                      onClick={() => toggleMutation.mutate(connection)}
                    >
                      {connection.enabled ? (
                        <PowerOff className="size-3.5" />
                      ) : (
                        <Power className="size-3.5" />
                      )}
                      <span>
                        {connection.enabled
                          ? t.settings.gateways.disableButton
                          : t.settings.gateways.enableButton}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`gateway-delete-btn-${connection.id}`}
                      onClick={() => setDeleting(connection)}
                    >
                      <Trash2 className="size-3.5" />
                      <span>{t.deleteAction}</span>
                    </Button>
                  </div>
                )}
              </div>

              {(status === 'unreachable' || status === 'auth_failed') &&
                connection.last_error && (
                  <p className="text-xs text-destructive">{connection.last_error}</p>
                )}
            </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t.settings.gateways.deleteTitle}
        description={deleting ? t.settings.gateways.deleteDesc(deleting.name) : undefined}
        className="sm:max-w-sm"
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => setDeleting(null)}>
            {t.cancel}
          </Button>
          <Button
            variant="destructive"
            data-testid="gateway-confirm-delete-btn"
            disabled={deleteMutation.isPending}
            onClick={() => deleting && deleteMutation.mutate(deleting.id)}
          >
            {t.confirmDelete}
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
