import {Smartphone} from 'lucide-react';
import type {RegistryDevice} from '@/api/types';
import {ContactAvatar} from '@/components/contact-avatar';
import {accountDotTone, accountStateToneClass} from '@/features/accounts/account-display';
import {ConnectionBadge} from '@/features/accounts/connection-badge';
import {phoneFromJid} from '@/features/chat/display-name';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

/**
 * The standard account row (see AccountsPage): avatar, name + coloured
 * state label on the first line, coloured dot + mono device id + phone on
 * the second line, `bg-secondary` when selected. Shared by the accounts
 * list and the misc account list so accounts render the same way on
 * every screen — never a dropdown widget.
 */
export function AccountRowButton({
  device: dev,
  isSelected,
  onSelect,
}: {
  device: RegistryDevice;
  isSelected: boolean;
  // Stage 6 (multi-gateway): the row also passes its device — the same
  // device id on two connections is two rows, and the caller needs the
  // pair to tell them apart. Callers that only need the id keep using
  // the first argument.
  onSelect: (deviceId: string, device: RegistryDevice) => void;
}) {
  const {t} = useI18n();
  const title = dev.resolved_name || dev.alias || dev.display_name || dev.id;
  const accountPhone = dev.phone_number || phoneFromJid(dev.jid);
  const stateLabel = t.accounts.states[dev.state] ?? t.accounts.states.disconnected;
  const toneClass = accountStateToneClass[dev.state] ?? accountStateToneClass.disconnected;

  return (
    <button
      type="button"
      onClick={() => onSelect(dev.id, dev)}
      className={cn(
        'flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors',
        isSelected ? 'bg-secondary' : 'hover:bg-secondary/60',
      )}
    >
      {dev.jid || dev.phone_number ? (
        <ContactAvatar
          deviceId={dev.id}
          connectionId={dev.connection_id}
          jid={dev.jid || dev.phone_number || ''}
          name={title}
          sizeClass="size-11"
        />
      ) : (
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Smartphone className="size-5" />
        </span>
      )}

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[14.5px] font-medium text-foreground">{title}</span>
          <ConnectionBadge connectionName={dev.connection_name} />
          <span
            className={cn('shrink-0 text-[11px] font-medium whitespace-nowrap', toneClass)}
          >
            {stateLabel}
          </span>
        </div>

        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            aria-hidden="true"
            className={cn('size-1.5 shrink-0 rounded-full', accountDotTone(dev.id))}
          />
          <span dir="ltr" className="truncate font-mono text-[11px]">
            {dev.id}
          </span>
          {accountPhone && (
            <>
              <span aria-hidden="true">·</span>
              <span dir="ltr" className="truncate font-mono text-[11px] tabular-nums">
                {accountPhone}
              </span>
            </>
          )}
        </div>
      </div>
    </button>
  );
}
