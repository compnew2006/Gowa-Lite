import {useState} from 'react';
import {CalendarX2, Loader2, LogOut} from 'lucide-react';
import {useNavigate} from 'react-router-dom';
import {logoutUser} from '@/api/client';
import {LanguageToggle} from '@/components/language-toggle';
import {Button} from '@/components/ui/button';
import {useI18n} from '@/lib/i18n';
import {wsClient} from '@/lib/ws';
import {useAuthStore} from '@/stores/auth';

// F-9 expiry screen: shown when the tenant's subscription has
// expired — at login (no session yet), at boot (live-but-expired
// session), or mid-session (an API call 403s TENANT_EXPIRED).
// Fully translated, never shows the raw server message or tenant
// id, and always offers a way out: logout (revokes the session
// server-side; the server allows POST /auth/logout for expired
// tenants) or back to the login form to use another account.
export function TenantExpiredScreen({
  expiresAt,
  hasSession,
  onBackToLogin,
}: {
  expiresAt: string | null;
  hasSession: boolean;
  onBackToLogin?: () => void;
}) {
  const {lang, t} = useI18n();
  const navigate = useNavigate();
  const clearSession = useAuthStore((s) => s.clearSession);
  const [leaving, setLeaving] = useState(false);

  const expiredOn = expiresAt
    ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', {
        dateStyle: 'long',
      }).format(new Date(expiresAt))
    : null;

  const handleLogout = async () => {
    setLeaving(true);
    try {
      // Best-effort revoke; the local session is cleared either
      // way so the operator is never stranded on this screen.
      await logoutUser();
    } catch {
      // ignore: clear locally regardless
    }
    wsClient.stop();
    clearSession(false);
    if (onBackToLogin) onBackToLogin();
    else navigate('/login', {replace: true});
  };

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 sm:p-7">
        <div className="mb-6 flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
              <CalendarX2 className="size-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-foreground">{t.expiry.title}</h1>
              <p className="text-xs text-muted-foreground">
                {t.appName} — {t.appSubtitle}
              </p>
            </div>
          </div>
          <LanguageToggle />
        </div>

        <p className="text-sm text-foreground">{t.expiry.body}</p>
        {expiredOn && (
          <p className="mt-2 text-sm text-muted-foreground">
            {t.expiry.expiredOn.replace('{date}', expiredOn)}
          </p>
        )}
        <p className="mt-2 text-sm text-muted-foreground">{t.expiry.renew}</p>

        <div className="mt-6 flex flex-col gap-2">
          {hasSession ? (
            <Button type="button" onClick={handleLogout} disabled={leaving} className="w-full">
              {leaving ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}
              <span>{t.expiry.logout}</span>
            </Button>
          ) : (
            <Button type="button" onClick={onBackToLogin} className="w-full">
              <span>{t.expiry.backToLogin}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ExpiredPage() {
  const tenantExpiresAt = useAuthStore((s) => s.tenantExpiresAt);
  return <TenantExpiredScreen expiresAt={tenantExpiresAt} hasSession />;
}
