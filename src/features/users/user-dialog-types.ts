import type {AssignableAccountSummary, RoleRecord, User} from '@/api/types';

export type UserDialogSelection =
  | {kind: 'create'}
  | {kind: 'edit' | 'accounts' | 'delete' | 'ratings'; user: User};

export interface AccountFields {
  accounts: AssignableAccountSummary[];
  gowaReachable: boolean;
  onRetryAccounts: () => void;
  isRetrying: boolean;
}

export interface EditFields extends AccountFields {
  roles: RoleRecord[];
  canAssignDevices: boolean;
  canAssignRole: (role: RoleRecord) => boolean;
  formatRoleLabel: (slug: string, name: string) => string;
  onClose: () => void;
}
