import {useState, type FormEvent} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {createUser} from '@/api/requests/users';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {DeviceAccessSelector} from '@/features/users/device-access-selector';
import {validateDeviceAccessSelection, type DeviceAccessMode} from '@/features/users/device-access-helpers';
import type {EditFields} from '@/features/users/user-dialog-types';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

export function CreateUserDialog({
  defaultRoleId, roles, canAssignDevices, canAssignRole, formatRoleLabel,
  accounts, gowaReachable, onRetryAccounts, isRetrying, onClose,
}: EditFields & {defaultRoleId: number | ''}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [newName, setNewName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRoleId, setNewRoleId] = useState<number | ''>(defaultRoleId);
  const [newDeviceMode, setNewDeviceMode] = useState<DeviceAccessMode>('all');
  const [newDeviceIds, setNewDeviceIds] = useState<string[]>([]);
  const [createTriedSubmit, setCreateTriedSubmit] = useState(false);

  const selectedCreateRole = roles.find((role) => role.id === newRoleId);

  const createMutation = useMutation({
    mutationFn: (resolvedDeviceIds: string[]) =>
      createUser({
        display_name: newName.trim(),
        username: newUsername.trim(),
        password: newPassword,
        role_id: typeof newRoleId === 'number' ? newRoleId : undefined,
        ...(canAssignDevices ? {allowed_device_ids: resolvedDeviceIds} : {}),
      }),
    onSuccess: () => {
      toastWithView(t.users.createdToast, {
        label: t.scheduled.viewAction,
        to: '/settings/users',
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['users']});
      void queryClient.invalidateQueries({queryKey: ['roles']});
      onClose();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCreateTriedSubmit(true);
    if (!canAssignDevices) {
      createMutation.mutate([]);
      return;
    }
    const validation = validateDeviceAccessSelection(newDeviceMode, newDeviceIds);
    if (!validation.ok) {
      toast.error(t.users.deviceAccessSelectPrompt);
      return;
    }
    createMutation.mutate(validation.deviceIds);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t.users.createTitle}
      className="sm:max-w-lg"
    >
      <form
        onSubmit={handleCreateSubmit}
        className="flex max-h-[78vh] flex-col gap-4 overflow-y-auto pe-1"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-user-name">{t.users.fullName}</Label>
            <Input
              id="new-user-name"
              placeholder={t.users.fullNamePlaceholder}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-user-username">{t.users.username}</Label>
            <Input
              id="new-user-username"
              dir="ltr"
              placeholder="sara.agent"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="new-user-password">{t.users.passwordMin}</Label>
          <Input
            id="new-user-password"
            type="password"
            dir="ltr"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            minLength={8}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="new-user-role">{t.users.roleLabel}</Label>
          <select
            id="new-user-role"
            value={newRoleId}
            onChange={(e) => setNewRoleId(e.target.value ? Number(e.target.value) : '')}
            className="h-10 rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {roles.map((role) => (
              <option key={role.id} value={role.id} disabled={!canAssignRole(role)}>
                {formatRoleLabel(role.slug, role.name)}
              </option>
            ))}
          </select>
          {selectedCreateRole && (
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {t.users.rolePermsPreview(selectedCreateRole.permissions.length)}
            </span>
          )}
        </div>

        {canAssignDevices ? (
          <DeviceAccessSelector
            idPrefix="create"
            accounts={accounts}
            mode={newDeviceMode}
            selectedIds={newDeviceIds}
            onModeChange={setNewDeviceMode}
            onChange={setNewDeviceIds}
            gowaReachable={gowaReachable}
            onRetryAccounts={onRetryAccounts}
            isRetrying={isRetrying}
            showValidationError={createTriedSubmit}
          />
        ) : (
          <p className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
            {t.users.deviceAccessNoPermissionHint}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button type="submit" disabled={createMutation.isPending}>
            {createMutation.isPending && <Loader2 className="size-4 animate-spin" />}
            <span>{t.users.createSubmit}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}