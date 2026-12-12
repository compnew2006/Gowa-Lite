import {Clock, Inbox, MessageSquareText, PlugZap, ShieldCheck, Users} from 'lucide-react';
import {NavLink} from 'react-router-dom';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';
import {hasUserAnyPermission, useAuthStore} from '@/stores/auth';

// PR25 (D26, UI item 4): settings arranged by task — canned replies and
// inbox policy live in their own sections, not inside the gateway
// connection. Each section is its own route, so back/refresh keep the
// open section. Visibility uses the EXISTING permission gates only
// (business hours are per-account and need accounts:write, as in the
// account workspace); nothing is widened.
export function SettingsTabs() {
  const {t} = useI18n();
  const user = useAuthStore((s) => s.user);
  const canSettings = hasUserAnyPermission(user, ['settings:read', 'settings:write']);

  const tabs = [
    {
      to: '/settings',
      label: t.settingsTabs.servers,
      icon: PlugZap,
      visible: canSettings,
    },
    {
      to: '/settings/canned',
      label: t.settingsTabs.canned,
      icon: MessageSquareText,
      visible: canSettings,
    },
    {
      to: '/settings/business-hours',
      label: t.settingsTabs.businessHours,
      icon: Clock,
      visible: hasUserAnyPermission(user, ['accounts:write']),
    },
    {
      to: '/settings/inbox',
      label: t.settingsTabs.inbox,
      icon: Inbox,
      visible: canSettings,
    },
    {
      to: '/settings/users',
      label: t.settingsTabs.team,
      icon: Users,
      visible: hasUserAnyPermission(user, ['users:read', 'users:write', 'users:delete']),
    },
    {
      to: '/settings/roles',
      label: t.settingsTabs.roles,
      icon: ShieldCheck,
      visible: hasUserAnyPermission(user, ['roles:read', 'roles:write', 'roles:delete']),
    },
  ].filter((tab) => tab.visible);

  if (tabs.length <= 1) return null;

  return (
    <nav
      aria-label={t.nav.settings}
      className="flex items-center gap-1 overflow-x-auto border-b border-border"
    >
      {tabs.map(({to, label, icon: Icon}) => (
        <NavLink
          key={to}
          to={to}
          end
          className={({isActive}) =>
            cn(
              'inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
              isActive
                ? 'border-primary font-semibold text-foreground'
                : 'border-transparent font-medium text-muted-foreground hover:text-foreground',
            )
          }
        >
          <Icon className="size-4 shrink-0" />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
