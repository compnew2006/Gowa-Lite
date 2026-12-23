import {useEffect, useRef, useState} from 'react';
import {KeyRound, LogOut, Moon, Sun} from 'lucide-react';
import {ChangePasswordDialog} from '@/components/layout/change-password-dialog';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

/**
 * P1-13 (decision 14): the operator avatar in the app shell opens a small
 * menu — name + role, theme toggle, logout. No preferences page (later step).
 * The menu opens towards the workspace (inline-end) so it stays on screen in
 * both RTL and LTR, and closes on Escape, on an outside click, or after an
 * action is chosen.
 */
export function AvatarMenu({
  displayName,
  roleDisplayName,
  isDark,
  expanded = false,
  onToggleTheme,
  onLogout,
}: {
  displayName: string;
  roleDisplayName: string;
  isDark: boolean;
  /** Expanded rail: a named account row instead of the bare avatar. */
  expanded?: boolean;
  onToggleTheme: () => void;
  onLogout: () => void;
}) {
  const {t} = useI18n();
  const [open, setOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleTheme = () => {
    setOpen(false);
    onToggleTheme();
  };

  const handleLogout = () => {
    setOpen(false);
    onLogout();
  };

  return (
    <>
    <div ref={menuRef} className={cn('relative', expanded && 'w-full')}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t.nav.accountMenu}
        title={`${displayName} (${roleDisplayName})`}
        className={cn(
          'flex cursor-pointer items-center select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          expanded
            ? 'min-h-11 w-full gap-3 rounded-lg px-3 text-start motion-control hover:bg-secondary/70'
            : 'size-11 justify-center rounded-full motion-control hover:bg-secondary/70',
        )}
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-bold text-accent-foreground">
          {displayName.slice(0, 1).toUpperCase()}
        </span>
        {expanded && (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-foreground">
              {displayName}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {roleDisplayName}
            </span>
          </span>
        )}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={t.nav.accountMenu}
          className={cn(
            'surface-pop surface-pop-start absolute z-50 overflow-hidden rounded-2xl border border-border bg-card shadow-pop',
            expanded ? 'bottom-full start-0 mb-2 w-full min-w-52' : 'bottom-0 start-full ms-2 w-60',
          )}
        >
          <div className="border-b border-border px-3 py-2.5">
            <p className="truncate text-sm font-semibold text-foreground">{displayName}</p>
            <p className="truncate text-xs text-muted-foreground">{roleDisplayName}</p>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={handleTheme}
            className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-start text-sm text-foreground motion-control hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
          >
            {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            {isDark ? t.nav.lightMode : t.nav.darkMode}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setChangePasswordOpen(true);
            }}
            className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-start text-sm text-foreground motion-control hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
          >
            <KeyRound className="size-4" />
            {t.nav.changePassword}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={handleLogout}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-start text-sm',
              'text-muted-foreground motion-control hover:bg-destructive/15 hover:text-destructive',
              'focus-visible:outline-2 focus-visible:outline-ring',
            )}
          >
            <LogOut className="size-4" />
            {t.nav.logout}
          </button>
        </div>
      )}
    </div>
    <ChangePasswordDialog open={changePasswordOpen} onOpenChange={setChangePasswordOpen} />
    </>
  );
}
