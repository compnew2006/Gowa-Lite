import {useState} from 'react';
import {CalendarClock, X} from 'lucide-react';
import {useI18n} from '@/lib/i18n';
import {daysUntilExpiry, isWithinExpiryWarning} from '@/lib/tenant-expiry';
import {useAuthStore} from '@/stores/auth';

// F-9 7-day countdown: warn inside the last week before the
// subscription expires and the full operational stop begins.
// Dismissible for the session; it returns on the next sign-in.
export function ExpiryCountdownBanner() {
  const {t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const [dismissed, setDismissed] = useState(false);

  const expiresAt = user?.tenant_expires_at ?? null;
  if (dismissed || !isWithinExpiryWarning(expiresAt)) return null;
  const days = daysUntilExpiry(expiresAt) ?? 0;
  const message =
    days <= 1
      ? t.expiry.countdownOne
      : days === 2
        ? t.expiry.countdownTwo
        : days <= 10
          ? t.expiry.countdownFew.replace('{days}', String(days))
          : t.expiry.countdownMany.replace('{days}', String(days));

  return (
    <div
      role="alert"
      className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-foreground"
    >
      <CalendarClock className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <p className="min-w-0 flex-1">{message}</p>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label={t.close}
        className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
