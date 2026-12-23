import {useState, type FormEvent} from 'react';
import {Loader2, ShieldCheck} from 'lucide-react';
import {useNavigate} from 'react-router-dom';
import {toast} from 'sonner';
import {submitInitialSetup} from '@/api/client';
import {LanguageToggle} from '@/components/language-toggle';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {wsClient} from '@/lib/ws';
import {landingRoute, useAuthStore} from '@/stores/auth';

export default function SetupPage({passcodeRequired = false, setupDisabled = false}: {passcodeRequired?: boolean; setupDisabled?: boolean}) {
  const navigate = useNavigate();
  const {t} = useI18n();
  const setSession = useAuthStore((s) => s.setSession);

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // The bootstrap passcode (ADMIN_PASSCODE), shown only when the
  // server requires it (gowa-unified D34).
  const [passcode, setPasscode] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError(t.setup.passwordMismatch);
      return;
    }

    setSubmitting(true);
    try {
      const session = await submitInitialSetup({
        display_name: displayName.trim(),
        username: username.trim(),
        password,
        ...(passcodeRequired ? {passcode} : {}),
      });
      if (!session?.token || !session?.user) {
        setError(t.login.incompleteSession);
        return;
      }
      // Embedded WhatsApp server is always configured (F-10).
      setSession(session.token, session.user, true);
      wsClient.sync();
      toast.success(t.setup.successToast);
      navigate(landingRoute(session.user), {replace: true});
    } catch (err) {
      const apiErr = toApiError(err);
      // A wrong passcode gets a clear Arabic message (D34 R-SP3) —
      // never the backend's English message verbatim.
      setError(
        apiErr.code === 'INVALID_PASSCODE'
          ? t.setup.invalidPasscode
          : apiErr.code === 'SETUP_DISABLED'
            ? t.setup.disabledMessage
            : apiErr.message,
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (setupDisabled) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-4">
        <div className="surface-rise w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-raised sm:p-8">
          <div className="mb-6 flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                <ShieldCheck className="size-5" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-foreground">{t.setup.disabledTitle}</h1>
                <p className="text-xs text-muted-foreground">{t.setup.subtitle}</p>
              </div>
            </div>
            <LanguageToggle />
          </div>
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {t.setup.disabledMessage}
          </p>
          <p className="mt-3 text-sm text-muted-foreground">{t.setup.disabledHint}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="surface-rise w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-raised sm:p-8">
        <div className="mb-6 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
              <ShieldCheck className="size-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-foreground">{t.setup.title}</h1>
              <p className="text-xs text-muted-foreground">{t.setup.subtitle}</p>
            </div>
          </div>
          <LanguageToggle />
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">{t.setup.adminSection}</h2>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="setup-display-name">{t.setup.fullName}</Label>
                <Input
                  id="setup-display-name"
                  placeholder={t.setup.fullNamePlaceholder}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="setup-username">{t.setup.username}</Label>
                <Input
                  id="setup-username"
                  dir="ltr"
                  placeholder="admin"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="setup-password">{t.setup.passwordMin}</Label>
                <Input
                  id="setup-password"
                  type="password"
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="setup-confirm">{t.setup.confirmPassword}</Label>
                <Input
                  id="setup-confirm"
                  type="password"
                  dir="ltr"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={8}
                />
              </div>
            </div>

            {passcodeRequired && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="setup-passcode">{t.setup.passcode}</Label>
                <Input
                  id="setup-passcode"
                  type="password"
                  dir="ltr"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  required
                />
              </div>
            )}
          </div>

          {/* F-10: first-run order. No external gowa server section:
              the unified server ignores the external-server fields on setup and its
              connection test needs an authenticated session, so the
              old section only produced a 401 and false confidence. */}
          <div className="space-y-2 border-t border-border pt-4">
            <h2 className="text-sm font-semibold text-foreground">{t.setup.stepsTitle}</h2>
            <ol className="list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
              <li>{t.setup.stepAdmin}</li>
              <li>{t.setup.stepPlan}</li>
              <li>{t.setup.stepTenant}</li>
              <li>{t.setup.stepAccount}</li>
            </ol>
          </div>

          {error && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}

          <Button type="submit" disabled={submitting} className="w-full">
            {submitting && <Loader2 className="size-4 animate-spin" />}
            <span>{t.setup.submit}</span>
          </Button>
        </form>
      </div>
    </div>
  );
}
