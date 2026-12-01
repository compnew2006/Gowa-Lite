import {SettingsTabs} from '@/components/settings-tabs';
import {CannedResponsesForm} from '@/features/settings/canned-responses-form';
import {GowaConnectionsManager} from '@/features/settings/gowa-connections-manager';
import {InboxPolicyForm} from '@/features/settings/inbox-policy-form';
import {useI18n} from '@/lib/i18n';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

// VIS-SEP-02 — section order, most-used / most-important first:
// 1. Gowa connections — gates everything (no gateway, no chats) and is
//    the most-checked section; the "no enabled connections" empty state
//    links here. 2. Canned responses — the most frequently edited content
//    after connections (new quick replies arrive with business needs).
// 3. Inbox policy — set-once reply rules, the least revisited section.
// Recorded alternative: policy second by blast radius (it governs every
// reply); rejected because after first setup it is rarely touched, while
// canned replies are edited regularly. The page title sits above the tab
// strip, like the Users / Roles tab pages.
export default function SettingsPage() {
  const {t} = useI18n();
  const canWrite = useAuthStore((s) => hasUserPermission(s.user, 'settings:write'));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground" style={{textWrap: 'balance'}}>
            {t.settings.pageTitle}
          </h1>
          <p className="text-xs text-muted-foreground">{t.settings.pageSubtitle}</p>
        </div>
        <SettingsTabs />
      </div>

      <GowaConnectionsManager canWrite={canWrite} />
      <CannedResponsesForm canWrite={canWrite} />
      <InboxPolicyForm canWrite={canWrite} />
    </div>
  );
}
