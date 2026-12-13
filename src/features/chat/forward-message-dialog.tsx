import {useEffect, useMemo, useState, type FormEvent} from 'react';
import {TRANSITIONAL_CONNECTION_ID, scopedChatKey} from '../../../shared/gateway-identity.ts';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {AlertTriangle, Forward, Loader2} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {forwardUnifiedMessage} from '@/api/client';
import type {MessageInfo} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {chatDisplayName, displayPhoneFromJid, formatJidPhone} from '@/features/chat/display-name';
import {messageQueryKeys} from '@/features/chat/message-query-keys';
import {forwardPressScope, getPressKey, releasePressKey} from '@/features/chat/send-press-keys';
import {createUnifiedChatsQueryOptions} from '@/features/chat/inbox-queries';
import {UNIFIED_CHATS_QUERY_PREFIX} from '@/features/chat/inbox-query-keys';
import {isCallMessage} from '@/lib/chat-preview';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildConversationDeepLink} from '@/lib/deep-links';
import {toWhatsAppJid} from '@/lib/phone';

export function ForwardMessageDialog({
  open,
  onOpenChange,
  message,
  sourceDeviceId,
  sourceChatJid,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  message: MessageInfo | null;
  sourceDeviceId: string;
  sourceChatJid: string;
}) {
  const {t} = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [targetDeviceId, setTargetDeviceId] = useState(sourceDeviceId);
  const [recipient, setRecipient] = useState('');
  const [selectedRecentJid, setSelectedRecentJid] = useState('');
  const [error, setError] = useState<string | null>(null);

  const chatsQuery = useQuery({
    ...createUnifiedChatsQueryOptions({options: {staleTime: 20_000}}),
    enabled: open,
  });

  const accounts = useMemo(() => chatsQuery.data?.accounts ?? [], [chatsQuery.data?.accounts]);
  const recentChats = useMemo(
    () =>
      (chatsQuery.data?.data ?? []).filter(
        (c) => c.device_id === targetDeviceId && !(c.device_id === sourceDeviceId && c.jid === sourceChatJid),
      ),
    [chatsQuery.data?.data, sourceChatJid, sourceDeviceId, targetDeviceId],
  );

  useEffect(() => {
    if (!open) return;
    const sourceAcc = accounts.find((a) => a.id === sourceDeviceId);
    const preferred =
      (sourceAcc && sourceAcc.state === 'logged_in' ? sourceAcc.id : undefined) ||
      accounts.find((a) => a.state === 'logged_in')?.id ||
      sourceDeviceId;
    setTargetDeviceId(preferred);
    setRecipient('');
    setSelectedRecentJid('');
    setError(null);
  }, [accounts, open, sourceDeviceId]);

  const selectedAccount = accounts.find((a) => a.id === targetDeviceId);
  const isTargetOffline = Boolean(selectedAccount && selectedAccount.state !== 'logged_in');

  const forwardMutation = useMutation({
    mutationFn: (payload: {targetDeviceId: string; targetJid: string; idempotencyKey: string; scope: string}) => {
      if (!message) throw new Error('No message selected');
      return forwardUnifiedMessage(sourceDeviceId, sourceChatJid, message.id, {
        target_device_id: payload.targetDeviceId,
        target_jid: payload.targetJid,
        content: message.content,
        media_type: message.media_type,
        filename: message.filename,
        url: message.url,
        // Review fix 1 — the press's key, minted once in handleSubmit
        // so a retry of this press reuses it.
        idempotency_key: payload.idempotencyKey,
      });
    },
    onSuccess: (res, vars) => {
      // Review fix 1 — an 'unknown' forward may or may not have gone
      // out: say so instead of the plain forwarded toast.
      const isUnknown = (res as {status?: string} | undefined)?.status === 'unknown';
      const text = isUnknown ? t.chats.sendStatusUnknown : t.chats.forwardedToast;
      // F-NEW-1 — keep the retained key on `unknown` (the dialog
      // closes, but the module-level store survives: re-forwarding
      // the same message to the same target replays `unknown`
      // instead of forwarding twice). A confirmed forward releases
      // it, so forwarding the same message again is a new forward.
      if (!isUnknown) releasePressKey(vars.scope);
      toastWithView(text, {
        label: t.scheduled.viewAction,
        to: buildConversationDeepLink(vars.targetDeviceId, vars.targetJid),
        navigate,
      });
      void queryClient.invalidateQueries({
        queryKey: messageQueryKeys.chat(TRANSITIONAL_CONNECTION_ID, vars.targetDeviceId, vars.targetJid),
      });
      void queryClient.invalidateQueries({queryKey: UNIFIED_CHATS_QUERY_PREFIX});
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(toApiError(err).message);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!message || !targetDeviceId || forwardMutation.isPending) return;
    const jid = selectedRecentJid || toWhatsAppJid(recipient);
    if (!jid || jid.endsWith('@newsletter')) {
      setError(t.chats.forwardInvalidRecipient);
      return;
    }
    // F-NEW-1 — the press key is retained per forward draft (source
    // message + target): a manual re-forward after a timeout reuses
    // the original key instead of minting a fresh UUID.
    const scope = forwardPressScope(sourceDeviceId, sourceChatJid, message.id, targetDeviceId, jid);
    forwardMutation.mutate({targetDeviceId, targetJid: jid, idempotencyKey: getPressKey(scope), scope});
  };

  const previewText = message
    ? isCallMessage(message.content, message.media_type)
      ? t.chats.mediaLabels.call
      : message.content?.trim() ||
        message.filename ||
        t.chats.mediaLabels[message.media_type] ||
        t.messageFallback
    : '';

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t.chats.forwardTitle}
      description={t.chats.forwardDesc}
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {previewText && (
          <div className="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
            <p className="line-clamp-3 text-foreground/90">{previewText}</p>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="forward-account">{t.chats.forwardTargetAccount}</Label>
          <select
            id="forward-account"
            value={targetDeviceId}
            onChange={(event) => {
              setTargetDeviceId(event.target.value);
              setSelectedRecentJid('');
            }}
            disabled={accounts.length === 0 || forwardMutation.isPending}
            className="flex h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          >
            {accounts.length === 0 ? (
              <option value={sourceDeviceId}>{sourceDeviceId}</option>
            ) : (
              accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.display_name}
                  {acc.state !== 'logged_in' ? ` ${t.chats.offlineTag}` : ''}
                </option>
              ))
            )}
          </select>
        </div>

        {recentChats.length > 0 && (
          <div className="space-y-1.5">
            <Label id="forward-recent-chat-label">{t.chats.forwardRecentChatsLabel}</Label>
            {/* A native <select> clips the closed value at 390px — the
                unnamed label plus its labelled identifier never fits one
                line. Wrapping radio rows show the label and the
                identifier in full at any width (wasla PR #99 retest). */}
            <div
              role="radiogroup"
              aria-labelledby="forward-recent-chat-label"
              className="max-h-56 space-y-1.5 overflow-y-auto pe-0.5"
            >
              {recentChats.map((chat) => {
                const label = chatDisplayName(chat, t.chats.unknownContact);
                const phone = displayPhoneFromJid(chat.jid);
                const selected = selectedRecentJid === chat.jid;
                return (
                  <button
                    key={scopedChatKey(TRANSITIONAL_CONNECTION_ID, chat.device_id, chat.jid)}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={forwardMutation.isPending}
                    onClick={() => {
                      setSelectedRecentJid(chat.jid);
                      setRecipient(phone || label);
                      if (error) setError(null);
                    }}
                    className={`block w-full rounded-lg border px-3 py-2 text-start text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 ${
                      selected
                        ? 'border-primary bg-primary/5 text-foreground'
                        : 'border-input bg-background text-foreground hover:bg-muted/50'
                    }`}
                  >
                    <bdi className="block break-words font-medium">{label}</bdi>
                    {phone ? (
                      phone !== label && (
                        <span dir="ltr" className="block break-all text-xs text-muted-foreground">
                          {phone}
                        </span>
                      )
                    ) : (
                      // No phone (@lid): the identifier appears once,
                      // under its Chat ID label, so unnamed chats stay
                      // tellable apart — never as the name or a phone.
                      <span className="block break-all text-xs text-muted-foreground">
                        {t.chats.contactJidLabel}:{' '}
                        <bdi dir="ltr">{formatJidPhone(chat.jid)}</bdi>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="forward-recipient">{t.chats.forwardTargetRecipient}</Label>
          <Input
            id="forward-recipient"
            dir="auto"
            autoFocus
            value={recipient}
            onChange={(event) => {
              setRecipient(event.target.value);
              setSelectedRecentJid('');
              if (error) setError(null);
            }}
            placeholder={t.chats.forwardRecipientPlaceholder}
            disabled={forwardMutation.isPending}
            required
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        {isTargetOffline && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span>{t.chats.accountCurrentlyOffline}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={forwardMutation.isPending}
          >
            {t.cancel}
          </Button>
          <Button
            type="submit"
            disabled={!targetDeviceId || !recipient.trim() || isTargetOffline || forwardMutation.isPending}
          >
            {forwardMutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Forward className="size-4" />
            )}
            <span>{t.chats.forwardSubmit}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
