import {useRef, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../../shared/gateway-identity.ts';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Camera, Shield, UserRound} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  changeAccountAbout,
  changeAccountAvatar,
  changeAccountPushName,
  fileToImageUpload,
  getAccountPrivacy,
  lookupUserAvatar,
  updateAccountPrivacy,
} from '@/api/client';
import {
  PRIVACY_SETTINGS,
  PRIVACY_SETTING_VALUES,
  isPrivacySettingValue,
  type PrivacySetting,
  type PrivacySettingValue,
  type RegistryDevice,
} from '@/api/types';
import {ContactAvatar} from '@/components/contact-avatar';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {hasUserPermission, useAuthStore} from '@/stores/auth';
import {accountErrorMessage} from './account-display';

export function AccountProfilePanel({
  device,
  onDeviceUpdated,
}: {
  device: RegistryDevice;
  onDeviceUpdated: () => void;
}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const canWriteAccounts = hasUserPermission(user, 'accounts:write');
  // Privacy edits are their own permission: reading the card stays
  // accounts:read, only the selects need accounts:privacy.
  const canEditPrivacy = hasUserPermission(user, 'accounts:privacy');
  const [pushName, setPushName] = useState('');
  const [pushNameError, setPushNameError] = useState(false);
  const [about, setAbout] = useState('');
  const [aboutError, setAboutError] = useState(false);
  const [myAvatarUrl, setMyAvatarUrl] = useState<string | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);

  // Review fix (2.7 residue): the panel reads the (connection, device)
  // pair — device.connection_id is the tag for the privacy key, the
  // avatar invalidations, and every write to this account.
  const connectionId = device.connection_id;
  const privacyQuery = useQuery({
    queryKey: ['account-privacy', connectionId ?? TRANSITIONAL_CONNECTION_ID, device.id],
    queryFn: () => getAccountPrivacy(device.id, connectionId),
    retry: 1,
  });

  const privacyQueryKey = [
    'account-privacy',
    connectionId ?? TRANSITIONAL_CONNECTION_ID,
    device.id,
  ] as const;
  const privacyMutation = useMutation({
    mutationFn: ({setting, value}: {setting: PrivacySetting; value: PrivacySettingValue}) =>
      updateAccountPrivacy(device.id, setting, value, connectionId),
    onSuccess: (data) => {
      // The POST returns every setting — seed the card with it
      // instead of refetching.
      queryClient.setQueryData(privacyQueryKey, data);
      toastWithView(t.account.privacyUpdatedToast, {
        label: t.scheduled.viewAction,
        to: '/account',
        navigate,
      });
    },
    onError: (err) => toast.error(accountErrorMessage(err, t, t.account.privacyUpdateError)),
  });

  const pushNameMutation = useMutation({
    mutationFn: () => changeAccountPushName(device.id, pushName.trim(), connectionId),
    onSuccess: () => {
      toastWithView(t.account.pushNameUpdatedToast, {
        label: t.scheduled.viewAction,
        to: '/account',
        navigate,
      });
      setPushName('');
      onDeviceUpdated();
    },
    onError: (err) => toast.error(accountErrorMessage(err, t, t.account.pushNameUpdateError)),
  });

  const aboutMutation = useMutation({
    mutationFn: () => changeAccountAbout(device.id, about.trim(), connectionId),
    onSuccess: () => {
      toastWithView(t.account.aboutUpdatedToast, {
        label: t.scheduled.viewAction,
        to: '/account',
        navigate,
      });
      setAbout('');
      onDeviceUpdated();
    },
    onError: (err) => toast.error(accountErrorMessage(err, t, t.account.aboutUpdateError)),
  });

  const avatarMutation = useMutation({
    mutationFn: async (file: File) => {
      const payload = await fileToImageUpload(file);
      await changeAccountAvatar(device.id, payload, connectionId);
    },
    onSuccess: () => {
      toastWithView(t.account.avatarUpdatedToast, {
        label: t.scheduled.viewAction,
        to: '/account',
        navigate,
      });
      setMyAvatarUrl(null);
      void queryClient.invalidateQueries({queryKey: ['contact-avatar', connectionId ?? TRANSITIONAL_CONNECTION_ID, device.id]});
    },
    onError: (err) =>
      toast.error(accountErrorMessage(err, t, t.account.avatarUpdateError, t.account.avatarInvalid)),
  });

  const loadMyAvatarMutation = useMutation({
    mutationFn: async () => {
      const target = device.jid || device.phone_number || '';
      if (!target) throw new Error(t.account.noAvatarFound);
      return lookupUserAvatar(device.id, target, false, false, connectionId);
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({queryKey: ['contact-avatar', connectionId ?? TRANSITIONAL_CONNECTION_ID, device.id]});
      if (!res?.url) {
        toast.info(t.account.noAvatarFound);
        setMyAvatarUrl(null);
      } else {
        setMyAvatarUrl(res.url);
      }
    },
    onError: (err) => toast.error(accountErrorMessage(err, t, t.account.avatarLoadError)),
  });

  const privacyData = privacyQuery.data ?? {};
  const privacyEntries = Object.entries(privacyData).filter(
    ([, v]) => v !== undefined && v !== '',
  );
  // Known settings render in contract order; anything else the
  // server returns stays visible read-only below them.
  const extraPrivacyEntries = privacyEntries.filter(
    ([key]) => !(PRIVACY_SETTINGS as string[]).includes(key),
  );
  const pendingPrivacySetting = privacyMutation.isPending
    ? privacyMutation.variables?.setting
    : undefined;
  const title = device.resolved_name || device.alias || device.display_name || device.id;

  return (
    <div className="space-y-5">
      {/* Avatar & Push Name */}
      <div className="space-y-5 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted">
            {myAvatarUrl ? (
              <img
                src={myAvatarUrl}
                alt={title}
                referrerPolicy="no-referrer"
                className="size-full object-cover"
              />
            ) : device.jid || device.phone_number ? (
              <ContactAvatar
                deviceId={device.id}
                connectionId={device.connection_id}
                jid={device.jid || device.phone_number || ''}
                name={title}
                sizeClass="size-16"
                textClass="text-lg"
                eager
              />
            ) : (
              <UserRound className="size-7 text-muted-foreground" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold text-foreground">{title}</p>
            <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" dir="ltr">
              {device.jid || device.phone_number || device.id}
            </p>
            {(canWriteAccounts || device.jid || device.phone_number) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {canWriteAccounts && (
                  <>
                    <input
                      ref={avatarFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) avatarMutation.mutate(file);
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={avatarMutation.isPending}
                      onClick={() => avatarFileInputRef.current?.click()}
                    >
                      <Camera className="size-3.5" />
                      <span>{t.account.uploadAvatar}</span>
                    </Button>
                  </>
                )}
                {(device.jid || device.phone_number) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loadMyAvatarMutation.isPending}
                    onClick={() => loadMyAvatarMutation.mutate()}
                  >
                    {t.account.loadMyAvatar}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {canWriteAccounts && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!pushName.trim()) {
                setPushNameError(true);
                return;
              }
              pushNameMutation.mutate();
            }}
            className="border-t border-border pt-4"
          >
            <Label htmlFor="workspace-push-name-input">{t.account.pushNameLabel}</Label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Input
                id="workspace-push-name-input"
                className="min-w-[200px] flex-1"
                value={pushName}
                onChange={(e) => {
                  setPushName(e.target.value);
                  setPushNameError(false);
                }}
                placeholder={t.account.pushNamePlaceholder}
                aria-invalid={pushNameError || undefined}
                aria-describedby={pushNameError ? 'workspace-push-name-error' : undefined}
              />
              <Button type="submit" disabled={pushNameMutation.isPending}>
                {t.account.updatePushName}
              </Button>
            </div>
            {pushNameError && (
              <p id="workspace-push-name-error" role="alert" className="mt-1.5 text-xs text-destructive">
                {t.account.pushNameRequired}
              </p>
            )}
          </form>
        )}

        {canWriteAccounts && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!about.trim() || [...about.trim()].length > 139) {
                setAboutError(true);
                return;
              }
              aboutMutation.mutate();
            }}
            className="border-t border-border pt-4"
          >
            <Label htmlFor="workspace-about-input">{t.account.aboutLabel}</Label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Input
                id="workspace-about-input"
                className="min-w-[200px] flex-1"
                value={about}
                maxLength={139}
                onChange={(e) => {
                  setAbout(e.target.value);
                  setAboutError(false);
                }}
                placeholder={t.account.aboutPlaceholder}
                aria-invalid={aboutError || undefined}
                aria-describedby={aboutError ? 'workspace-about-error' : undefined}
              />
              <Button type="submit" disabled={aboutMutation.isPending}>
                {t.account.updateAbout}
              </Button>
            </div>
            {aboutError && (
              <p id="workspace-about-error" role="alert" className="mt-1.5 text-xs text-destructive">
                {t.account.aboutRequired}
              </p>
            )}
          </form>
        )}
      </div>

      {/* Privacy Table */}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-5 py-3.5 text-sm font-semibold text-foreground">
          <Shield className="size-4 text-primary" />
          <span>{t.account.privacyTitle}</span>
        </div>

        {privacyQuery.isLoading ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : privacyQuery.error ? (
          <div className="flex flex-wrap items-center gap-2 p-4">
            {toApiError(privacyQuery.error).code === 'DEVICE_NOT_READY' ? (
              // Unlinked/uninitialized slot: a normal state, not a load
              // failure — localized not-ready copy, never the raw
              // server message.
              <p className="text-xs text-muted-foreground">{t.account.privacyNotReady}</p>
            ) : (
              <p role="alert" className="text-xs text-destructive">
                {t.account.privacyLoadError}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={privacyQuery.isFetching}
              onClick={() => void privacyQuery.refetch()}
            >
              {t.refresh}
            </Button>
          </div>
        ) : privacyEntries.length === 0 && !canEditPrivacy ? (
          <p className="p-4 text-xs text-muted-foreground">—</p>
        ) : (
          <>
            {!canEditPrivacy && (
              <p className="border-b border-border px-5 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                {t.account.privacyReadOnlyHint}
              </p>
            )}
            <dl className="divide-y divide-border">
              {PRIVACY_SETTINGS.map((setting) => {
                const value = privacyData[setting];
                const knownValue = isPrivacySettingValue(setting, value) ? value : undefined;
                return (
                  <div
                    key={setting}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 text-xs"
                  >
                    <dt className="text-muted-foreground">
                      {t.account.privacyKeys[setting] || setting}
                    </dt>
                    <dd className="font-medium text-foreground">
                      {canEditPrivacy ? (
                        <select
                          aria-label={t.account.privacyKeys[setting] || setting}
                          data-privacy-setting={setting}
                          className="min-w-[170px] rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
                          value={knownValue ?? ''}
                          disabled={privacyMutation.isPending}
                          onChange={(event) => {
                            const next = event.target.value;
                            if (isPrivacySettingValue(setting, next)) {
                              privacyMutation.mutate({setting, value: next});
                            }
                          }}
                        >
                          {!knownValue && (
                            <option value="" disabled>
                              {value ? t.account.privacyValues[value] || value : '—'}
                            </option>
                          )}
                          {PRIVACY_SETTING_VALUES[setting].map((option) => (
                            <option key={option} value={option}>
                              {t.account.privacyValues[option] || option}
                            </option>
                          ))}
                        </select>
                      ) : (
                        (value && (t.account.privacyValues[value] || value)) || '—'
                      )}
                      {pendingPrivacySetting === setting && (
                        <span className="ms-2 text-[11px] text-muted-foreground">{t.loading}</span>
                      )}
                    </dd>
                  </div>
                );
              })}
              {extraPrivacyEntries.map(([key, value]) => (
                <div
                  key={key}
                  className="flex items-center justify-between gap-4 px-5 py-2.5 text-xs"
                >
                  <dt className="text-muted-foreground">{t.account.privacyKeys[key] || key}</dt>
                  <dd className="font-medium text-foreground">
                    {(value && (t.account.privacyValues[value] || value)) || value}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
    </div>
  );
}
