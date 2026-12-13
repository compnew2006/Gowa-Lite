import {useEffect, useState} from 'react';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Building2,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  LogOut,
  Menu,
  MessagesSquare,
  Moon,
  Radio,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  UserCog,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import {NavLink, Outlet, useLocation, useNavigate} from 'react-router-dom';
import {toast} from 'sonner';
import {
  getUnifiedGroupsUnread,
  logoutUser,
  updateMyTheme,
} from '@/api/client';
import {LanguageToggle} from '@/components/language-toggle';
import {AvatarMenu} from '@/components/layout/avatar-menu';
import {WsStatusIndicator} from '@/components/ws-status-indicator';
import {Button} from '@/components/ui/button';
import {NotificationControls} from '@/features/notifications/notification-controls';
import {formatNavUnreadCount, shouldShowNavUnreadBadge} from '@/features/chat/chat-ui-helpers';
import {createUnifiedChatsQueryOptions} from '@/features/chat/inbox-queries';
import {useLiveCoordinator} from '@/lib/live-coordinator';
import {readNavRailExpanded, writeNavRailExpanded} from '@/lib/nav-rail';
import {useI18n} from '@/lib/i18n';
import {formatUnreadTabTitle} from '@/lib/notifications';
import {cn} from '@/lib/utils';
import {wsClient} from '@/lib/ws';
import {hasUserAnyPermission, hasUserPermission, isPlatformAdmin, useAuthStore} from '@/stores/auth';

export function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const {lang, t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const theme = useAuthStore((s) => s.theme);
  const setThemeLocal = useAuthStore((s) => s.setThemeLocal);
  const clearSession = useAuthStore((s) => s.clearSession);
  const [mobileOpen, setMobileOpen] = useState(false);
  // P2-3 (decision 16) + PR25 (D26): the desktop rail is collapsible
  // and defaults to expanded with page names on wide screens; the
  // operator's choice persists.
  const [railExpanded, setRailExpanded] = useState<boolean>(() => readNavRailExpanded());
  const isRtl = lang === 'ar';
  const ExpandRailIcon = isRtl ? ChevronLeft : ChevronRight;
  const CollapseRailIcon = isRtl ? ChevronRight : ChevronLeft;

  useEffect(() => {
    writeNavRailExpanded(railExpanded);
  }, [railExpanded]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileOpen]);
  const canReadChats = hasUserPermission(user, 'chats:read');
  const canReadGroups = hasUserPermission(user, 'groups:read');

  const unreadQuery = useQuery(createUnifiedChatsQueryOptions({
    options: {
      enabled: Boolean(user) && canReadChats,
      refetchInterval: 30_000,
      staleTime: 25_000,
    },
  }));
  const totalUnread = unreadQuery.data?.total_unread ?? 0;

  const groupsUnreadQuery = useQuery({
    queryKey: ['unified-groups-unread'],
    queryFn: getUnifiedGroupsUnread,
    enabled: Boolean(user) && canReadGroups,
    refetchInterval: 30_000,
    staleTime: 25_000,
  });
  const totalGroupsUnread = groupsUnreadQuery.data?.total_unread ?? 0;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const baseTitle = `${t.appName} — ${t.appSubtitle}`;
    document.title = formatUnreadTabTitle(totalUnread, baseTitle);
    return () => {
      document.title = baseTitle;
    };
  }, [t.appName, t.appSubtitle, totalUnread]);

  // Phase 4 (arch-simplify): the single live-event subscriber now lives in
  // src/lib/live-coordinator.ts; the shell subscribes to it, not to WS
  // directly, so one MESSAGE_RECEIVED patches `unified-chats` once.
  useLiveCoordinator({
    user,
    chatsResponse: unreadQuery.data,
    queryClient,
    navigate,
    t,
  });

  const primaryNav = [
    // Platform admin area (D23): the super-admin's only screen;
    // tenant screens are gated off for it in hasUserPermission.
    ...(isPlatformAdmin(user)
      ? [{to: '/admin', label: t.nav.platformAdmin, icon: Building2, perms: [] as string[]}]
      : []),
    {to: '/dashboard', label: t.nav.dashboard, icon: LayoutDashboard, perms: ['analytics:read']},
    {to: '/chats', label: t.nav.chats, icon: MessagesSquare, perms: ['chats:read']},
    {
      to: '/scheduled',
      label: t.nav.scheduled,
      icon: CalendarClock,
      perms: ['schedules:read', 'schedules:write', 'schedules:manage'],
    },
    {
      to: '/groups',
      label: t.nav.groups,
      icon: UsersRound,
      perms: ['groups:read', 'groups:write', 'groups:manage'],
    },
    {
      to: '/account',
      label: t.nav.account,
      icon: UserCog,
      perms: ['accounts:read', 'accounts:write'],
    },
    {
      to: '/misc',
      label: t.nav.misc,
      icon: Radio,
      perms: ['misc:status.read', 'misc:channels.manage', 'misc:calls.reject'],
    },
    {
      to: '/accounts',
      label: t.nav.accounts,
      icon: Smartphone,
      perms: ['accounts:read', 'accounts:write'],
    },
    {
      to: '/settings/users',
      label: t.nav.users,
      icon: Users,
      perms: ['users:read', 'users:write', 'users:delete'],
    },
  ];

  const canAccessGowaSettings = hasUserAnyPermission(user, ['settings:read', 'settings:write']);
  const canAccessRoles = hasUserAnyPermission(user, ['roles:read', 'roles:write', 'roles:delete']);
  const canAccessUsers = hasUserAnyPermission(user, ['users:read', 'users:write', 'users:delete']);
  const settingsEntryTo = canAccessGowaSettings
    ? '/settings'
    : canAccessRoles
      ? '/settings/roles'
      : canAccessUsers
        ? '/settings/users'
        : null;

  const mobileSettingsNav = [
    ...(canAccessRoles
      ? [{to: '/settings/roles', label: t.nav.roles, icon: ShieldCheck, perms: ['roles:read', 'roles:write', 'roles:delete']}]
      : []),
    ...(canAccessGowaSettings
      ? [{to: '/settings', label: t.nav.settings, icon: Settings, perms: ['settings:read', 'settings:write']}]
      : []),
  ];

  const visiblePrimary = primaryNav.filter(
    (item) => item.to === '/admin' || hasUserAnyPermission(user, item.perms),
  );
  const visibleAll = [...visiblePrimary, ...mobileSettingsNav];
  // D23 labels: مسؤول المنصة (platform, tenant_id null) vs
  // مسؤول العميل (tenant admin) instead of one ambiguous label.
  // Standalone Lite admins (no tenant_id) keep the system label.
  const roleDisplayName = user
    ? isPlatformAdmin(user)
      ? t.nav.platformAdminRole
      : user.tenant_id && user.role === 'admin'
        ? t.nav.tenantAdminRole
        : (t.rbac.systemRoleNames[user.role_slug] ?? user.role_name) ||
          (user.role === 'admin' ? t.nav.adminRole : t.nav.agentRole)
    : '';
  const isDark =
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : theme !== 'light';
  const isWorkspaceRoute =
    location.pathname.startsWith('/chats') ||
    location.pathname.startsWith('/groups') ||
    location.pathname.startsWith('/accounts') ||
    location.pathname.startsWith('/account') ||
    location.pathname.startsWith('/misc');

  const handleToggleTheme = async () => {
    const nextTheme = isDark ? 'light' : 'dark';
    setThemeLocal(nextTheme);
    try {
      await updateMyTheme(nextTheme);
    } catch {
      // Keep local choice if network fails
    }
  };

  const handleLogout = async () => {
    try {
      await logoutUser();
    } catch {
      // ignore error during logout
    } finally {
      wsClient.stop();
      clearSession(false);
      navigate('/login', {replace: true});
      toast.success(t.nav.loggedOutToast);
    }
  };

  return (
    <div className="flex h-svh overflow-hidden bg-background text-foreground">
      {/* Desktop WhatsApp Slim Icon Rail — P2-3: collapsible; collapsed is
          the 62px icon rail as before, expanded is ~w-60 with labels. */}
      <aside
        aria-label={t.nav.ariaLabel}
        className={cn(
          'hidden shrink-0 flex-col justify-between border-e border-border bg-rail py-3 md:flex',
          railExpanded ? 'w-60 items-stretch px-2' : 'w-[62px] items-center',
        )}
      >
        {/* Top Icon Group — scrolls when the window is short, so the
            bottom utility group (sign-out included) stays visible. */}
        <div className={cn('flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto', railExpanded ? 'items-stretch' : 'items-center')}>
          {visiblePrimary.map(({to, label, icon: Icon}) => {
            const isChats = to === '/chats';
            const isGroups = to === '/groups';
            const badgeCount = isChats ? totalUnread : isGroups ? totalGroupsUnread : 0;
            const isRouteActive =
              (isChats && location.pathname.startsWith('/chats')) ||
              (isGroups && location.pathname.startsWith('/groups'));
            const showUnreadBadge =
              (isChats || isGroups) && shouldShowNavUnreadBadge(isRouteActive, badgeCount);
            return (
              <NavLink
                key={to}
                to={to}
                title={
                  (isChats || isGroups) && !isRouteActive && badgeCount > 0
                    ? `${label} (${t.chats.unreadLabel(badgeCount)})`
                    : label
                }
                aria-label={label}
                className={({isActive}) =>
                  cn(
                    'group relative flex items-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    railExpanded
                      ? 'min-h-11 w-full gap-3 rounded-lg px-3'
                      : 'size-11 justify-center rounded-full',
                    isActive
                      ? 'bg-black/[0.07] font-semibold text-foreground dark:bg-secondary'
                      : 'font-medium text-muted-foreground hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-secondary/70',
                  )
                }
              >
                <Icon className="size-5 shrink-0" />
                {railExpanded ? (
                  <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
                ) : (
                  // PR25 (D26): collapsed name shows on hover AND focus.
                  <span
                    data-testid="nav-tooltip"
                    aria-hidden="true"
                    className="pointer-events-none absolute start-full z-50 ms-2 hidden whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground shadow-md group-hover:block group-focus-visible:block"
                  >
                    {label}
                  </span>
                )}
                {showUnreadBadge &&
                  (railExpanded ? (
                    <span
                      aria-label={t.chats.unreadLabel(badgeCount)}
                      className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-live px-1.5 text-[11px] font-bold leading-none text-white tabular-nums"
                    >
                      {formatNavUnreadCount(badgeCount, lang)}
                    </span>
                  ) : (
                    <span
                      aria-label={t.chats.unreadLabel(badgeCount)}
                      className="absolute -end-1.5 -top-1 inline-flex h-4 min-w-4 max-w-[44px] items-center justify-center rounded-full bg-live px-1 text-[10px] font-bold leading-none text-white tabular-nums ring-2 ring-rail"
                    >
                      {formatNavUnreadCount(badgeCount, lang)}
                    </span>
                  ))}
              </NavLink>
            );
          })}
        </div>

        {/* Bottom Utility & Profile Rail Group */}
        <div className={cn('flex shrink-0 flex-col gap-1.5', railExpanded ? 'items-stretch' : 'items-center')}>
          <button
            type="button"
            onClick={() => setRailExpanded((prev) => !prev)}
            title={railExpanded ? t.nav.collapseSidebar : t.nav.expandSidebar}
            aria-label={railExpanded ? t.nav.collapseSidebar : t.nav.expandSidebar}
            aria-expanded={railExpanded}
            className="flex size-10 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {railExpanded ? <CollapseRailIcon className="size-5" /> : <ExpandRailIcon className="size-5" />}
          </button>

          <NotificationControls />

          <LanguageToggle compact />

          <button
            type="button"
            onClick={handleToggleTheme}
            title={isDark ? t.nav.lightMode : t.nav.darkMode}
            aria-label={isDark ? t.nav.activateLight : t.nav.activateDark}
            className="flex size-10 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {isDark ? <Sun className="size-5" /> : <Moon className="size-5" />}
          </button>

          {(canAccessGowaSettings || canAccessRoles) && settingsEntryTo && (
            <NavLink
              to={settingsEntryTo}
              end
              title={canAccessGowaSettings ? t.nav.settings : t.nav.roles}
              aria-label={canAccessGowaSettings ? t.nav.settings : t.nav.roles}
              className={() => {
                const active = location.pathname.startsWith('/settings');
                return cn(
                  'group relative flex items-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  railExpanded
                    ? 'min-h-11 w-full gap-3 rounded-lg px-3'
                    : 'size-11 justify-center rounded-full',
                  active
                    ? 'bg-black/[0.07] font-semibold text-foreground dark:bg-secondary'
                    : 'font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground',
                );
              }}
            >
              <Settings className="size-5 shrink-0" />
              {railExpanded ? (
                <span className="min-w-0 flex-1 truncate text-sm">
                  {canAccessGowaSettings ? t.nav.settings : t.nav.roles}
                </span>
              ) : (
                <span
                  data-testid="nav-tooltip"
                  aria-hidden="true"
                  className="pointer-events-none absolute start-full z-50 ms-2 hidden whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground shadow-md group-hover:block group-focus-visible:block"
                >
                  {canAccessGowaSettings ? t.nav.settings : t.nav.roles}
                </span>
              )}
            </NavLink>
          )}

          {user && (
            <AvatarMenu
              displayName={user.display_name}
              roleDisplayName={roleDisplayName}
              isDark={isDark}
              onToggleTheme={handleToggleTheme}
              onLogout={handleLogout}
            />
          )}

          {/* A visible sign-out control: the avatar menu alone is easy to
              miss (same reason the platform-admin page carries its own
              logout button), and this rail is on every screen. */}
          <button
            type="button"
            onClick={handleLogout}
            title={t.nav.logout}
            aria-label={t.nav.logout}
            data-testid="rail-logout"
            className={cn(
              'flex cursor-pointer items-center text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              railExpanded
                ? 'min-h-11 w-full gap-3 rounded-lg px-3'
                : 'size-11 justify-center rounded-full',
            )}
          >
            <LogOut className="size-5 shrink-0" />
            {railExpanded && (
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{t.nav.logout}</span>
            )}
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-black/60 md:hidden"
          onClick={() => setMobileOpen(false)}
        >
          <aside
            id="mobile-nav-drawer"
            className="flex h-full w-64 flex-col border-e border-border bg-rail"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-12 items-center justify-between border-b border-border px-4">
              <span className="text-sm font-bold text-foreground">{t.appName}</span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t.nav.closeMenu}
                onClick={() => setMobileOpen(false)}
              >
                <X className="size-4" />
              </Button>
            </div>
            <nav className="flex flex-1 flex-col gap-1 overflow-y-auto p-3" aria-label={t.nav.ariaLabel}>
              {visibleAll.map(({to, label, icon: Icon}) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setMobileOpen(false)}
                  className={({isActive}) =>
                    cn(
                      'flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                      isActive
                        ? 'bg-secondary font-semibold text-foreground'
                        : 'font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                    )
                  }
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="flex-1">{label}</span>
                  {(to === '/chats' || to === '/groups') && (() => {
                    const isChats = to === '/chats';
                    const badgeCount = isChats ? totalUnread : totalGroupsUnread;
                    const isRouteActive = isChats
                      ? location.pathname.startsWith('/chats')
                      : location.pathname.startsWith('/groups');
                    if (!shouldShowNavUnreadBadge(isRouteActive, badgeCount)) return null;
                    return (
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-live px-1.5 text-[11px] font-semibold text-white tabular-nums">
                        {formatNavUnreadCount(badgeCount, lang)}
                      </span>
                    );
                  })()}
                </NavLink>
              ))}
            </nav>
            {user && (
              <div className="border-t border-border p-3 text-xs">
                {/* Task 2.4 (U5): the WS state, next to the user block. */}
                <WsStatusIndicator className="mb-2" />
                <p className="truncate font-semibold text-foreground">{user.display_name}</p>
                <p className="mt-0.5 text-muted-foreground">{roleDisplayName}</p>
                {/* The drawer covers the compact header, so the sign-out
                    control has to be reachable from here too. */}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleLogout}
                  className="mt-2 w-full"
                  data-testid="drawer-logout"
                >
                  <LogOut className="size-4" />
                  <span>{t.nav.logout}</span>
                </Button>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Mobile Top Header Only */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 md:hidden">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t.nav.openMenu}
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="size-5" />
            </Button>
            <span className="text-sm font-bold text-foreground whitespace-nowrap">{t.appName}</span>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Task 2.4 (U5): the WS state, in the compact header. */}
            <WsStatusIndicator className="max-w-24" />
            <NotificationControls compactMobile />
            <LanguageToggle compact />
            <Button
              variant="ghost"
              size="icon"
              onClick={handleToggleTheme}
              title={isDark ? t.nav.lightMode : t.nav.darkMode}
              aria-label={isDark ? t.nav.activateLight : t.nav.activateDark}
            >
              {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleLogout}
              title={t.nav.logout}
              aria-label={t.nav.logout}
            >
              <LogOut className="size-4" />
            </Button>
          </div>
        </header>

        <main
          className={cn(
            'min-h-0 flex-1',
            isWorkspaceRoute ? 'overflow-hidden p-0' : 'overflow-y-auto p-4 md:p-6',
          )}
        >
          <div className={cn(isWorkspaceRoute ? 'h-full w-full' : 'mx-auto max-w-6xl')}>
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
