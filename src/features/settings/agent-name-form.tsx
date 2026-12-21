import {useEffect, useState, type FormEvent} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Loader2, Save} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {getAgentNameSettings, saveAgentNameSettings} from '@/api/client';
import type {AgentNameFormat, AgentNameMode} from '@/api/types';

import {Button} from '@/components/ui/button';
import {messageQueryKeys} from '@/features/chat/message-query-keys';
import {Switch} from '@/components/ui/switch';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';

// Agent name with the message (owner order 2026-12-21). Same shape
// as the inbox-policy card: the three modes explain themselves on
// the card so the tenant admin can decide from the screen, a load
// failure says so instead of showing defaults as saved, and save
// stays disabled until the real setting arrives.
export function AgentNameForm({canWrite}: {canWrite: boolean}) {
  const queryClient = useQueryClient();
  const {t} = useI18n();
  const navigate = useNavigate();
  const [mode, setMode] = useState<AgentNameMode>('internal');
  const [format, setFormat] = useState<AgentNameFormat>('prefix');
  const [allowSkip, setAllowSkip] = useState(true);

  const settingsQuery = useQuery({
    queryKey: ['agent-name-settings'],
    queryFn: getAgentNameSettings,
  });

  useEffect(() => {
    if (settingsQuery.data) {
      setMode(settingsQuery.data.mode);
      setFormat(settingsQuery.data.format);
      setAllowSkip(settingsQuery.data.allow_skip);
    }
  }, [settingsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () => saveAgentNameSettings({mode, format, allow_skip: allowSkip}),
    onSuccess: (saved) => {
      toastWithView(t.settings.agentNameSavedToast, {
        label: t.scheduled.viewAction,
        to: '/settings/inbox',
        navigate,
      });
      // Publish the saved policy to the shared settings query at
      // once (composer preview + bubble label gate read it), and
      // invalidate every cached message history: the internal
      // label rides inside the messages payload, so without this
      // an open chat keeps showing the old label (or keeps hiding
      // the new one) until the cache goes stale or a reload.
      queryClient.setQueryData(['agent-name-settings'], saved);
      void queryClient.invalidateQueries({queryKey: ['agent-name-settings']});
      void queryClient.invalidateQueries({queryKey: messageQueryKeys.all});
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite) return;
    saveMutation.mutate();
  };

  const modeOptions: Array<{value: AgentNameMode; title: string; desc: string}> = [
    {value: 'off', title: t.settings.agentNameOffTitle, desc: t.settings.agentNameOffDesc},
    {
      value: 'internal',
      title: t.settings.agentNameInternalTitle,
      desc: t.settings.agentNameInternalDesc,
    },
    {
      value: 'customer',
      title: t.settings.agentNameCustomerTitle,
      desc: t.settings.agentNameCustomerDesc,
    },
  ];
  const formatOptions: Array<{value: AgentNameFormat; title: string; desc: string}> = [
    {
      value: 'prefix',
      title: t.settings.agentNamePrefixTitle,
      desc: t.settings.agentNamePrefixDesc,
    },
    {
      value: 'suffix',
      title: t.settings.agentNameSuffixTitle,
      desc: t.settings.agentNameSuffixDesc,
    },
  ];

  const radioCard = (
    name: string,
    value: string,
    checked: boolean,
    title: string,
    desc: string,
    onChange: () => void,
  ) => (
    <label
      key={value}
      className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-2.5 transition-colors ${
        checked ? 'border-primary/60 bg-accent/50' : 'border-border hover:bg-muted/40'
      } ${!canWrite ? 'cursor-default opacity-80' : ''}`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="mt-0.5 shrink-0"
      />
      <div className="min-w-0">
        <p className="text-xs font-semibold text-foreground">{title}</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{desc}</p>
      </div>
    </label>
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="flex w-full flex-col gap-5 rounded-xl border border-border bg-card p-6"
    >
      <div>
        <h2 className="text-base font-bold text-foreground">{t.settings.agentNameTitle}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t.settings.agentNameSubtitle}</p>
      </div>

      {settingsQuery.isError && (
        <div
          data-testid="agent-name-load-error"
          className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs"
        >
          <p className="font-semibold text-destructive">{t.settings.agentNameLoadError}</p>
          <p className="text-muted-foreground">{toApiError(settingsQuery.error).message}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void settingsQuery.refetch()}
            >
              {t.retry}
            </Button>
          </div>
        </div>
      )}

      <fieldset disabled={!canWrite} className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-semibold text-foreground">
          {t.settings.agentNameModeLabel}
        </legend>
        {modeOptions.map((opt) =>
          radioCard('agent_name_mode', opt.value, mode === opt.value, opt.title, opt.desc, () =>
            setMode(opt.value),
          ),
        )}
      </fieldset>

      <fieldset
        disabled={!canWrite || mode !== 'customer'}
        className={`flex flex-col gap-2 ${mode !== 'customer' ? 'opacity-50' : ''}`}
      >
        <legend className="mb-1 text-xs font-semibold text-foreground">
          {t.settings.agentNameFormatLabel}
        </legend>
        {formatOptions.map((opt) =>
          radioCard(
            'agent_name_format',
            opt.value,
            format === opt.value,
            opt.title,
            opt.desc,
            () => setFormat(opt.value),
          ),
        )}
        <div className="flex items-start justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-foreground">
              {t.settings.agentNameAllowSkipTitle}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              {t.settings.agentNameAllowSkipDesc}
            </p>
          </div>
          <Switch
            id="agent-name-allow-skip"
            checked={allowSkip}
            disabled={!canWrite || mode !== 'customer'}
            onCheckedChange={setAllowSkip}
            ariaLabel={t.settings.agentNameAllowSkipTitle}
          />
        </div>
      </fieldset>

      {canWrite && (
        <div className="flex justify-end border-t border-border pt-4">
          <Button
            type="submit"
            disabled={
              saveMutation.isPending ||
              settingsQuery.isLoading ||
              settingsQuery.isError ||
              !settingsQuery.data
            }
          >
            {saveMutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            <span>{t.settings.agentNameSaveBtn}</span>
          </Button>
        </div>
      )}
    </form>
  );
}
