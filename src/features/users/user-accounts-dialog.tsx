import {useState, type FormEvent} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {updateUser} from '@/api/requests/users';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {DeviceAccessSelector} from '@/features/users/device-access-selector';
import {
  preferredDeviceAccessIds,
  validateDeviceAccessSelection,
  type DeviceAccessMode,
} from '@/features/users/device-access-helpers';
import type {AccountFields} from '@/features/users/user-dialog-types';
import type {User} from '@/api/types';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

export function UserAccountsDialog({
  managingAccountsUser, accounts, gowaReachable, onRetryAccounts, isRetrying, onClose,
}: AccountFields & {managingAccountsUser: User; onClose: () => void}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const initialIds = preferredDeviceAccessIds(managingAccountsUser);
  const [quickDeviceMode, setQuickDeviceMode] = useState<DeviceAccessMode>(initialIds.length ? 'specific' : 'all');
  const [quickDeviceIds, setQuickDeviceIds] = useState(initialIds);
  const [quickTriedSubmit, setQuickTriedSubmit] = useState(false);

  const manageAccountsMutation = useMutation({
    mutationFn: (resolvedDeviceIds: string[]) => {
      return updateUser(managingAccountsUser.id, {
        allowed_device_ids: resolvedDeviceIds,
      });
    },
    onSuccess: () => {
      toastWithView(t.users.accountsUpdatedToast, {
        label: t.scheduled.viewAction,
        to: '/settings/users',
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['users']});
      void queryClient.invalidateQueries({queryKey: ['unified-accounts-assign']});
      onClose();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const handleManageAccountsSubmit = (e: FormEvent) => {
    e.preventDefault();
    setQuickTriedSubmit(true);
    const validation = validateDeviceAccessSelection(quickDeviceMode, quickDeviceIds);
    if (!validation.ok) {
      toast.error(t.users.deviceAccessSelectPrompt);
      return;
    }
    manageAccountsMutation.mutate(validation.deviceIds);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t.users.manageAccountsTitle(managingAccountsUser.display_name)}
      description={t.users.manageAccountsDesc}
      className="sm:max-w-lg"
    >
      <form
        onSubmit={handleManageAccountsSubmit}
        className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto pe-1"
      >
        <DeviceAccessSelector
          idPrefix="quick-accounts"
          accounts={accounts}
          mode={quickDeviceMode}
          selectedIds={quickDeviceIds}
          onModeChange={setQuickDeviceMode}
          onChange={setQuickDeviceIds}
          gowaReachable={gowaReachable}
          onRetryAccounts={onRetryAccounts}
          isRetrying={isRetrying}
          showValidationError={quickTriedSubmit}
        />

        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
          >
            {t.cancel}
          </Button>
          <Button type="submit" disabled={manageAccountsMutation.isPending}>
            {manageAccountsMutation.isPending && <Loader2 className="size-4 animate-spin" />}
            <span>{t.saveChanges}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}