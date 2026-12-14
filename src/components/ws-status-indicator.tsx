/**
 * Task 2.4 (U5) — the WebSocket state indicator for the app shell.
 *
 * F-20: shown on desktop too (rail bottom group), not only mobile.
 * Text, never colour alone: the label is the nav.wsConnected /
 * nav.wsConnecting / nav.wsDisconnected i18n string, the dot is only a
 * redundant cue. Shown in the desktop rail's bottom utility group and
 * in the compact mobile top header.
 */
import {useWsStore} from '@/lib/ws';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

const DOT_STYLES = {
  connected: 'bg-emerald-500',
  connecting: 'bg-sky-500 animate-pulse',
  disconnected: 'bg-destructive',
} as const;

export function WsStatusIndicator({
  className,
  compact = false,
  iconOnly = false,
}: {
  className?: string;
  compact?: boolean;
  // Collapsed desktop rail (62px): dot only visually, the full label
  // stays in title/aria-label and screen-reader text.
  iconOnly?: boolean;
}) {
  const {t} = useI18n();
  const status = useWsStore((state) => state.status);
  const label =
    status === 'connected'
      ? t.nav.wsConnected
      : status === 'connecting'
        ? t.nav.wsConnecting
        : t.nav.wsDisconnected;
  // The compact mobile header has no room for the full label — it
  // ellipsis-truncated to «Live Stream…» at 390px (wasla PR #101
  // note). Short text label there; the full wording stays in
  // title/aria-label so the state is never colour alone.
  const visibleLabel = compact
    ? status === 'connected'
      ? t.nav.wsConnectedShort
      : status === 'connecting'
        ? t.nav.wsConnectingShort
        : t.nav.wsDisconnectedShort
    : label;
  return (
    <span
      role="status"
      className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}
      title={label}
      aria-label={label}
    >
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT_STYLES[status])} />
      {iconOnly ? <span className="sr-only">{label}</span> : <span className="truncate">{visibleLabel}</span>}
    </span>
  );
}
