import {useCallback, useRef, useState} from 'react';
import {useMutation} from '@tanstack/react-query';
import {
  lookupBusinessProfile,
  lookupUserAvatar,
  lookupUserCheck,
  lookupUserInfo,
} from '@/api/client';
import type {
  AvatarResponse,
  BusinessProfileResponse,
  CheckResponse,
  UserInfoResponse,
} from '@/api/types';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {accountErrorMessage} from './account-display';
import {normalizeSearchInput} from '@/lib/phone';
import {isBusinessProfileNotFoundCode} from '../../../shared/business-profile.ts';

export type AccountLookupMode = 'info' | 'check' | 'avatar' | 'business';

// Phase 6.2: lookup state + mutation moved verbatim from src/pages/account.tsx.
// The page keeps the device/contacts sidebar; this hook owns the detail side.
export function useAccountLookup(deviceId: string) {
  const {t} = useI18n();
  const [lookupMode, setLookupMode] = useState<AccountLookupMode>('info');
  const [isPreviewAvatar, setIsPreviewAvatar] = useState(false);
  const [isCommunityAvatar, setIsCommunityAvatar] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [businessNotFound, setBusinessNotFound] = useState(false);
  const [userInfoResult, setUserInfoResult] = useState<UserInfoResponse | null>(null);
  const [checkResult, setCheckResult] = useState<CheckResponse | null>(null);
  const [avatarResult, setAvatarResult] = useState<AvatarResponse | null>(null);
  const [businessResult, setBusinessResult] = useState<BusinessProfileResponse | null>(null);

  const latestLookupRef = useRef({deviceId: '', mode: 'info' as AccountLookupMode, target: ''});

  const resetResults = useCallback(() => {
    setLookupError(null);
    setBusinessNotFound(false);
    setUserInfoResult(null);
    setCheckResult(null);
    setAvatarResult(null);
    setBusinessResult(null);
  }, []);

  const lookupMutation = useMutation({
    mutationFn: async ({
      targetDeviceId,
      targetMode,
      rawTarget,
      preview,
      community,
    }: {
      targetDeviceId: string;
      targetMode: AccountLookupMode;
      rawTarget: string;
      preview: boolean;
      community: boolean;
    }) => {
      const normalized = normalizeSearchInput(rawTarget) || rawTarget.trim();
      if (targetMode === 'info') {
        return {
          targetDeviceId,
          targetMode,
          rawTarget,
          data: await lookupUserInfo(targetDeviceId, normalized),
        };
      }
      if (targetMode === 'check') {
        return {
          targetDeviceId,
          targetMode,
          rawTarget,
          data: await lookupUserCheck(targetDeviceId, normalized),
        };
      }
      if (targetMode === 'avatar') {
        return {
          targetDeviceId,
          targetMode,
          rawTarget,
          data: await lookupUserAvatar(targetDeviceId, normalized, preview, community),
        };
      }
      return {
        targetDeviceId,
        targetMode,
        rawTarget,
        data: await lookupBusinessProfile(targetDeviceId, normalized),
      };
    },
    onMutate: (vars) => {
      latestLookupRef.current = {
        deviceId: vars.targetDeviceId,
        mode: vars.targetMode,
        target: vars.rawTarget,
      };
      resetResults();
    },
    onSuccess: (res) => {
      const latest = latestLookupRef.current;
      if (
        res.targetDeviceId !== latest.deviceId ||
        res.targetMode !== latest.mode ||
        res.rawTarget !== latest.target
      ) {
        return;
      }
      if (res.targetMode === 'info') setUserInfoResult(res.data as UserInfoResponse);
      else if (res.targetMode === 'check') setCheckResult(res.data as CheckResponse);
      else if (res.targetMode === 'avatar') setAvatarResult(res.data as AvatarResponse);
      else setBusinessResult(res.data as BusinessProfileResponse);
    },
    onError: (err, vars) => {
      const latest = latestLookupRef.current;
      if (
        vars.targetDeviceId !== latest.deviceId ||
        vars.targetMode !== latest.mode ||
        vars.rawTarget !== latest.target
      ) {
        return;
      }
      const apiErr = toApiError(err);
      // A personal number has no business profile: show an informative
      // empty state instead of the red server-error box. Real server
      // errors still use the error box below.
      if (vars.targetMode === 'business' && isBusinessProfileNotFoundCode(apiErr.code)) {
        setBusinessNotFound(true);
        return;
      }
      setLookupError(accountErrorMessage(err, t, t.account.lookupError));
    },
  });

  const runLookup = useCallback(
    (
      rawTarget: string,
      modeOverride?: AccountLookupMode,
      previewOverride?: boolean,
      communityOverride?: boolean,
    ) => {
      const trimmed = rawTarget.trim();
      if (!trimmed) {
        // Never fail silently: an empty target shows the localized
        // required message instead of resetting the panel.
        setLookupError(t.account.lookupTargetRequired);
        return;
      }
      if (!deviceId) return;
      const mode = modeOverride ?? lookupMode;
      lookupMutation.mutate({
        targetDeviceId: deviceId,
        targetMode: mode,
        rawTarget: trimmed,
        preview: previewOverride ?? isPreviewAvatar,
        community: communityOverride ?? isCommunityAvatar,
      });
    },
    [deviceId, isCommunityAvatar, isPreviewAvatar, lookupMode, lookupMutation, t],
  );

  // Called when the sidebar switches device: the in-flight lookup belongs
  // to the old device, so the guard ref is reset and results cleared.
  const resetForDevice = useCallback(
    (nextDeviceId: string) => {
      latestLookupRef.current = {deviceId: nextDeviceId, mode: lookupMode, target: ''};
      resetResults();
    },
    [lookupMode, resetResults],
  );

  return {
    lookupMode,
    setLookupMode,
    isPreviewAvatar,
    setIsPreviewAvatar,
    isCommunityAvatar,
    setIsCommunityAvatar,
    lookupError,
    businessNotFound,
    userInfoResult,
    checkResult,
    avatarResult,
    businessResult,
    lookupMutation,
    runLookup,
    clearLookupError: useCallback(() => setLookupError(null), []),
    resetResults,
    resetForDevice,
  };
}

export type AccountLookup = ReturnType<typeof useAccountLookup>;
