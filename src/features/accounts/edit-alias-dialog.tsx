import {useEffect, useState, type FormEvent} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {updateDeviceAlias} from '@/api/client';
import type {RegistryDevice} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {isValidDeviceName} from '@/lib/device-name';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

export function EditAliasDialog({
  device,
  onOpenChange,
}: {
  device: RegistryDevice | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const [alias, setAlias] = useState('');

  useEffect(() => {
    if (device) {
      setAlias(device.alias || device.display_name || '');
    }
  }, [device]);

  // F-10: same instant English-only validation as creation; the
  // rename endpoint shares the server rule (D21 R-N2), so a
  // grandfathered Arabic alias must be renamed to English to save.
  const aliasInvalid = !isValidDeviceName(alias.trim());

  const mutation = useMutation({
    mutationFn: () => {
      if (!device) throw new Error('No device selected');
      return updateDeviceAlias(device.id, alias);
    },
    onSuccess: () => {
      toastWithView(t.accounts.aliasUpdatedToast, {
        label: t.scheduled.viewAction,
        to: '/accounts',
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['devices']});
      void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
      onOpenChange(false);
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
    <Dialog
      open={device !== null}
      onOpenChange={onOpenChange}
      title={t.accounts.editAliasTitle}
      description={t.accounts.editAliasDesc}
      className="sm:max-w-sm"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="account-alias-input">{t.accounts.displayNameLabel}</Label>
          <Input
            id="account-alias-input"
            dir="ltr"
            aria-invalid={aliasInvalid}
            placeholder={t.accounts.aliasPlaceholder}
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
          />
        </div>
        <p className="text-xs text-muted-foreground">{t.accounts.nameEnglishHint}</p>
        {aliasInvalid && alias.trim() !== '' && (
          <p role="alert" className="text-xs font-semibold text-destructive">
            {t.accounts.nameInvalid}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t.cancel}
          </Button>
          <Button type="submit" disabled={mutation.isPending || aliasInvalid}>
            {mutation.isPending && <Loader2 className="size-4 animate-spin" />}
            <span>{t.save}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
