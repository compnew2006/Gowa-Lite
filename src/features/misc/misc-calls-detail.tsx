import {ArrowLeft, ArrowRight, PhoneOff} from 'lucide-react';
import {RejectCallPanel} from '@/features/accounts/reject-call-panel';
import {useI18n} from '@/lib/i18n';

// Phase 6.2: calls detail moved verbatim from src/pages/misc.tsx (detailNode
// 'calls' branch). The page keeps the mode/device state; this panel only
// renders the header + the shared RejectCallPanel.
export function MiscCallsDetail({
  deviceId,
  deviceName,
  onBack,
}: {
  deviceId: string;
  deviceName: string;
  onBack: () => void;
}) {
  const {lang, t} = useI18n();
  const isRtl = lang === 'ar';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-[58px] shrink-0 items-center gap-2.5 border-b border-border bg-card px-3">
        <button
          type="button"
          onClick={onBack}
          title={t.misc.backToChannels}
          aria-label={t.misc.backToChannels}
          className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground lg:hidden"
        >
          <BackIcon className="size-4" />
        </button>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <PhoneOff className="size-5" />
        </span>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-foreground">
            {t.misc.callRejectTitle}
          </h2>
          <p className="truncate text-[11px] text-muted-foreground">{deviceName}</p>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-2xl">
          <RejectCallPanel deviceId={deviceId} />
        </div>
      </div>
    </div>
  );
}
