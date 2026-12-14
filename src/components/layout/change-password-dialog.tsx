import {useState, type FormEvent} from 'react';
import {Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {changeMyPassword} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {wsClient} from '@/lib/ws';
import {useAuthStore} from '@/stores/auth';

/**
 * F-12 self-service password change. The server verifies the
 * current password, revokes EVERY session, and returns a fresh
 * token (rotation) — swap the stored token for it and restart the
 * WS client, whose socket/ticket were bound to the revoked
 * session. Wrong-current and rate-limit errors surface localized
 * by code (toApiError, F-11).
 */
export function ChangePasswordDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const {t} = useI18n();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const close = () => {
    setCurrent('');
    setNext('');
    setConfirm('');
    setError(null);
    onOpenChange(false);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (next.length < 8) {
      setError(t.changePassword.tooShort);
      return;
    }
    if (next === current) {
      setError(t.changePassword.sameAsCurrent);
      return;
    }
    if (next !== confirm) {
      setError(t.changePassword.mismatch);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const {token} = await changeMyPassword({
        current_password: current,
        new_password: next,
      });
      const {user, setSession} = useAuthStore.getState();
      if (user) setSession(token, user);
      wsClient.stop();
      wsClient.sync();
      toast.success(t.changePassword.successToast);
      close();
    } catch (err) {
      setError(toApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => (value ? onOpenChange(true) : close())}
      title={t.changePassword.title}
      description={t.changePassword.hint}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-3" noValidate>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="change-password-current">{t.changePassword.current}</Label>
          <Input
            id="change-password-current"
            type="password"
            dir="ltr"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
            autoFocus
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="change-password-next">{t.changePassword.next}</Label>
          <Input
            id="change-password-next"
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
          <Label htmlFor="change-password-confirm">{t.changePassword.confirm}</Label>
          <Input
            id="change-password-confirm"
            type="password"
            dir="ltr"
            autoComplete="new-password"
            minLength={8}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
          />
        </div>
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            <span>{t.changePassword.submit}</span>
          </Button>
          <Button variant="outline" size="sm" onClick={close}>
            {t.cancel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
