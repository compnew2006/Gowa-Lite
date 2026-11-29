import {useCallback, useEffect, useRef, useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {fetchAuthorizedBlobUrl, getDeviceStatus, loginDeviceQr} from '@/api/client';
import type {LoginQr, RegistryDevice} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {QrPairingController} from '@/features/accounts/qr-pairing-controller';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {onWsEvent} from '@/lib/events';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

const STATUS_POLL_MS = 3_000;

// Every QR request makes GOWA disconnect the WhatsApp client and start a fresh
// pairing session, invalidating the code on screen. All request timing lives in
// QrPairingController (one request per session / expiry / retry, never per
// render or per second); this component is only a thin adapter around it.
export function LoginQrDialog({
  device,
  onOpenChange,
}: {
  device: RegistryDevice | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const [qr, setQr] = useState<LoginQr | null>(null);
  const [qrBlobUrl, setQrBlobUrl] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const deviceId = device?.id ?? null;
  const succeededRef = useRef(false);

  // Latest-callback refs: the parent passes a fresh inline `onOpenChange` on
  // every render (accounts.tsx), and the open effect must NOT re-run because
  // of it — the same trap Dialog.tsx already guards with `onOpenChangeRef`.
  // Translation strings go through refs for the same reason.
  const onOpenChangeRef = useRef(onOpenChange);
  const linkedToastRef = useRef(t.accounts.linkedSuccessToast);
  const alreadyLoggedInRef = useRef(t.accounts.alreadyLoggedIn);
  const viewActionRef = useRef(t.scheduled.viewAction);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
    linkedToastRef.current = t.accounts.linkedSuccessToast;
    alreadyLoggedInRef.current = t.accounts.alreadyLoggedIn;
    viewActionRef.current = t.scheduled.viewAction;
  });

  const controllerRef = useRef<QrPairingController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new QrPairingController(
      (id) => loginDeviceQr(id),
      {
        onQr: (next) => {
          setRetrying(false);
          setError(null);
          setQr(next);
        },
        onError: ({error: err, willRetry}) => {
          const apiErr = toApiError(err);
          setError(
            apiErr.code === 'ALREADY_LOGGED_IN'
              ? alreadyLoggedInRef.current
              : apiErr.message,
          );
          setRetrying(willRetry);
        },
        onTick: (left) => setSecondsLeft(left),
      },
      undefined,
      undefined,
      (err) => toApiError(err).code !== 'ALREADY_LOGGED_IN',
    );
  }

  const succeed = useCallback(() => {
    if (succeededRef.current) return;
    succeededRef.current = true;
    toastWithView(linkedToastRef.current, {
      label: viewActionRef.current,
      to: '/accounts',
      navigate,
    });
    void queryClient.invalidateQueries({queryKey: ['devices']});
    void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
    onOpenChangeRef.current(false);
  }, [navigate, queryClient]);

  useEffect(() => {
    if (!deviceId) return;
    succeededRef.current = false;
    setQr(null);
    setQrBlobUrl(null);
    setError(null);
    setRetrying(false);
    setSecondsLeft(0);
    controllerRef.current?.start(deviceId);

    const poll = window.setInterval(() => {
      void getDeviceStatus(deviceId)
        .then((st) => {
          if (st.is_logged_in) succeed();
        })
        .catch(() => undefined);
    }, STATUS_POLL_MS);

    const offLogin = onWsEvent((event) => {
      if (event.code !== 'LOGIN_SUCCESS') return;
      void getDeviceStatus(deviceId)
        .then((st) => {
          if (st.is_logged_in) succeed();
        })
        .catch(() => undefined);
    });

    return () => {
      window.clearInterval(poll);
      offLogin();
      controllerRef.current?.stop();
    };
  }, [deviceId, succeed]);

  useEffect(() => {
    if (!deviceId || !qr?.qr_link) {
      setQrBlobUrl(null);
      return;
    }
    let active = true;
    let objectUrl = '';
    void fetchAuthorizedBlobUrl(qr.qr_link)
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setQrBlobUrl(url);
      })
      .catch((err) => {
        if (active) setError(toApiError(err).message);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [deviceId, qr?.qr_link]);

  return (
    <Dialog
      open={device !== null}
      onOpenChange={onOpenChange}
      title={t.accounts.qrTitle}
      description={
        device ? t.accounts.qrDesc(device.resolved_name || device.id) : undefined
      }
      className="sm:max-w-sm"
    >
      <div className="flex flex-col items-center gap-3 py-2">
        {error ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <p className="text-sm text-destructive">{error}</p>
            {retrying ? (
              <p className="text-xs text-muted-foreground">{t.accounts.qrRetrying}</p>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => controllerRef.current?.refresh()}
            >
              {t.accounts.qrRetryNow}
            </Button>
          </div>
        ) : qrBlobUrl ? (
          <>
            <img
              src={qrBlobUrl}
              alt={t.accounts.qrAlt}
              referrerPolicy="no-referrer"
              className="size-64 rounded-lg border border-border bg-white p-2"
            />
            <p className="text-xs text-muted-foreground tabular-nums">
              {t.accounts.qrRefreshIn(secondsLeft)}
            </p>
          </>
        ) : (
          <div className="flex size-64 items-center justify-center rounded-lg border border-border bg-muted/30">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>
    </Dialog>
  );
}
