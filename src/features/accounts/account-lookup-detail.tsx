import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Camera,
  CheckCircle2,
  Copy,
  Fingerprint,
  Loader2,
  MessagesSquare,
  Search,
  UserCheck,
  UserRound,
  XCircle,
} from 'lucide-react';
import {Link} from 'react-router-dom';
import {toast} from 'sonner';
import {copyTextWithFallback} from '@/lib/clipboard';
import {ContactAvatar} from '@/components/contact-avatar';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {formatJidPhone} from '@/features/chat/display-name';
import type {AccountLookup, AccountLookupMode} from '@/features/accounts/use-account-lookup';
import {toWhatsAppJid} from '@/lib/phone';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

// Phase 6.2: detail side of src/pages/account.tsx moved verbatim — header,
// lookup-mode toolbar, lookup form and the four result renderings. No text,
// permission, route or class change; the page passes the lookup hook state.
export function AccountLookupDetail({
  deviceId,
  // Review fix (2.7 residue): the looked-up avatar is per (connection,
  // device, jid) — the account page passes its connection_id.
  connectionId,
  lookupTarget,
  selectedContactName,
  onLookupTargetChange,
  onClearSelectedContactName,
  onBack,
  canReadChats,
  lookup,
}: {
  deviceId: string;
  connectionId?: string;
  lookupTarget: string;
  selectedContactName: string;
  onLookupTargetChange: (value: string) => void;
  onClearSelectedContactName: () => void;
  onBack: () => void;
  canReadChats: boolean;
  lookup: AccountLookup;
}) {
  const {lang, t} = useI18n();
  const isRtl = lang === 'ar';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const {
    lookupMode,
    isPreviewAvatar,
    isCommunityAvatar,
    lookupError,
    businessNotFound,
    userInfoResult,
    checkResult,
    avatarResult,
    businessResult,
    lidResult,
    lookupMutation,
    runLookup,
  } = lookup;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Sticky 58px Detail Header */}
      <header className="flex h-[58px] shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            title={t.account.backToContacts}
            aria-label={t.account.backToContacts}
            className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground lg:hidden"
          >
            <BackIcon className="size-4" />
          </button>

          {lookupTarget.includes('@') ? (
            <ContactAvatar
              deviceId={deviceId}
              connectionId={connectionId}
              jid={lookupTarget}
              name={selectedContactName || lookupTarget}
              sizeClass="size-10"
              eager
            />
          ) : (
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-primary">
              <UserRound className="size-5" />
            </span>
          )}

          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">
              {selectedContactName || formatJidPhone(lookupTarget) || lookupTarget}
            </h2>
            <p dir="ltr" className="truncate font-mono text-[11px] text-muted-foreground">
              {lookupTarget}
            </p>
          </div>
        </div>

        {canReadChats && (
          <Link
            to={
              deviceId && toWhatsAppJid(lookupTarget)
                ? `/chats?device=${encodeURIComponent(deviceId)}&jid=${encodeURIComponent(toWhatsAppJid(lookupTarget))}`
                : deviceId
                  ? `/chats?device=${encodeURIComponent(deviceId)}`
                  : '/chats'
            }
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted whitespace-nowrap"
          >
            <MessagesSquare className="size-3.5" />
            <span className="hidden sm:inline">{t.account.openInChats}</span>
          </Link>
        )}
      </header>

      {/* Lookup Modes Toolbar */}
      <div
        role="tablist"
        aria-label={t.nav.account}
        onKeyDown={(event) => {
          const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
          if (!keys.includes(event.key)) return;
          const tabs = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
          );
          const current = tabs.findIndex((tab) => tab === document.activeElement);
          if (current < 0) return;
          event.preventDefault();
          const forward = isRtl ? 'ArrowLeft' : 'ArrowRight';
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : (current + (event.key === forward ? 1 : -1) + tabs.length) % tabs.length;
          tabs[next]?.focus();
          tabs[next]?.click();
        }}
        className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card/60 px-3 py-2 sm:px-4"
      >
        {(
          [
            {id: 'info', label: t.account.lookupModeInfo, icon: UserRound},
            {id: 'check', label: t.account.lookupModeCheck, icon: UserCheck},
            {id: 'avatar', label: t.account.lookupModeAvatar, icon: Camera},
            {id: 'business', label: t.account.lookupModeBusiness, icon: Building2},
            {id: 'lid', label: t.account.lookupModeLid, icon: Fingerprint},
          ] as const
        ).map((mode) => {
          const Icon = mode.icon;
          const active = lookupMode === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => {
                lookup.setLookupMode(mode.id as AccountLookupMode);
                runLookup(lookupTarget, mode.id as AccountLookupMode);
              }}
              className={cn(
                'inline-flex min-h-9 flex-[1_1_auto] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              <Icon className="size-3.5 shrink-0" />
              <span>{mode.label}</span>
            </button>
          );
        })}
      </div>

      {/* Lookup Form & Results */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runLookup(lookupTarget);
            }}
            className="space-y-3 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                dir="ltr"
                aria-label={t.account.lookupTargetLabel}
                className="min-w-[220px] flex-1"
                value={lookupTarget}
                onChange={(e) => {
                  onClearSelectedContactName();
                  onLookupTargetChange(e.target.value);
                  if (!e.target.value.trim()) {
                    // Cleared target: show the required message in the
                    // panel instead of silently resetting it.
                    runLookup(e.target.value);
                  } else {
                    lookup.clearLookupError();
                  }
                }}
                placeholder={t.account.lookupTargetPlaceholder}
              />
              <Button type="submit" disabled={lookupMutation.isPending}>
                {lookupMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Search className="size-4" />
                )}
                <span>{lookupMutation.isPending ? t.loading : t.account.lookupSubmit}</span>
              </Button>
            </div>

            {lookupMode === 'avatar' && (
              <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={isPreviewAvatar}
                    onChange={(e) => {
                      const next = e.target.checked;
                      lookup.setIsPreviewAvatar(next);
                      runLookup(lookupTarget, 'avatar', next, isCommunityAvatar);
                    }}
                    className="size-3.5 accent-primary"
                  />
                  <span>{t.account.previewOnly}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={isCommunityAvatar}
                    onChange={(e) => {
                      const next = e.target.checked;
                      lookup.setIsCommunityAvatar(next);
                      runLookup(lookupTarget, 'avatar', isPreviewAvatar, next);
                    }}
                    className="size-3.5 accent-primary"
                  />
                  <span>{t.account.communityAvatar}</span>
                </label>
              </div>
            )}
          </form>

          {lookupError && (
            <div className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              <span>{lookupError}</span>
            </div>
          )}

          {lookupMode === 'business' && businessNotFound && !businessResult && (
            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
              <Building2 className="size-4 shrink-0" />
              <span>{t.account.noBusinessProfile}</span>
            </div>
          )}

          {lookupMode === 'info' && userInfoResult && (
            <dl className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">{t.account.verifiedName}</dt>
                <dd className="font-medium text-foreground">
                  {userInfoResult.verified_name || '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">{t.account.bioStatus}</dt>
                <dd className="text-foreground">{userInfoResult.status || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">{t.account.devicesLinked}</dt>
                <dd className="font-mono text-xs tabular-nums text-foreground" dir="ltr">
                  {userInfoResult.devices?.map((d) => d.Device).join(', ') || '—'}
                </dd>
              </div>
            </dl>
          )}

          {lookupMode === 'check' && checkResult && (
            <div
              className={cn(
                'flex items-center gap-2.5 rounded-xl border px-5 py-4 text-sm font-medium',
                checkResult.is_on_whatsapp
                  ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                  : 'border-border bg-card text-muted-foreground',
              )}
            >
              {checkResult.is_on_whatsapp ? (
                <CheckCircle2 className="size-4 shrink-0" />
              ) : (
                <XCircle className="size-4 shrink-0" />
              )}
              <span>
                {checkResult.is_on_whatsapp ? t.account.onWhatsappYes : t.account.onWhatsappNo}
              </span>
            </div>
          )}

          {lookupMode === 'avatar' && avatarResult && (
            <div className="rounded-xl border border-border bg-card p-5">
              {avatarResult.url ? (
                <div className="flex flex-wrap items-center gap-4">
                  <img
                    src={avatarResult.url}
                    alt={lookupTarget}
                    referrerPolicy="no-referrer"
                    className="size-32 rounded-xl border border-border object-cover"
                  />
                  <div className="space-y-1 text-xs text-muted-foreground">
                    <p className="font-mono" dir="ltr">
                      ID: {avatarResult.id || '—'}
                    </p>
                    <p>Type: {avatarResult.type || '—'}</p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t.account.noAvatarFound}</p>
              )}
            </div>
          )}

          {lookupMode === 'lid' && lidResult && (
            <dl className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
              {(
                [
                  {label: t.account.lidLabel, value: lidResult.lid},
                  {label: t.account.pnLabel, value: lidResult.pn},
                ] as const
              ).map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-4 px-5 py-3">
                  <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
                  <dd className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-xs text-foreground" dir="ltr">
                      {row.value || '—'}
                    </span>
                    {row.value && (
                      <button
                        type="button"
                        aria-label={`${t.account.lidCopy} ${row.label}`}
                        title={`${t.account.lidCopy} ${row.label}`}
                        onClick={() => {
                          void copyTextWithFallback(row.value).then((ok) =>
                            ok
                              ? toast.success(t.account.lidCopiedToast)
                              : toast.error(t.account.lidCopyFailedToast),
                          );
                        }}
                        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        <Copy className="size-3.5" />
                      </button>
                    )}
                  </dd>
                </div>
              ))}
              {!lidResult.lid && !lidResult.pn && (
                <p className="px-5 py-3 text-xs text-muted-foreground">{t.account.lidEmpty}</p>
              )}
            </dl>
          )}

          {lookupMode === 'business' && businessResult && (
            <dl className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">JID</dt>
                <dd className="font-mono text-xs text-foreground" dir="ltr">
                  {businessResult.jid}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">{t.account.businessEmail}</dt>
                <dd className="text-foreground" dir="ltr">
                  {businessResult.email || '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">{t.account.businessAddress}</dt>
                <dd className="text-foreground">{businessResult.address || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <dt className="text-muted-foreground">{t.account.businessCategories}</dt>
                <dd className="text-foreground">
                  {businessResult.categories?.map((c) => c.name).join(' · ') || '—'}
                </dd>
              </div>
              {businessResult.business_hours && businessResult.business_hours.length > 0 && (
                <div className="px-5 py-3.5 text-xs">
                  <p className="mb-2.5 font-medium text-muted-foreground">
                    {t.account.businessHours} ({businessResult.business_hours_timezone || 'UTC'})
                  </p>
                  <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:gap-x-8">
                    {businessResult.business_hours.map((h, i) => (
                      <div
                        key={`${h.day_of_week}-${i}`}
                        className="flex items-center justify-between py-2"
                      >
                        <span className="font-medium text-foreground">{h.day_of_week}</span>
                        <span className="tabular-nums text-muted-foreground" dir="ltr">
                          {h.open_time && h.close_time
                            ? `${h.open_time}–${h.close_time}`
                            : h.mode}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}
