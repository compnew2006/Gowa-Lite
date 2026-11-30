import {CreateUserDialog} from '@/features/users/create-user-dialog';
import {DeleteUserDialog} from '@/features/users/delete-user-dialog';
import {EditUserDialog} from '@/features/users/edit-user-dialog';
import {UserAccountsDialog} from '@/features/users/user-accounts-dialog';
import {UserRatingsDialog} from '@/features/users/user-ratings-dialog';
import type {EditFields, UserDialogSelection} from '@/features/users/user-dialog-types';

export type {UserDialogSelection} from '@/features/users/user-dialog-types';

// Thin facade (Phase 6.1): the five dialogs live in their own files on the
// src/features/chat/*-dialog.tsx pattern. This module keeps the switch so
// src/pages/users.tsx and tests/dialog-focus.test.ts import unchanged.
export default function UserDialogs({
  dialog, defaultRoleId, currentUserId, formatAccountsFullTooltip, accountNameMap, ...fields
}: EditFields & {
  dialog: UserDialogSelection;
  defaultRoleId: number | '';
  currentUserId?: number;
  formatAccountsFullTooltip: (deviceIds: string[]) => string;
  accountNameMap: Map<string, string>;
}) {
  switch (dialog.kind) {
    case 'create':
      return <CreateUserDialog {...fields} defaultRoleId={defaultRoleId} />;
    case 'edit':
      return <EditUserDialog {...fields} editingUser={dialog.user} currentUserId={currentUserId}
        formatAccountsFullTooltip={formatAccountsFullTooltip} />;
    case 'accounts':
      return <UserAccountsDialog {...fields} managingAccountsUser={dialog.user} />;
    case 'delete':
      return <DeleteUserDialog deletingUser={dialog.user} onClose={fields.onClose} />;
    case 'ratings':
      return <UserRatingsDialog ratingsUser={dialog.user} accountNameMap={accountNameMap} onClose={fields.onClose} />;
  }
}
