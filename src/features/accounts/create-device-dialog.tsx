import {useEffect, useMemo, useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Loader2, Plus} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {createDevice, listGowaConnections} from '@/api/client';

import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {invalidateConnectionScopedQueries} from '@/lib/connection-invalidation';
import {isValidDeviceName} from '@/lib/device-name';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

// PR16 (D1 / R-E1, R-E5): the embedded server's option value in the
// connection picker. It is NOT a connection id — the backend treats a
// missing connection_id as the embedded manager, so the mutation maps
// this back to undefined. A dedicated value (not '') keeps it distinct
// from the "choose a connection" placeholder.
const EMBEDDED_CONNECTION_VALUE = 'embedded';

export function CreateDeviceDialog({compact = false}: {compact?: boolean}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [deviceId, setDeviceId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [connectionId, setConnectionId] = useState('');

  // Stage 6 (multi-gateway): the device is created on ONE connection,
  // chosen here. The embedded server is always a valid target (the
  // backend creates the slot on it when no connection_id is sent), so
  // it is always offered first — even when no remote connection is
  // registered, the form never strands on an empty list (PR16, R-E5).
  const connectionsQuery = useQuery({
    queryKey: ['gowa-connections'],
    queryFn: listGowaConnections,
    enabled: open,
  });
  const enabledConnections = (connectionsQuery.data ?? []).filter((c) => c.enabled);
  const connectionOptions = useMemo(
    () => [
      {id: EMBEDDED_CONNECTION_VALUE, name: t.accounts.embeddedConnection},
      ...enabledConnections,
    ],
    // enabledConnections is derived from the query data; the data
    // reference is the stable dependency.
    [connectionsQuery.data, t.accounts.embeddedConnection],
  );
  // Pre-select only once the list is known and it holds exactly one
  // choice: with more than one connection no choice is made on the
  // user's behalf. A failed fetch leaves the choice to the user too
  // (the embedded option is still offered).
  const connectionsLoaded = !connectionsQuery.isLoading && !connectionsQuery.isError;
  useEffect(() => {
    if (!open || !connectionsLoaded) return;
    if (connectionOptions.length === 1) {
      setConnectionId(connectionOptions[0].id);
    }
  }, [open, connectionsLoaded, connectionOptions]);

  // F-10: instant validation mirroring the server's English-only
  // name rule (D21) — an Arabic name must fail here with a clear
  // message, not after submit with the server's English error. At
  // least one of display name / device ID is required server-side.
  const displayNameInvalid = displayName.trim() !== '' && !isValidDeviceName(displayName.trim());
  const deviceIdInvalid = deviceId.trim() !== '' && !isValidDeviceName(deviceId.trim());
  const nameMissing = displayName.trim() === '' && deviceId.trim() === '';
  const nameError = displayNameInvalid || deviceIdInvalid
    ? t.accounts.nameInvalid
    : nameMissing
      ? t.accounts.nameRequired
      : null;

  const mutation = useMutation({
    mutationFn: () =>
      createDevice({
        device_id: deviceId.trim() || undefined,
        display_name: displayName.trim() || undefined,
        connection_id:
          connectionId === EMBEDDED_CONNECTION_VALUE ? undefined : connectionId || undefined,
      }),
    onSuccess: () => {
      toastWithView(t.accounts.createdToast, {
        label: t.scheduled.viewAction,
        to: '/accounts',
        navigate,
      });
      // Task 2.6 (U10): a new device changes every connection-scoped
      // list, not just the devices list and the inbox.
      invalidateConnectionScopedQueries(queryClient);
      setDeviceId('');
      setDisplayName('');
      setConnectionId('');
      setOpen(false);
    },
    onError: (err) => {
      const apiErr = toApiError(err);
      // PR16: at the plan limit show an understandable message, not the
      // raw QUOTA_EXCEEDED code. The dialog stays open with the inputs
      // kept (only onSuccess clears them).
      if (apiErr.code === 'QUOTA_EXCEEDED') {
        toast.error(t.accounts.planLimitReached);
        return;
      }
      toast.error(apiErr.message);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate();
  };

  return (
    <>
      {compact ? (
        // D26 repair: labelled, not icon-only — once an account exists
        // this header button is the add-account path, and a bare "+"
        // with a tooltip was not findable (Instinct PR25 evaluation).
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={t.accounts.addAccount}
          aria-label={t.accounts.addAccount}
          className="flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Plus className="size-4" />
          <span>{t.accounts.addAccount}</span>
        </button>
      ) : (
        <Button onClick={() => setOpen(true)}>
          <Plus className="size-4" />
          <span>{t.accounts.addAccount}</span>
        </Button>
      )}

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t.accounts.createTitle}
        description={t.accounts.createDesc}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="device-display-name">{t.accounts.displayNameOptional}</Label>
            <Input
              id="device-display-name"
              dir="ltr"
              aria-invalid={displayNameInvalid}
              placeholder={t.accounts.displayNamePlaceholder}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="device-connection">{t.accounts.createConnectionLabel}</Label>
            <select
              id="device-connection"
              data-testid="create-device-connection"
              value={connectionId}
              disabled={connectionsQuery.isLoading}
              onChange={(event) => setConnectionId(event.target.value)}
              className="h-10 w-full cursor-pointer rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              <option value="">{t.accounts.chooseConnection}</option>
              {connectionOptions.map((conn) => (
                <option key={conn.id} value={conn.id}>
                  {conn.name}
                </option>
              ))}
            </select>
            {connectionsQuery.isError && (
              // Task 2.8 (U9): a failed fetch is not "no enabled
              // connection" — say so and offer a retry. The embedded
              // option stays offered: the failure concerns the remote
              // list, not the embedded server.
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold text-destructive">
                  {t.accounts.connectionsLoadError}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void connectionsQuery.refetch()}
                >
                  {t.retry}
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="device-custom-id">{t.accounts.deviceIdOptional}</Label>
            <Input
              id="device-custom-id"
              dir="ltr"
              aria-invalid={deviceIdInvalid}
              placeholder={t.accounts.deviceIdPlaceholder}
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
            />
          </div>

          <p className="text-xs text-muted-foreground">{t.accounts.nameEnglishHint}</p>
          {nameError && (
            <p
              role="alert"
              className={`text-xs font-semibold ${
                nameMissing ? 'text-muted-foreground' : 'text-destructive'
              }`}
            >
              {nameError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t.cancel}
            </Button>
            <Button type="submit" disabled={mutation.isPending || !connectionId || nameError !== null}>
              {mutation.isPending && <Loader2 className="size-4 animate-spin" />}
              <span>{t.accounts.createSubmit}</span>
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
