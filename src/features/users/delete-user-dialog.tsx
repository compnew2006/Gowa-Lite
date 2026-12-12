import {useMutation, useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {deleteUser} from '@/api/client';
import type {User} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';

import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

export function DeleteUserDialog({deletingUser, onClose}: {deletingUser: User; onClose: () => void}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteUser(id),
    onSuccess: () => {
      toastWithView(t.users.deletedToast, {
        label: t.scheduled.viewAction,
        to: '/settings/users',
        navigate,
      });
      onClose();
      void queryClient.invalidateQueries({queryKey: ['users']});
      void queryClient.invalidateQueries({queryKey: ['roles']});
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t.users.deleteTitle}
      description={t.users.deleteDesc(deletingUser.display_name, deletingUser.username)}
      className="sm:max-w-sm"
    >
      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t.cancel}
        </Button>
        <Button
          variant="destructive"
          disabled={deleteMutation.isPending}
          onClick={() => deleteMutation.mutate(deletingUser.id)}
        >
          {t.confirmDelete}
        </Button>
      </div>
    </Dialog>
  );
}