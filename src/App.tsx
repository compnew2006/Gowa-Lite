import {Suspense, lazy, useCallback, useEffect} from 'react';
import {Loader2} from 'lucide-react';
import {Navigate, Route, Routes} from 'react-router-dom';
import {Toaster} from 'sonner';
import {getAuthStatus} from '@/api/client';
import {AppShell} from '@/components/layout/app-shell';
import {createUnifiedChatsQueryOptions} from '@/features/chat/inbox-queries';
import {bootErrorLabels, bootingLabels, loadEnglishTranslations} from '@/lib/i18n';
import {queryClient} from '@/lib/query-client';
import {wsClient} from '@/lib/ws';
import {
  applyLanguageToDom,
  applyThemeToDom,
  firstAllowedRoute,
  hasUserAnyPermission,
  hasUserPermission,
  isPlatformAdmin,
  useAuthStore,
} from '@/stores/auth';

const AccountPage = lazy(() => import('@/pages/account'));
const BlastPage = lazy(() => import('@/pages/blast'));
const AccountsPage = lazy(() => import('@/pages/accounts'));
const loadChatsPage = () => import('@/pages/chats');
const ChatsPage = lazy(loadChatsPage);
const DashboardPage = lazy(() => import('@/pages/dashboard'));
const GroupsPage = lazy(() => import('@/pages/groups'));
const LandingPage = lazy(() => import('@/pages/landing'));
const LoginPage = lazy(() => import('@/pages/login'));
const ExpiredPage = lazy(() => import('@/pages/expired'));
const MiscPage = lazy(() => import('@/pages/misc'));
const PlatformAdminPage = lazy(() => import('@/pages/platform-admin'));
const RolesPage = lazy(() => import('@/pages/roles'));
const ScheduledPage = lazy(() => import('@/pages/scheduled'));
const SettingsPage = lazy(() => import('@/pages/settings'));
const SetupPage = lazy(() => import('@/pages/setup'));
const UsersPage = lazy(() => import('@/pages/users'));

function BootLoader() {
  const lang = useAuthStore((state) => state.language);
  return (
    <div className="flex min-h-svh items-center justify-center bg-background">
      <div className="flex items-center gap-2 font-[system-ui] text-sm text-muted-foreground">
        <Loader2 className="size-5 animate-spin" />
        <span>{bootingLabels[lang]}</span>
      </div>
    </div>
  );
}

// F-13: /auth/status itself failed (network/server). Explicit
// error + retry — never fall through to the marketing landing,
// which would look like a logout and hide the real problem.
function BootError({onRetry}: {onRetry: () => void}) {
  const lang = useAuthStore((state) => state.language);
  const labels = bootErrorLabels[lang];
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div role="alert" className="w-full max-w-sm rounded-xl border border-border bg-card p-6 text-center">
        <h1 className="text-lg font-bold text-foreground">{labels.title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{labels.body}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-5 inline-flex h-10 items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          {labels.retry}
        </button>
      </div>
    </div>
  );
}

function RequirePermission({
  perms,
  children,
}: {
  perms: string[];
  children: React.ReactNode;
}) {
  const user = useAuthStore((s) => s.user);
  if (!hasUserAnyPermission(user, perms)) {
    return <Navigate to={firstAllowedRoute(user)} replace />;
  }
  return <>{children}</>;
}

// Platform admin area (D23): only the super-admin (tenant_id null)
// may open it; a tenant user direct-linking here goes to their own
// first allowed route instead of a broken/403 screen.
function RequirePlatformAdmin({children}: {children: React.ReactNode}) {
  const user = useAuthStore((s) => s.user);
  if (!isPlatformAdmin(user)) {
    return <Navigate to={firstAllowedRoute(user)} replace />;
  }
  return <>{children}</>;
}

function DefaultRedirect() {
  const user = useAuthStore((s) => s.user);
  return <Navigate to={firstAllowedRoute(user)} replace />;
}

function AppToaster() {
  const lang = useAuthStore((s) => s.language);
  return (
    <Toaster
      richColors
      position={lang === 'ar' ? 'top-left' : 'top-right'}
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
    />
  );
}

export default function App() {
  const status = useAuthStore((s) => s.status);
  const passcodeRequired = useAuthStore((s) => s.passcodeRequired);
  const sessionExpiredNotice = useAuthStore((s) => s.sessionExpiredNotice);
  const setBootState = useAuthStore((s) => s.setBootState);

  const boot = useCallback(() => {
    let active = true;
    // Public pages (landing/login) default to the system theme; a
    // signed-in user's saved theme is applied with the boot state.
    applyThemeToDom(
      window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    );
    applyLanguageToDom(useAuthStore.getState().language);
    setBootState({status: 'booting'});
    void getAuthStatus()
      .then((res) => {
        if (!active) return;
        // A live session wins over first-run gating: a logged-in
        // tenant user on a platform with no super-admin yet must
        // stay in the app, not be bounced to the setup screen.
        // Unauthenticated boots offer setup only when the server
        // says a bootstrap would be accepted (setup_available,
        // gowa-unified D25) — NOT merely when no super-admin
        // exists, which would also catch "users exist, setup
        // refused" states.
        if (res.authenticated && res.user) {
          if (res.user.language === 'en') {
            void loadEnglishTranslations().catch(() => undefined);
          }
          if (hasUserPermission(res.user, 'chats:read')) {
            const requestedPath = window.location.hash.slice(1).split('?')[0];
            const initialPath = requestedPath && requestedPath !== '/' ? requestedPath : firstAllowedRoute(res.user);
            if (initialPath === '/chats') void loadChatsPage().catch(() => undefined);
            void queryClient.prefetchQuery(
              createUnifiedChatsQueryOptions({options: {staleTime: 25_000}}),
            );
          }
          setBootState({
            status: 'authenticated',
            user: res.user,
            gowaConfigured: res.gowaConfigured,
          });
          wsClient.sync();
        } else if (res.tenant_expired) {
          // F-9: live-but-expired session — expiry screen with
          // logout, not a bounce to landing/login.
          setBootState({
            status: 'tenant_expired',
            gowaConfigured: res.gowaConfigured,
            tenantExpiresAt: res.tenant_expires_at ?? null,
          });
        } else if (res.setup_disabled) {
          setBootState({
            status: 'setup_disabled',
            gowaConfigured: res.gowaConfigured,
          });
        } else if (res.setup_available) {
          setBootState({
            status: 'needs_setup',
            gowaConfigured: res.gowaConfigured,
            passcodeRequired: res.passcode_required,
          });
        } else {
          // F-13: a supplied-but-invalid session goes to login
          // with the expired reason, not the marketing landing.
          setBootState({
            status: 'unauthenticated',
            gowaConfigured: res.gowaConfigured,
            sessionExpiredNotice: res.session_expired === true,
          });
        }
      })
      .catch(() => {
        if (!active) return;
        // F-13: boot failure is its own state (error + retry),
        // never a silent drop to the landing as if logged out.
        setBootState({status: 'boot_error', gowaConfigured: false});
      });

    return () => {
      active = false;
    };
  }, [setBootState]);

  useEffect(() => {
    const cancel = boot();
    return () => {
      cancel();
      wsClient.stop();
    };
  }, [boot]);

  let content: React.ReactNode;

  if (status === 'booting') {
    content = <BootLoader />;
  } else if (status === 'boot_error') {
    content = <BootError onRetry={() => boot()} />;
  } else if (status === 'tenant_expired') {
    content = <ExpiredPage />;
  } else if (status === 'setup_disabled') {
    content = (
      <Routes>
        <Route path="/setup" element={<SetupPage setupDisabled />} />
        <Route path="*" element={<Navigate to="/setup" replace />} />
      </Routes>
    );
  } else if (status === 'needs_setup') {
    content = (
      <Routes>
        <Route path="/setup" element={<SetupPage passcodeRequired={passcodeRequired} />} />
        <Route path="*" element={<Navigate to="/setup" replace />} />
      </Routes>
    );
  } else if (status === 'unauthenticated') {
    content = (
      <Routes>
        {/* Landing PR4: public landing before login; logged-in
            users take the authenticated branch below and land in
            the app, never here. */}
        {/* F-13: an expired session lands on login with the
            reason, not marketing; the login screen's signup link
            clears the notice for an explicit choice to browse. */}
        <Route path="/" element={sessionExpiredNotice ? <Navigate to="/login" replace /> : <LandingPage />} />
        <Route path="/welcome" element={sessionExpiredNotice ? <Navigate to="/login" replace /> : <LandingPage />} />
        <Route path="/signup" element={sessionExpiredNotice ? <Navigate to="/login" replace /> : <LandingPage focusSignup />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to={sessionExpiredNotice ? '/login' : '/'} replace />} />
      </Routes>
    );
  } else {
    content = (
      <Routes>
        <Route element={<AppShell />}>
          <Route
            path="/admin"
            element={
              <RequirePlatformAdmin>
                <PlatformAdminPage />
              </RequirePlatformAdmin>
            }
          />
          <Route
            path="/dashboard"
            element={
              <RequirePermission perms={['analytics:read']}>
                <DashboardPage />
              </RequirePermission>
            }
          />
          <Route
            path="/chats"
            element={
              <RequirePermission perms={['chats:read']}>
                <ChatsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/scheduled"
            element={
              <RequirePermission perms={['schedules:read', 'schedules:write', 'schedules:manage']}>
                <ScheduledPage />
              </RequirePermission>
            }
          />
          <Route
            path="/blast"
            element={
              <RequirePermission perms={['blast:read']}>
                <BlastPage />
              </RequirePermission>
            }
          />
          <Route
            path="/groups"
            element={
              <RequirePermission perms={['groups:read', 'groups:write', 'groups:manage']}>
                <GroupsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/account"
            element={
              <RequirePermission perms={['accounts:read', 'accounts:write']}>
                <AccountPage />
              </RequirePermission>
            }
          />
          <Route
            path="/misc"
            element={
              <RequirePermission
                perms={['misc:status.read', 'misc:channels.manage', 'misc:calls.reject']}
              >
                <MiscPage />
              </RequirePermission>
            }
          />
          <Route
            path="/accounts"
            element={
              <RequirePermission perms={['accounts:read', 'accounts:write']}>
                <AccountsPage />
              </RequirePermission>
            }
          />
          <Route path="/users" element={<Navigate to="/settings/users" replace />} />
          <Route
            path="/settings/users"
            element={
              <RequirePermission perms={['users:read', 'users:write', 'users:delete']}>
                <UsersPage />
              </RequirePermission>
            }
          />
          <Route
            path="/settings/roles"
            element={
              <RequirePermission perms={['roles:read', 'roles:write', 'roles:delete']}>
                <RolesPage />
              </RequirePermission>
            }
          />
          {/* PR25 (D26): settings sections by task, each its own route
              so back/refresh keep the open section. Gates unchanged. */}
          <Route
            path="/settings"
            element={
              <RequirePermission perms={['settings:read', 'settings:write']}>
                <SettingsPage section="servers" />
              </RequirePermission>
            }
          />
          <Route
            path="/settings/canned"
            element={
              <RequirePermission perms={['settings:read', 'settings:write']}>
                <SettingsPage section="canned" />
              </RequirePermission>
            }
          />
          <Route
            path="/settings/business-hours"
            element={
              <RequirePermission perms={['accounts:write']}>
                <SettingsPage section="business-hours" />
              </RequirePermission>
            }
          />
          <Route
            path="/settings/inbox"
            element={
              <RequirePermission perms={['settings:read', 'settings:write']}>
                <SettingsPage section="inbox" />
              </RequirePermission>
            }
          />
          <Route path="/" element={<DefaultRedirect />} />
        </Route>
        <Route path="*" element={<DefaultRedirect />} />
      </Routes>
    );
  }

  return (
    <>
      <Suspense fallback={<BootLoader />}>{content}</Suspense>
      <AppToaster />
    </>
  );
}
