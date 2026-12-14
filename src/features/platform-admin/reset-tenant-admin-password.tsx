import {useState, type FormEvent} from 'react';
import {useMutation, useQuery} from '@tanstack/react-query';
import {KeyRound, Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {
  listPlatformTenantUsers,
  resetPlatformTenantAdminPassword,
} from '@/api/client';
import type {PlatformTenant} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';

const selectClass =
  'h-9 rounded-lg border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';

/**
 * F-12 recovery, per tenant row in the platform admin area: the
 * super-admin sets a new password for the tenant's admin (the only
 * users this reaches — agents are reset by their own tenant admin).
 * The server revokes all of that admin's sessions immediately.
 */
export function ResetTenantAdminPassword({tenant}: {tenant: PlatformTenant}) {
  const {t} = useI18n();
  const [open, setOpen] = useState(false);
  const [adminId, setAdminId] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);

  const usersQuery = useQuery({
    queryKey: ['platform-tenant-users', tenant.id],
    queryFn: () => listPlatformTenantUsers(tenant.id),
    enabled: open,
  });
  const admins = (usersQuery.data ?? []).filter((user) => user.role === 'admin');
  const selectedId = adminId || (admins[0] ? String(admins[0].id) : '');

  const reset = useMutation({
    mutationFn: () =>
      resetPlatformTenantAdminPassword(tenant.id, Number(selectedId), next),
    onSuccess: () => {
      toast.success(t.platformAdmin.resetSuccessToast);
      setOpen(false);
      setNext('');
      setConfirm('');
      setError(null);
    },
    onError: (err) => setError(toApiError(err).message),
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (next.length < 8) {
      setError(t.changePassword.tooShort);
      return;
    }
    if (next !== confirm) {
      setError(t.changePassword.mismatch);
      return;
    }
    setError(null);
    reset.mutate();
  };

  if (!open) {
    return (
      <Button
        variant="outline"
        size="sm"
        aria-label={`${t.platformAdmin.resetAdminPassword} — ${tenant.name}`}
        onClick={() => setOpen(true)}
      >
        <KeyRound className="size-3.5" />
        <span>{t.platformAdmin.resetAdminPassword}</span>
      </Button>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex w-full flex-col gap-3 rounded-lg border border-border bg-background p-3"
      noValidate
    >
      <p className="text-xs text-muted-foreground">{t.platformAdmin.resetHint}</p>
      {usersQuery.isPending ? (
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
        </span>
      ) : usersQuery.error ? (
        <p role="alert" className="text-sm text-destructive">
          {t.platformAdmin.resetLoadError}
        </p>
      ) : admins.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.platformAdmin.resetNoAdmin}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`reset-admin-${tenant.id}`}>
                {t.platformAdmin.resetSelectAdmin}
              </Label>
              <select
                id={`reset-admin-${tenant.id}`}
                className={selectClass}
                value={selectedId}
                onChange={(e) => setAdminId(e.target.value)}
              >
                {admins.map((admin) => (
                  <option key={admin.id} value={admin.id}>
                    {admin.display_name} ({admin.username})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`reset-next-${tenant.id}`}>
                {t.platformAdmin.resetNewPassword}
              </Label>
              <Input
                id={`reset-next-${tenant.id}`}
                type="password"
                dir="ltr"
                autoComplete="new-password"
                minLength={8}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`reset-confirm-${tenant.id}`}>
                {t.platformAdmin.resetConfirmPassword}
              </Label>
              <Input
                id={`reset-confirm-${tenant.id}`}
                type="password"
                dir="ltr"
                autoComplete="new-password"
                minLength={8}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
              />
            </div>
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </p>
          )}
        </>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={reset.isPending || admins.length === 0}
        >
          {reset.isPending && <Loader2 className="size-4 animate-spin" />}
          <span>{t.platformAdmin.resetSubmit}</span>
        </Button>
        <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}
