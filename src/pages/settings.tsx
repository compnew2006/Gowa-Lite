import {useState} from 'react';
import {Link} from 'react-router-dom';
import {Plus} from 'lucide-react';
import {SettingsTabs} from '@/components/settings-tabs';
import {useDevicesQuery} from '@/components/device-selector-bar';
import {Label} from '@/components/ui/label';
import {AccountBusinessHoursPanel} from '@/features/accounts/account-business-hours-panel';
import {CannedResponsesForm} from '@/features/settings/canned-responses-form';
import {GowaConnectionsManager} from '@/features/settings/gowa-connections-manager';
import {AgentNameForm} from '@/features/settings/agent-name-form';
import {InboxPolicyForm} from '@/features/settings/inbox-policy-form';
import {useI18n} from '@/lib/i18n';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

export type SettingsSection = 'servers' | 'canned' | 'business-hours' | 'inbox';

// PR25 (D26, UI item 4): one settings section per screen, arranged by
// task — canned replies and inbox policy are NOT inside the gateway
// connection any more. The section lives in the route
// (/settings, /settings/canned, /settings/business-hours,
// /settings/inbox) so back/refresh keep the open section. Clear
// section title, one primary button per screen (each form's own),
// centred column on desktop, one column on mobile.
export default function SettingsPage({section = 'servers'}: {section?: SettingsSection}) {
  const {t} = useI18n();
  const canWrite = useAuthStore((s) => hasUserPermission(s.user, 'settings:write'));
  const copy =
    section === 'business-hours' ? t.settings.sections.businessHours : t.settings.sections[section];

  return (
    <div data-testid="settings-section" className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground" style={{textWrap: 'balance'}}>
            {copy.title}
          </h1>
          <p className="text-xs text-muted-foreground">{copy.subtitle}</p>
        </div>
        <SettingsTabs />
      </div>

      {section === 'servers' && <GowaConnectionsManager canWrite={canWrite} />}
      {section === 'canned' && <CannedResponsesForm canWrite={canWrite} />}
      {section === 'inbox' && (
        <>
          <InboxPolicyForm canWrite={canWrite} />
          <AgentNameForm canWrite={canWrite} />
        </>
      )}
      {section === 'business-hours' && <BusinessHoursSection />}
    </div>
  );
}

// Business hours belong to one WhatsApp account (the same panel the
// account workspace shows) — pick the account, then edit its hours.
// Gated by accounts:write at the route/tab, exactly as in the workspace.
function BusinessHoursSection() {
  const {t} = useI18n();
  const {data: devices = [], isLoading} = useDevicesQuery();
  const [pickedKey, setPickedKey] = useState('');
  const device =
    devices.find((d) => `${d.connection_id ?? ''}::${d.id}` === pickedKey) ?? devices[0];

  if (!isLoading && devices.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card p-4">
        <p className="text-sm text-muted-foreground">{t.settings.businessHoursNoAccounts}</p>
        <Link
          to="/accounts"
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Plus className="size-4" />
          <span>{t.settings.businessHoursAddAccount}</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="business-hours-account">{t.settings.businessHoursAccountLabel}</Label>
        <select
          id="business-hours-account"
          data-testid="business-hours-account"
          className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:max-w-sm"
          value={device ? `${device.connection_id ?? ''}::${device.id}` : ''}
          onChange={(e) => setPickedKey(e.target.value)}
        >
          {devices.map((d) => (
            <option key={`${d.connection_id ?? ''}::${d.id}`} value={`${d.connection_id ?? ''}::${d.id}`}>
              {d.resolved_name || d.display_name || d.id}
            </option>
          ))}
        </select>
      </div>
      {device && (
        <AccountBusinessHoursPanel
          key={`${device.connection_id ?? ''}::${device.id}`}
          deviceId={device.id}
          connectionId={device.connection_id}
          canWrite
        />
      )}
    </div>
  );
}
