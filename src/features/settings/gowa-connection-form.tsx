import {useState, type FormEvent} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {CheckCircle2, Loader2, PlugZap, Save, X, XCircle} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  createGowaConnection,
  testGowaConnection,
  testSavedGowaConnection,
  updateGowaConnection,
} from '@/api/requests/settings';
import type {GowaConnection, GowaConnectionPatch, GowaProbeResult} from '@/api/contracts/accounts';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {useAuthStore} from '@/stores/auth';
import {Button} from '@/components/ui/button';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

// Stage 6 (multi-gateway): the single-connection form, refactored from the
// old single-gateway `gowa-settings-form.tsx` — same fields, positions and
// styles (URL + Basic Auth + saved-password handling + test + save), plus
// the connection name (required) and the webhook secret (optional,
// password-style). Used by `GowaConnectionsManager` for both add and edit.
//
// Save gate: the save button stays disabled until the CURRENT values test
// successfully — except when editing and only non-credential fields
// (name / webhook secret) changed, which need no gateway probe. The
// explanatory text under the buttons says so.
export function GowaConnectionForm({
  connection,
  canWrite,
  onSaved,
  onCancel,
}: {
  connection?: GowaConnection;
  canWrite: boolean;
  onSaved: (saved: GowaConnection) => void;
  onCancel?: () => void;
}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const setGowaConfigured = useAuthStore((s) => s.setGowaConfigured);
  const [name, setName] = useState(connection?.name ?? '');
  const [gowaUrl, setGowaUrl] = useState(connection?.url ?? '');
  const [gowaUsername, setGowaUsername] = useState(connection?.username ?? '');
  const [gowaPassword, setGowaPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [webhookSecret, setWebhookSecret] = useState('');
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);
  const [probeResult, setProbeResult] = useState<GowaProbeResult | null>(null);
  const [testedFingerprint, setTestedFingerprint] = useState<string | null>(null);

  // The exact credential values the last successful test ran with. The
  // password part is the value itself when typed, 'saved' when the edit
  // keeps the stored one, and '' when cleared / never set.
  const fingerprint = JSON.stringify({
    url: gowaUrl.trim(),
    username: gowaUsername.trim(),
    password: gowaPassword
      ? gowaPassword
      : clearPassword
        ? ''
        : connection?.has_password
          ? 'saved'
          : '',
  });
  const credentialsChanged =
    !connection ||
    gowaUrl.trim() !== connection.url ||
    gowaUsername.trim() !== connection.username ||
    Boolean(gowaPassword) ||
    clearPassword;
  const testedCurrentValues = testedFingerprint === fingerprint;
  const canSave =
    canWrite &&
    Boolean(name.trim()) &&
    Boolean(gowaUrl.trim()) &&
    (!credentialsChanged || testedCurrentValues);

  const saveMutation = useMutation({
    mutationFn: async (): Promise<GowaConnection> => {
      if (!connection) {
        return createGowaConnection({
          name: name.trim(),
          url: gowaUrl.trim(),
          username: gowaUsername.trim(),
          password: gowaPassword || undefined,
          webhook_secret: webhookSecret || undefined,
          enabled: true,
        });
      }
      const patch: GowaConnectionPatch = {};
      if (name.trim() !== connection.name) patch.name = name.trim();
      if (gowaUrl.trim() !== connection.url) patch.url = gowaUrl.trim();
      if (gowaUsername.trim() !== connection.username) patch.username = gowaUsername.trim();
      if (gowaPassword) patch.password = gowaPassword;
      else if (clearPassword) patch.password = '';
      if (webhookSecret) patch.webhook_secret = webhookSecret;
      else if (clearWebhookSecret) patch.webhook_secret = '';
      return updateGowaConnection(connection.id, patch);
    },
    onSuccess: (saved) => {
      toastWithView(t.settings.gateways.savedToast, {
        label: t.scheduled.viewAction,
        to: '/settings',
        navigate,
      });
      setGowaConfigured(true);
      onSaved(saved);
      void queryClient.invalidateQueries({queryKey: ['gowa-connections']});
      void queryClient.invalidateQueries({queryKey: ['devices']});
      void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const testMutation = useMutation({
    mutationFn: async (): Promise<GowaProbeResult> => {
      // A cleared password cannot be probed through the saved-connection
      // route (it merges the stored password for an empty value), so probe
      // the candidate values directly in that case.
      if (connection && !clearPassword) {
        return testSavedGowaConnection(connection.id, {
          url: gowaUrl.trim(),
          username: gowaUsername.trim(),
          password: gowaPassword || undefined,
        });
      }
      return testGowaConnection({
        url: gowaUrl.trim(),
        username: gowaUsername.trim(),
        password: gowaPassword,
      });
    },
    onSuccess: (res) => {
      setProbeResult(res);
      if (res.ok) setTestedFingerprint(fingerprint);
    },
    onError: (err) => {
      setProbeResult({ok: false, devicesCount: 0, error: toApiError(err).message});
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    saveMutation.mutate();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex max-w-2xl flex-col gap-4 rounded-xl border border-border bg-card p-6"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="gateway-connection-name">{t.settings.gateways.nameLabel}</Label>
        <Input
          id="gateway-connection-name"
          data-testid="gateway-form-name"
          placeholder={t.settings.gateways.namePlaceholder}
          value={name}
          disabled={!canWrite}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="gateway-connection-url">{t.settings.gowaUrl}</Label>
        <Input
          id="gateway-connection-url"
          data-testid="gateway-form-url"
          dir="ltr"
          placeholder="http://localhost:3000"
          value={gowaUrl}
          disabled={!canWrite}
          onChange={(e) => setGowaUrl(e.target.value)}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="gateway-connection-user">{t.settings.basicUser}</Label>
          <Input
            id="gateway-connection-user"
            data-testid="gateway-form-user"
            dir="ltr"
            placeholder={t.optional}
            value={gowaUsername}
            disabled={!canWrite}
            onChange={(e) => setGowaUsername(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="gateway-connection-pass">{t.settings.basicPass}</Label>
          <Input
            id="gateway-connection-pass"
            data-testid="gateway-form-pass"
            type="password"
            dir="ltr"
            placeholder={
              connection?.has_password && !clearPassword
                ? t.settings.savedPassPlaceholder
                : t.optional
            }
            value={gowaPassword}
            disabled={!canWrite || clearPassword}
            onChange={(e) => setGowaPassword(e.target.value)}
          />
          {canWrite && connection?.has_password && (
            <label className="mt-1 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={clearPassword}
                onChange={(e) => setClearPassword(e.target.checked)}
              />
              <span>{t.settings.clearSavedPass}</span>
            </label>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="gateway-connection-webhook-secret">
          {t.settings.gateways.webhookSecretLabel}
        </Label>
        <Input
          id="gateway-connection-webhook-secret"
          data-testid="gateway-form-webhook-secret"
          type="password"
          dir="ltr"
          placeholder={
            connection?.has_webhook_secret && !clearWebhookSecret
              ? t.settings.gateways.savedWebhookPlaceholder
              : t.optional
          }
          value={webhookSecret}
          disabled={!canWrite || clearWebhookSecret}
          onChange={(e) => setWebhookSecret(e.target.value)}
        />
        {canWrite && connection?.has_webhook_secret && (
          <label className="mt-1 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={clearWebhookSecret}
              onChange={(e) => setClearWebhookSecret(e.target.checked)}
            />
            <span>{t.settings.gateways.clearSavedWebhook}</span>
          </label>
        )}
      </div>

      {probeResult && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            probeResult.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : 'border-destructive/30 bg-destructive/10 text-destructive'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            {probeResult.ok ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : (
              <XCircle className="size-4 shrink-0" />
            )}
            <span>
              {probeResult.ok
                ? t.settings.testSuccess(probeResult.devicesCount)
                : probeResult.error || t.settings.testFailed}
            </span>
          </div>
          {probeResult.ok && probeResult.info && (
            <p className="mt-1 font-mono text-[11px] opacity-90">
              gowa {probeResult.info.version} · {probeResult.info.os}
            </p>
          )}
        </div>
      )}

      {canWrite && credentialsChanged && !testedCurrentValues && (
        <p className="text-xs text-muted-foreground">{t.settings.gateways.testRequiredHint}</p>
      )}

      {canWrite && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              data-testid="gateway-form-test-btn"
              disabled={testMutation.isPending || !gowaUrl.trim()}
              onClick={() => testMutation.mutate()}
            >
              {testMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <PlugZap className="size-4" />
              )}
              <span>{t.settings.testButton}</span>
            </Button>
            {onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel}>
                <X className="size-4" />
                <span>{t.cancel}</span>
              </Button>
            )}
          </div>

          <Button
            type="submit"
            data-testid="gateway-form-save-btn"
            disabled={!canSave || saveMutation.isPending}
          >
            {saveMutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            <span>{connection ? t.saveChanges : t.settings.saveButton}</span>
          </Button>
        </div>
      )}
    </form>
  );
}
