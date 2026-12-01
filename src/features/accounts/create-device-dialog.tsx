import {useEffect, useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Loader2, Plus} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {createDevice} from '@/api/client';
import {listGowaConnections} from '@/api/requests/settings';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {invalidateConnectionScopedQueries} from '@/lib/connection-invalidation';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

export function CreateDeviceDialog({compact = false}: {compact?: boolean}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [deviceId, setDeviceId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [connectionId, setConnectionId] = useState('');

  // Stage 6 (multi-gateway): the device is created on ONE connection,
  // chosen here (enabled connections only). Exactly one enabled
  // connection is pre-selected; otherwise the user must choose — the
  // server rejects a create without one when several are enabled.
  const connectionsQuery = useQuery({
    queryKey: ['gowa-connections'],
    queryFn: listGowaConnections,
    enabled: open,
  });
  const enabledConnections = (connectionsQuery.data ?? []).filter((c) => c.enabled);
  useEffect(() => {
    if (!open) return;
    if (enabledConnections.length === 1) {
      setConnectionId(enabledConnections[0].id);
    }
  }, [open, enabledConnections]);

  const mutation = useMutation({
    mutationFn: () =>
      createDevice({
        device_id: deviceId.trim() || undefined,
        display_name: displayName.trim() || undefined,
        connection_id: connectionId || undefined,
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
      toast.error(toApiError(err).message);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate();
  };

  return (
    <>
      {compact ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={t.accounts.addAccount}
          aria-label={t.accounts.addAccount}
          className="flex size-9 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <Plus className="size-4" />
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
              disabled={connectionsQuery.isLoading || enabledConnections.length === 0}
              onChange={(event) => setConnectionId(event.target.value)}
              className="h-10 w-full cursor-pointer rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              <option value="">{t.accounts.chooseConnection}</option>
              {enabledConnections.map((conn) => (
                <option key={conn.id} value={conn.id}>
                  {conn.name}
                </option>
              ))}
            </select>
            {connectionsQuery.isError ? (
              // Task 2.8 (U9): a failed fetch is not "no enabled
              // connection" — say so and offer a retry.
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
            ) : (
              enabledConnections.length === 0 &&
              !connectionsQuery.isLoading && (
                <p className="text-xs text-muted-foreground">
                  {t.accounts.noEnabledConnection}
                </p>
              )
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="device-custom-id">{t.accounts.deviceIdOptional}</Label>
            <Input
              id="device-custom-id"
              dir="ltr"
              placeholder={t.accounts.deviceIdPlaceholder}
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t.cancel}
            </Button>
            <Button type="submit" disabled={mutation.isPending || !connectionId}>
              {mutation.isPending && <Loader2 className="size-4 animate-spin" />}
              <span>{t.accounts.createSubmit}</span>
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
