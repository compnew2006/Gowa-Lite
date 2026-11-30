import {useState, type FormEvent} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {updateUser} from '@/api/requests/users';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {DeviceAccessSelector} from '@/features/users/device-access-selector';
import {
  preferredDeviceAccessIds,
  validateDeviceAccessSelection,
  type DeviceAccessMode,
} from '@/features/users/device-access-helpers';
import type {EditFields} from '@/features/users/user-dialog-types';
import type {User} from '@/api/types';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

export function EditUserDialog({
  editingUser, currentUserId, formatAccountsFullTooltip,
  roles, canAssignDevices, canAssignRole, formatRoleLabel, accounts, gowaReachable,
  onRetryAccounts, isRetrying, onClose,
}: EditFields & {
  editingUser: User;
  currentUserId?: number;
  formatAccountsFullTooltip: (deviceIds: string[]) => string;
}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const initialIds = preferredDeviceAccessIds(editingUser);
  const [editName, setEditName] = useState(editingUser.display_name);
  const [editRoleId, setEditRoleId] = useState<number | ''>(editingUser.role_id);
  const [editDeviceMode, setEditDeviceMode] = useState<DeviceAccessMode>(initialIds.length ? 'specific' : 'all');
  const [editDeviceIds, setEditDeviceIds] = useState(initialIds);
  const [editActive, setEditActive] = useState(editingUser.is_active);
  const [editPassword, setEditPassword] = useState('');
  const [editTriedSubmit, setEditTriedSubmit] = useState(false);

  const selectedEditRole = roles.find((role) => role.id === editRoleId);

  const updateMutation = useMutation({
    mutationFn: (resolvedDeviceIds: string[]) => {
      return updateUser(editingUser.id, {
        display_name: editName.trim(),
        role_id: typeof editRoleId === 'number' ? editRoleId : undefined,
        ...(canAssignDevices ? {allowed_device_ids: resolvedDeviceIds} : {}),
        is_active: editActive,
        password: editPassword || undefined,
      });
    },
    onSuccess: () => {
      toastWithView(t.users.updatedToast, {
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

  const handleEditSubmit = (e: FormEvent) => {
    e.preventDefault();
    setEditTriedSubmit(true);
    if (!canAssignDevices) {
      updateMutation.mutate([]);
      return;
    }
    const validation = validateDeviceAccessSelection(editDeviceMode, editDeviceIds);
    if (!validation.ok) {
      toast.error(t.users.deviceAccessSelectPrompt);
      return;
    }
    updateMutation.mutate(validation.deviceIds);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t.users.editTitle}
      className="sm:max-w-lg"
    >
      <form
        onSubmit={handleEditSubmit}
        className="flex max-h-[78vh] flex-col gap-4 overflow-y-auto pe-1"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-user-name">{t.users.fullName}</Label>
          <Input
            id="edit-user-name"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            required
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-user-role">{t.users.roleLabel}</Label>
          <select
            id="edit-user-role"
            value={editRoleId}
            onChange={(e) => setEditRoleId(e.target.value ? Number(e.target.value) : '')}
            className="h-10 rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {roles.map((role) => (
              <option
                key={role.id}
                value={role.id}
                disabled={role.id !== editingUser.role_id && !canAssignRole(role)}
              >
                {formatRoleLabel(role.slug, role.name)}
              </option>
            ))}
          </select>
          {selectedEditRole && (
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {t.users.rolePermsPreview(selectedEditRole.permissions.length)}
            </span>
          )}
        </div>

        {canAssignDevices ? (
          <DeviceAccessSelector
            idPrefix="edit"
            accounts={accounts}
            mode={editDeviceMode}
            selectedIds={editDeviceIds}
            onModeChange={setEditDeviceMode}
            onChange={setEditDeviceIds}
            gowaReachable={gowaReachable}
            onRetryAccounts={onRetryAccounts}
            isRetrying={isRetrying}
            showValidationError={editTriedSubmit}
          />
        ) : (
          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">{t.users.deviceAccessLabel}</p>
            <p className="mt-1">{formatAccountsFullTooltip(editingUser.allowed_device_ids ?? [])}</p>
            <p className="mt-1 text-[11px]">{t.users.deviceAccessNoPermissionHint}</p>
          </div>
        )}

        <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2.5">
          <span className="text-sm font-medium">{t.users.accountActive}</span>
          <Switch
            checked={editActive}
            disabled={editingUser.id === currentUserId}
            onCheckedChange={setEditActive}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-user-password">{t.users.newPasswordOptional}</Label>
          <Input
            id="edit-user-password"
            type="password"
            dir="ltr"
            placeholder={t.users.keepCurrentPasswordPlaceholder}
            value={editPassword}
            onChange={(e) => setEditPassword(e.target.value)}
            minLength={8}
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button type="submit" disabled={updateMutation.isPending}>
            {updateMutation.isPending && <Loader2 className="size-4 animate-spin" />}
            <span>{t.saveChanges}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}