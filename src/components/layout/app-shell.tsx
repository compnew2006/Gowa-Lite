import {useEffect, useRef, useState} from 'react';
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
import {ExpiryCountdownBanner} from '@/components/expiry-countdown-banner';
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
  // Sidebar adapt (owner order 2026-12-14): the labelled rail needs
  // room; below lg (tablet portrait, small windows) the rail is the
  // icon rail whatever the stored preference says, so the workspace
  // keeps its width. The preference itself is untouched and applies
  // again as soon as the window is wide. No matchMedia (tests/SSR)
  // degrades to wide, i.e. the stored preference decides.
  const [wideViewport, setWideViewport] = useState<boolean>(
    () =>
      typeof window === 'undefined' ||
      (window.matchMedia?.('(min-width: 1024px)').matches ?? true),
  );
  useEffect(() => {
    const query = window.matchMedia?.('(min-width: 1024px)');
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setWideViewport(event.matches);
    setWideViewport(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  const expanded = railExpanded && wideViewport;
  // Collapsed-rail tooltip anchor: the tooltip is position:fixed so
  // the scrolling nav column cannot clip it (the old absolute
  // tooltip was clipped by overflow-y-auto and never visible).
  const [tooltipTop, setTooltipTop] = useState<number | null>(null);
  const tooltipAnchorRef = useRef<HTMLElement | null>(null);
  const anchorTooltip = (event: {currentTarget: HTMLElement}) => {
    tooltipAnchorRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    setTooltipTop(rect.top + rect.height / 2);
  };
  const clearTooltip = (event: {currentTarget: HTMLElement}) => {
    if (tooltipAnchorRef.current !== event.currentTarget) return;
    tooltipAnchorRef.current = null;
    setTooltipTop(null);
  };
  // P3 (2026-12-14): the fixed tooltip used to keep the top it was
  // anchored with, so scrolling the nav column (or resizing) while
  // it showed left it pointing at empty space. Re-anchor it to the
  // hovered/focused item on scroll/resize; hide it when the anchor
  // leaves the viewport or unmounts.
  useEffect(() => {
    const reanchor = () => {
      const anchor = tooltipAnchorRef.current;
      if (!anchor) return;
      if (!anchor.isConnected) {
        tooltipAnchorRef.current = null;
        setTooltipTop(null);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        setTooltipTop(null);
        return;
      }
      setTooltipTop(rect.top + rect.height / 2);
    };
    window.addEventListener('scroll', reanchor, true);
    window.addEventListener('resize', reanchor);
    return () => {
      window.removeEventListener('scroll', reanchor, true);
      window.removeEventListener('resize', reanchor);
    };
  }, []);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  // Set when the drawer closes because the viewport grew past md:
  // the menu button is hidden then, so focus goes to <main> instead
  // of a display:none trigger.
  const drawerResizeCloseRef = useRef(false);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const isRtl = lang === 'ar';
  const ExpandRailIcon = isRtl ? ChevronLeft : ChevronRight;
  const CollapseRailIcon = isRtl ? ChevronRight : ChevronLeft;

  useEffect(() => {
    writeNavRailExpanded(railExpanded);
  }, [railExpanded]);

  useEffect(() => {
    if (!mobileOpen) return;
    // Focus lands inside the drawer (its close button) and returns
    // to the menu button on close; Tab cycles within the drawer.
    drawerCloseRef.current?.focus();
    const menuButton = menuButtonRef.current;
    const main = mainRef.current;
    // Modal drawer: the page behind it must not scroll (touch
    // overscroll included). Restored verbatim on close.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        return;
      }
      if (e.key !== 'Tab' || !drawerRef.current) return;
      const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), ' +
          'select:not([disabled]), textarea:not([disabled]), ' +
          '[tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!drawerRef.current.contains(active)) {
        // Focus escaped (the focused node unmounted when drawer
        // content changed, e.g. theme/language): recapture it
        // instead of letting Tab walk the page behind the modal.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    // Growing past md hides the drawer (md:hidden) but used to
    // leave it mounted: a hidden modal still trapping Tab with
    // focus on a display:none subtree. Close it for real instead.
    const mdQuery = window.matchMedia?.('(min-width: 768px)');
    const onMdChange = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      drawerResizeCloseRef.current = true;
      setMobileOpen(false);
    };
    mdQuery?.addEventListener('change', onMdChange);
    return () => {
      document.removeEventListener('keydown', onKey);
      mdQuery?.removeEventListener('change', onMdChange);
      document.body.style.overflow = previousOverflow;
      if (drawerResizeCloseRef.current) {
        drawerResizeCloseRef.current = false;
        if (main?.isConnected) main.focus();
      } else if (menuButton?.isConnected) {
        menuButton.focus();
      } else if (main?.isConnected) {
        // Trigger unmounted while the drawer was open: land on
        // <main> rather than dropping focus to <body>.
        main.focus();
      }
    };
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
      ? [{to: '/admin', label: t.nav.platformAdmin, icon: Building2, perms: [] as string[], section: 'platform' as const}]
      : []),
    {to: '/dashboard', label: t.nav.dashboard, icon: LayoutDashboard, perms: ['analytics:read'], section: 'work' as const},
    {to: '/chats', label: t.nav.chats, icon: MessagesSquare, perms: ['chats:read'], section: 'work' as const},
    {
      to: '/scheduled',
      label: t.nav.scheduled,
      icon: CalendarClock,
      perms: ['schedules:read', 'schedules:write', 'schedules:manage'],
      section: 'work' as const,
    },
    {
      to: '/groups',
      label: t.nav.groups,
      icon: UsersRound,
      perms: ['groups:read', 'groups:write', 'groups:manage'],
      section: 'work' as const,
    },
    {
      to: '/accounts',
      label: t.nav.accounts,
      icon: Smartphone,
      perms: ['accounts:read', 'accounts:write'],
      section: 'accounts' as const,
    },
    {
      to: '/account',
      label: t.nav.account,
      icon: UserCog,
      perms: ['accounts:read', 'accounts:write'],
      section: 'accounts' as const,
    },
    {
      to: '/misc',
      label: t.nav.misc,
      icon: Radio,
      perms: ['misc:status.read', 'misc:channels.manage', 'misc:calls.reject'],
      section: 'accounts' as const,
    },
    {
      to: '/settings/users',
      label: t.nav.users,
      icon: Users,
      perms: ['users:read', 'users:write', 'users:delete'],
      section: 'admin' as const,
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
      ? [{to: '/settings/roles', label: t.nav.roles, icon: ShieldCheck, perms: ['roles:read', 'roles:write', 'roles:delete'], section: 'admin' as const}]
      : []),
    ...(canAccessGowaSettings
      ? [{to: '/settings', label: t.nav.settings, icon: Settings, perms: ['settings:read', 'settings:write'], section: 'admin' as const}]
      : []),
  ];

  const visiblePrimary = primaryNav.filter(
    (item) => item.to === '/admin' || hasUserAnyPermission(user, item.perms),
  );
  const visibleAll = [...visiblePrimary, ...mobileSettingsNav];
  // Sidebar organization (owner order 2026-12-14): the flat list is
  // grouped by task — daily work, accounts & tools, administration —
  // in the rail and the drawer alike. Grouping only: every item,
  // its order inside the group, and its permission gate are as
  // before (accounts now precedes profile/misc inside its group).
  // A group with no visible item renders nothing, label included.
  const sectionLabels = {
    platform: null,
    work: t.nav.sectionWork,
    accounts: t.nav.sectionAccounts,
    admin: t.nav.sectionAdmin,
  } as const;
  const groupNav = <T extends {section: keyof typeof sectionLabels}>(items: T[]) =>
    (Object.keys(sectionLabels) as Array<keyof typeof sectionLabels>)
      .map((section) => ({
        section,
        label: sectionLabels[section],
        items: items.filter((item) => item.section === section),
      }))
      .filter((group) => group.items.length > 0);
  const railGroups = groupNav(visiblePrimary);
  const drawerGroups = groupNav(visibleAll);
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
      {/* Desktop rail — P2-3 collapsible; sidebar adapt 2026-12-14:
          brand header, task groups, labelled only at lg+ (icon rail
          below), utilities aligned with the nav rows. */}
      <aside
        aria-label={t.nav.ariaLabel}
        className={cn(
          'hidden shrink-0 flex-col border-e border-border bg-rail md:flex',
          expanded ? 'w-60' : 'w-[62px]',
        )}
      >
        {/* Brand + collapse toggle. The toggle only renders when the
            window can actually expand the rail (lg+); below that the
            brand mark stands alone. */}
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 border-b border-border/70',
            expanded ? 'min-h-14 px-4' : 'min-h-14 justify-center px-1',
          )}
        >
          {expanded ? (
            <span className="min-w-0 flex-1 truncate text-base font-bold text-foreground">
              {t.appName}
            </span>
          ) : (
            // Icon rail: the brand mark only when there is no toggle
            // beside it (below lg) — mark + toggle together overflow
            // the 62px rail and clip.
            !wideViewport && (
              <span
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-accent-foreground select-none"
              >
                {t.appName.slice(0, 1)}
              </span>
            )
          )}
          {wideViewport && (
            <button
              type="button"
              onClick={() => setRailExpanded((prev) => !prev)}
              title={expanded ? t.nav.collapseSidebar : t.nav.expandSidebar}
              aria-label={expanded ? t.nav.collapseSidebar : t.nav.expandSidebar}
              aria-expanded={expanded}
              className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {expanded ? <CollapseRailIcon className="size-5" /> : <ExpandRailIcon className="size-5" />}
            </button>
          )}
        </div>

        {/* Nav groups — scrolls when the window is short, so the
            bottom utility group (sign-out included) stays visible.
            pt-1.5 keeps the first item's unread badge unclipped. */}
        <nav
          aria-label={t.nav.ariaLabel}
          className={cn(
            'flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden pt-1.5 pb-2 [scrollbar-width:thin]',
            expanded ? 'px-2' : 'items-center px-1',
          )}
        >
          {railGroups.map((group, groupIndex) => (
            <div
              key={group.section}
              role="group"
              aria-label={group.label ?? t.nav.platformAdmin}
              className={cn('flex flex-col gap-1', expanded ? 'items-stretch' : 'items-center')}
            >
              {group.label &&
                (expanded ? (
                  <p
                    className={cn(
                      'px-3 pt-4 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground',
                      groupIndex === 0 && 'pt-2',
                    )}
                  >
                    {group.label}
                  </p>
                ) : (
                  groupIndex > 0 && (
                    // mt-2 + mb-1 + the group's gap-1 below = 8px
                    // each side, so the divider sits centred between
                    // groups (my-2 left it 8 above / 12 below).
                    <span aria-hidden="true" className="mt-2 mb-1 h-px w-7 bg-border" />
                  )
                ))}
              {group.items.map(({to, label, icon: Icon}) => {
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
                    onMouseEnter={expanded ? undefined : anchorTooltip}
                    onMouseLeave={expanded ? undefined : clearTooltip}
                    onFocus={expanded ? undefined : anchorTooltip}
                    onBlur={expanded ? undefined : clearTooltip}
                    className={({isActive}) =>
                      cn(
                        'group relative flex items-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                        expanded
                          ? 'min-h-11 w-full gap-3 rounded-lg px-3'
                          : 'size-11 justify-center rounded-full',
                        isActive
                          ? 'bg-black/[0.07] font-semibold text-foreground dark:bg-secondary'
                          : 'font-medium text-muted-foreground hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-secondary/70',
                      )
                    }
                  >
                    {({isActive}) => (
                      <>
                        <Icon className={cn('size-5 shrink-0', isActive && 'text-primary')} />
                        {expanded ? (
                          <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
                        ) : (
                          // PR25 (D26): collapsed name shows on hover AND
                          // focus. Fixed positioning escapes the scroll
                          // column's clipping; top is anchored on
                          // hover/focus (anchorTooltip).
                          <span
                            data-testid="nav-tooltip"
                            aria-hidden="true"
                            style={tooltipTop !== null ? {top: tooltipTop} : {visibility: 'hidden'}}
                            className="pointer-events-none fixed start-[4.25rem] z-50 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground shadow-md group-hover:block group-focus-visible:block"
                          >
                            {label}
                          </span>
                        )}
                        {showUnreadBadge &&
                          (expanded ? (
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
                      </>
                    )}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Bottom utility & profile group. Expanded: settings row, a
            one-line utility toolbar (notifications / language /
            theme), the named account row, sign-out — all aligned to
            the nav rows above. Collapsed: the same controls stacked
            as 44px icon buttons. */}
        <div
          className={cn(
            'flex shrink-0 flex-col gap-1 border-t border-border/70 py-2',
            expanded ? 'items-stretch px-2' : 'items-center px-1',
          )}
        >
          {(canAccessGowaSettings || canAccessRoles) && settingsEntryTo && (
            <NavLink
              to={settingsEntryTo}
              end
              title={canAccessGowaSettings ? t.nav.settings : t.nav.roles}
              aria-label={canAccessGowaSettings ? t.nav.settings : t.nav.roles}
              onMouseEnter={expanded ? undefined : anchorTooltip}
              onMouseLeave={expanded ? undefined : clearTooltip}
              onFocus={expanded ? undefined : anchorTooltip}
              onBlur={expanded ? undefined : clearTooltip}
              className={() => {
                const active = location.pathname.startsWith('/settings');
                return cn(
                  'group relative flex items-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  expanded
                    ? 'min-h-11 w-full gap-3 rounded-lg px-3'
                    : 'size-11 justify-center rounded-full',
                  active
                    ? 'bg-black/[0.07] font-semibold text-foreground dark:bg-secondary'
                    : 'font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground',
                );
              }}
            >
              <Settings
                className={cn(
                  'size-5 shrink-0',
                  location.pathname.startsWith('/settings') && 'text-primary',
                )}
              />
              {expanded ? (
                <span className="min-w-0 flex-1 truncate text-sm">
                  {canAccessGowaSettings ? t.nav.settings : t.nav.roles}
                </span>
              ) : (
                <span
                  data-testid="nav-tooltip"
                  aria-hidden="true"
                  style={tooltipTop !== null ? {top: tooltipTop} : {visibility: 'hidden'}}
                  className="pointer-events-none fixed start-[4.25rem] z-50 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground shadow-md group-hover:block group-focus-visible:block"
                >
                  {canAccessGowaSettings ? t.nav.settings : t.nav.roles}
                </span>
              )}
            </NavLink>
          )}

          {/* F-20: WS state on desktop too — a dead stream must not
              look like a quiet inbox. Full label expanded, dot +
              aria/title when the rail is collapsed. */}
          <div className={cn('flex items-center', expanded ? 'min-h-8 px-3' : 'justify-center py-1')}>
            <WsStatusIndicator iconOnly={!expanded} />
          </div>

          <div
            className={cn(
              'flex items-center',
              expanded ? 'min-h-11 justify-between px-2' : 'flex-col gap-1',
            )}
          >
            <NotificationControls />
            <LanguageToggle compact />
            <button
              type="button"
              onClick={handleToggleTheme}
              title={isDark ? t.nav.lightMode : t.nav.darkMode}
              aria-label={isDark ? t.nav.activateLight : t.nav.activateDark}
              className="flex size-11 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {isDark ? <Sun className="size-5" /> : <Moon className="size-5" />}
            </button>
          </div>

          {user && (
            <AvatarMenu
              displayName={user.display_name}
              roleDisplayName={roleDisplayName}
              isDark={isDark}
              expanded={expanded}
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
              expanded
                ? 'min-h-11 w-full gap-3 rounded-lg px-3'
                : 'size-11 justify-center rounded-full',
            )}
          >
            <LogOut className="size-5 shrink-0" />
            {expanded && (
              <span className="min-w-0 flex-1 truncate text-start text-sm font-medium">{t.nav.logout}</span>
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
            ref={drawerRef}
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={t.nav.ariaLabel}
            className="flex h-full w-[min(20rem,85vw)] flex-col border-e border-border bg-rail"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex min-h-14 items-center justify-between gap-2 border-b border-border/70 px-4">
              <span className="min-w-0 truncate text-base font-bold text-foreground">{t.appName}</span>
              <Button
                ref={drawerCloseRef}
                variant="ghost"
                size="icon"
                aria-label={t.nav.closeMenu}
                onClick={() => setMobileOpen(false)}
              >
                <X className="size-5" />
              </Button>
            </div>
            <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3 [scrollbar-width:thin]" aria-label={t.nav.ariaLabel}>
              {drawerGroups.map((group, groupIndex) => (
                <div
                  key={group.section}
                  role="group"
                  aria-label={group.label ?? t.nav.platformAdmin}
                  className="flex flex-col gap-1"
                >
                  {group.label && (
                    <p
                      className={cn(
                        'px-3 pt-4 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground',
                        groupIndex === 0 && 'pt-1',
                      )}
                    >
                      {group.label}
                    </p>
                  )}
                  {group.items.map(({to, label, icon: Icon}) => (
                    <NavLink
                      key={to}
                      to={to}
                      onClick={() => setMobileOpen(false)}
                      className={({isActive}) =>
                        cn(
                          'flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                          isActive
                            ? 'bg-black/[0.07] font-semibold text-foreground dark:bg-secondary'
                            : 'font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                        )
                      }
                    >
                      {({isActive}) => (
                        <>
                          <Icon className={cn('size-5 shrink-0', isActive && 'text-primary')} />
                          <span className="min-w-0 flex-1 truncate">{label}</span>
                          {(to === '/chats' || to === '/groups') && (() => {
                            const isChats = to === '/chats';
                            const badgeCount = isChats ? totalUnread : totalGroupsUnread;
                            const isRouteActive = isChats
                              ? location.pathname.startsWith('/chats')
                              : location.pathname.startsWith('/groups');
                            if (!shouldShowNavUnreadBadge(isRouteActive, badgeCount)) return null;
                            return (
                              <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-live px-1.5 text-[11px] font-bold text-white tabular-nums">
                                {formatNavUnreadCount(badgeCount, lang)}
                              </span>
                            );
                          })()}
                        </>
                      )}
                    </NavLink>
                  ))}
                </div>
              ))}
            </nav>
            {user && (
              <div className="border-t border-border/70 p-3 text-xs">
                {/* Task 2.4 (U5): the WS state, next to the user block. */}
                <WsStatusIndicator className="mb-2" />
                <p className="truncate text-sm font-semibold text-foreground">{user.display_name}</p>
                <p className="mt-0.5 text-muted-foreground">{roleDisplayName}</p>
                {/* The drawer covers the compact header, so theme and
                    language stay reachable from here too. */}
                <div className="mt-3 flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleToggleTheme}
                    aria-label={isDark ? t.nav.activateLight : t.nav.activateDark}
                    className="flex-1"
                  >
                    {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
                    <span>{isDark ? t.nav.lightMode : t.nav.darkMode}</span>
                  </Button>
                  <LanguageToggle className="flex-1" />
                </div>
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
          <div className="flex min-w-0 items-center gap-2">
            <Button
              ref={menuButtonRef}
              variant="ghost"
              size="icon"
              aria-label={t.nav.openMenu}
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="size-5" />
            </Button>
            <span className="truncate text-sm font-bold text-foreground">{t.appName}</span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Task 2.4 (U5): the WS state, in the compact header. */}
            <WsStatusIndicator compact />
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

        <ExpiryCountdownBanner />

        <main
          ref={mainRef}
          tabIndex={-1}
          className={cn(
            'focus:outline-none',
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
