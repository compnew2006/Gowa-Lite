import {useEffect, useMemo, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID, scopedChatKey, scopedDeviceKey} from '../../../shared/gateway-identity.ts';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Lock,
  LogOut,
  Megaphone,
} from 'lucide-react';
import {toast} from 'sonner';
import {useNavigate} from 'react-router-dom';
import {
  actOnGroupParticipants,
  decideGroupParticipantRequests,
  exportGroupParticipantsCsv,
  fileToImageUpload,
  getGroupInfo,
  getGroupInviteLink,
  leaveGroup,
  listGroupParticipantRequests,
  listGroupParticipants,
  setGroupAnnounce,
  setGroupJoinApproval,
  setGroupLocked,
  setGroupMemberAddMode,
  setGroupName,
  setGroupPhoto,
  setGroupTopic,
} from '@/api/client';
import type {UnifiedChat, UnifiedGroupItem} from '@/api/types';
import {ContactAvatar} from '@/components/contact-avatar';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {accountDotTone, shortAccountWidgetLabel} from '@/features/accounts/account-display';
import {MessageView} from '@/features/chat/message-view';
import {GroupOverviewPanel} from '@/features/groups/group-overview-panel';
import {GroupParticipantsPanel} from '@/features/groups/group-participants-panel';
import {GroupSettingsPanel} from '@/features/groups/group-settings-panel';
import {copyTextWithFallback} from '@/lib/clipboard';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildGroupDeepLink} from '@/lib/deep-links';
import {cn} from '@/lib/utils';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

export function GroupWorkspacePanel({
  item,
  onBack,
  onChanged,
}: {
  item: UnifiedGroupItem;
  onBack: () => void;
  onChanged: () => void;
}) {
  const {lang, t} = useI18n();
  const navigate = useNavigate();
  const isRtl = lang === 'ar';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canManageGroups = hasUserPermission(user, 'groups:manage');
  const deviceId = item.device_id;
  // Task 2.7 (U13): the workspace is the (connection, device) pair's
  // group — the same device id on two gateways shows two different
  // groups under one bare id.
  const connectionId = item.connection_id ?? '';
  const groupId = item.jid;

  const [tab, setTab] = useState<'messages' | 'overview' | 'participants' | 'settings'>('messages');
  const [inviteLink, setInviteLink] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [addParticipantsRaw, setAddParticipantsRaw] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [topicInput, setTopicInput] = useState('');

  const infoQuery = useQuery({
    queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId],
    queryFn: () => getGroupInfo(deviceId, groupId, connectionId),
    enabled: Boolean(deviceId && groupId),
    retry: 1,
  });

  const activeGroup = infoQuery.data ?? item.group;

  const groupAsChat = useMemo<UnifiedChat>(
    () => ({
      jid: groupId,
      name: activeGroup.Name || item.name || groupId,
      last_message_time: activeGroup.GroupCreated || '',
      ephemeral_expiration: activeGroup.IsEphemeral ? 1 : 0,
      created_at: activeGroup.GroupCreated || '',
      updated_at: activeGroup.GroupCreated || '',
      archived: false,
      device_id: deviceId,
      device_display_name: item.device_display_name,
      device_state: item.device_state,
      unread_count: item.unread_count,
    }),
    [
      activeGroup.GroupCreated,
      activeGroup.IsEphemeral,
      activeGroup.Name,
      deviceId,
      groupId,
      item.device_display_name,
      item.device_state,
      item.name,
      item.unread_count,
    ],
  );

  useEffect(() => {
    setTab('messages');
    setInviteLink('');
    setCopiedLink(false);
    setAddParticipantsRaw('');
    setLeaveConfirmOpen(false);
  }, [deviceId, groupId]);

  useEffect(() => {
    setNameInput(activeGroup.Name || '');
    setTopicInput(activeGroup.Topic || '');
  }, [activeGroup]);

  const participantsQuery = useQuery({
    queryKey: ['group-participants', scopedDeviceKey(connectionId, deviceId), groupId],
    queryFn: () => listGroupParticipants(deviceId, groupId, connectionId),
    enabled: Boolean(deviceId && groupId && tab === 'participants'),
    retry: 1,
  });

  const requestsQuery = useQuery({
    queryKey: ['group-requests', scopedDeviceKey(connectionId, deviceId), groupId],
    queryFn: () => listGroupParticipantRequests(deviceId, groupId, connectionId),
    enabled: Boolean(deviceId && groupId && tab === 'participants'),
    retry: false,
  });

  const inviteLinkMutation = useMutation({
    mutationFn: (reset: boolean) => getGroupInviteLink(deviceId, groupId, reset, connectionId),
    onSuccess: (res, reset) => {
      setInviteLink(res.invite_link || '');
      if (reset)
        toastWithView(t.groups.inviteLinkResetToast, {
          label: t.scheduled.viewAction,
          to: buildGroupDeepLink(deviceId, groupId, connectionId),
          navigate,
        });
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const leaveMutation = useMutation({
    mutationFn: () => leaveGroup(deviceId, groupId),
    onSuccess: () => {
      toastWithView(t.groups.leftToast, {
        label: t.scheduled.viewAction,
        to: '/groups',
        navigate,
      });
      setLeaveConfirmOpen(false);
      onChanged();
      onBack();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const participantActionMutation = useMutation({
    mutationFn: ({
      action,
      participants,
    }: {
      action: 'add' | 'remove' | 'promote' | 'demote';
      participants: string[];
    }) => actOnGroupParticipants(deviceId, action, {group_id: groupId, participants}),
    onSuccess: (_res, vars) => {
      if (vars.action === 'add') {
        toastWithView(t.groups.participantsAddedToast, {
          label: t.scheduled.viewAction,
          to: buildGroupDeepLink(deviceId, groupId, connectionId),
          navigate,
        });
        setAddParticipantsRaw('');
      } else if (vars.action === 'promote') {
        toastWithView(t.groups.promotedToast, {
          label: t.scheduled.viewAction,
          to: buildGroupDeepLink(deviceId, groupId, connectionId),
          navigate,
        });
      } else if (vars.action === 'demote') {
        toastWithView(t.groups.demotedToast, {
          label: t.scheduled.viewAction,
          to: buildGroupDeepLink(deviceId, groupId, connectionId),
          navigate,
        });
      } else {
        toastWithView(t.groups.removedToast, {
          label: t.scheduled.viewAction,
          to: buildGroupDeepLink(deviceId, groupId, connectionId),
          navigate,
        });
      }
      void queryClient.invalidateQueries({queryKey: ['group-participants', scopedDeviceKey(connectionId, deviceId), groupId]});
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const decideRequestMutation = useMutation({
    mutationFn: ({decision, jid}: {decision: 'approve' | 'reject'; jid: string}) =>
      decideGroupParticipantRequests(deviceId, decision, {group_id: groupId, participants: [jid]}),
    onSuccess: (_res, vars) => {
      toastWithView(vars.decision === 'approve' ? t.groups.requestApprovedToast : t.groups.requestRejectedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-requests', scopedDeviceKey(connectionId, deviceId), groupId]});
      void queryClient.invalidateQueries({queryKey: ['group-participants', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const exportCsvMutation = useMutation({
    mutationFn: () => exportGroupParticipantsCsv(deviceId, groupId),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `participants-${groupId.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
      toast.success(t.groups.exportedToast);
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const nameMutation = useMutation({
    mutationFn: () => setGroupName(deviceId, groupId, nameInput.trim()),
    onSuccess: () => {
      toastWithView(t.groups.nameUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const topicMutation = useMutation({
    mutationFn: () => setGroupTopic(deviceId, groupId, topicInput),
    onSuccess: () => {
      toastWithView(t.groups.topicUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const photoMutation = useMutation({
    mutationFn: async (file?: File) => {
      if (file) {
        const upload = await fileToImageUpload(file);
        await setGroupPhoto(deviceId, groupId, upload);
      } else {
        await setGroupPhoto(deviceId, groupId);
      }
    },
    onSuccess: () => {
      toastWithView(t.groups.photoUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['contact-avatar', connectionId, deviceId, groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const lockedMutation = useMutation({
    mutationFn: (locked: boolean) => setGroupLocked(deviceId, groupId, locked),
    onSuccess: () => {
      toastWithView(t.groups.settingUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const announceMutation = useMutation({
    mutationFn: (announce: boolean) => setGroupAnnounce(deviceId, groupId, announce),
    onSuccess: () => {
      toastWithView(t.groups.settingUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const joinApprovalMutation = useMutation({
    mutationFn: (joinApproval: boolean) => setGroupJoinApproval(deviceId, groupId, joinApproval),
    onSuccess: () => {
      toastWithView(t.groups.settingUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const memberAddModeMutation = useMutation({
    mutationFn: (mode: 'admin_add' | 'all_member_add') =>
      setGroupMemberAddMode(deviceId, groupId, mode),
    onSuccess: () => {
      toastWithView(t.groups.settingUpdatedToast, {
        label: t.scheduled.viewAction,
        to: buildGroupDeepLink(deviceId, groupId, connectionId),
        navigate,
      });
      void queryClient.invalidateQueries({queryKey: ['group-info', scopedDeviceKey(connectionId, deviceId), groupId]});
      onChanged();
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const handleCopyInviteLink = async () => {
    if (!inviteLink) return;
    const ok = await copyTextWithFallback(inviteLink);
    if (ok) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } else {
      toast.error(t.chats.copyFailedToast);
    }
  };

  const participantList = participantsQuery.data?.participants ?? [];
  const memberCount = Math.max(
    participantList.length,
    activeGroup.ParticipantCount ?? 0,
    activeGroup.Participants?.length ?? 0,
    item.participant_count ?? 0,
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Sticky Group Workspace Header matching MessageViewHeader */}
      <header className="flex h-[58px] shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            title={t.groups.backToDirectory}
            aria-label={t.groups.backToDirectory}
            className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground lg:hidden"
          >
            <BackIcon className="size-4" />
          </button>

          <ContactAvatar
            deviceId={deviceId}
            connectionId={connectionId}
            jid={groupId}
            name={activeGroup.Name || groupId}
            sizeClass="size-10"
            eager
          />

          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">
              {activeGroup.Name || groupId}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-foreground/90">
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', accountDotTone(deviceId))}
                />
                <span className="truncate">{shortAccountWidgetLabel(item.device_display_name)}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-medium tabular-nums text-foreground">
                {t.groups.membersCount(memberCount)}
              </span>
              {activeGroup.IsLocked && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                    <Lock className="size-3" /> {t.groups.lockedLabel}
                  </span>
                </>
              )}
              {activeGroup.IsAnnounce && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
                    <Megaphone className="size-3" /> {t.groups.announceLabel}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {canManageGroups && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            onClick={() => setLeaveConfirmOpen(true)}
          >
            <LogOut className="size-3.5" />
            <span className="hidden sm:inline">{t.groups.leaveGroup}</span>
          </Button>
        )}
      </header>

      {/* Tabs Bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-card/60 px-4 py-2">
        {(
          [
            {id: 'messages' as const, label: t.groups.tabMessages},
            {id: 'overview' as const, label: t.groups.tabOverview},
            {id: 'participants' as const, label: `${t.groups.tabParticipants} (${memberCount})`},
            ...(canManageGroups ? [{id: 'settings' as const, label: t.groups.tabSettings}] : []),
          ]
        ).map((itemTab) => (
          <button
            key={itemTab.id}
            type="button"
            onClick={() => setTab(itemTab.id)}
            className={cn(
              'h-8 rounded-lg px-3 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors tabular-nums',
              tab === itemTab.id
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {itemTab.label}
          </button>
        ))}
      </div>

      {/* Workspace Content */}
      {tab === 'messages' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <MessageView
            key={scopedChatKey(TRANSITIONAL_CONNECTION_ID, deviceId, groupId)}
            chat={groupAsChat}
            embeddedInGroup
          />
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          {tab === 'overview' && (
            <GroupOverviewPanel
              activeGroup={activeGroup}
              memberCount={memberCount}
              inviteLink={inviteLink}
              copiedLink={copiedLink}
              canManageGroups={canManageGroups}
              isInvitePending={inviteLinkMutation.isPending}
              onLoadInviteLink={() => inviteLinkMutation.mutate(false)}
              onResetInviteLink={() => inviteLinkMutation.mutate(true)}
              onCopyInviteLink={handleCopyInviteLink}
            />
          )}

          {tab === 'participants' && (
            <GroupParticipantsPanel
              deviceId={deviceId}
              connectionId={connectionId}
              canManageGroups={canManageGroups}
              addParticipantsRaw={addParticipantsRaw}
              onAddParticipantsRawChange={setAddParticipantsRaw}
              onAddParticipants={(parsed) =>
                participantActionMutation.mutate({action: 'add', participants: parsed})
              }
              isParticipantActionPending={participantActionMutation.isPending}
              participantList={participantList}
              memberCount={memberCount}
              isExportPending={exportCsvMutation.isPending}
              onExport={() => exportCsvMutation.mutate()}
              participantsIsLoading={participantsQuery.isLoading}
              participantsError={participantsQuery.error}
              requestsIsLoading={requestsQuery.isLoading}
              requestsError={requestsQuery.error}
              requests={requestsQuery.data ?? []}
              isDecidePending={decideRequestMutation.isPending}
              onDecide={(decision, jid) => decideRequestMutation.mutate({decision, jid})}
              onParticipantAction={(action, jid) =>
                participantActionMutation.mutate({action, participants: [jid]})
              }
            />
          )}

          {tab === 'settings' && canManageGroups && (
            <GroupSettingsPanel
              nameInput={nameInput}
              onNameChange={setNameInput}
              onSaveName={() => nameMutation.mutate()}
              isNameSaving={nameMutation.isPending}
              topicInput={topicInput}
              onTopicChange={setTopicInput}
              onSaveTopic={() => topicMutation.mutate()}
              isTopicSaving={topicMutation.isPending}
              isPhotoPending={photoMutation.isPending}
              onUploadPhoto={(file) => photoMutation.mutate(file)}
              onRemovePhoto={() => photoMutation.mutate(undefined)}
              isLocked={Boolean(activeGroup.IsLocked)}
              isAnnounce={Boolean(activeGroup.IsAnnounce)}
              isLockedPending={lockedMutation.isPending}
              isAnnouncePending={announceMutation.isPending}
              onLockedChange={(checked) => lockedMutation.mutate(checked)}
              onAnnounceChange={(checked) => announceMutation.mutate(checked)}
              isJoinApproval={Boolean(activeGroup.IsJoinApprovalRequired)}
              isJoinApprovalPending={joinApprovalMutation.isPending}
              onJoinApprovalChange={(checked) => joinApprovalMutation.mutate(checked)}
              memberAddMode={activeGroup.MemberAddMode ?? 'admin_add'}
              isMemberAddModePending={memberAddModeMutation.isPending}
              onMemberAddModeChange={(mode) => memberAddModeMutation.mutate(mode)}
            />
          )}
        </div>
      </div>
      )}

      <Dialog
        open={leaveConfirmOpen}
        onOpenChange={setLeaveConfirmOpen}
        title={t.groups.leaveConfirmTitle}
        description={t.groups.leaveConfirmDesc(activeGroup.Name || groupId)}
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => setLeaveConfirmOpen(false)}>
            {t.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={leaveMutation.isPending}
            onClick={() => leaveMutation.mutate()}
          >
            {t.groups.leaveGroup}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
