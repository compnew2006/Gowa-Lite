import {Check, Copy, Link2, RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import type {MyGroup} from '@/api/types';
import {useI18n} from '@/lib/i18n';

// Phase 6.3: overview tab moved verbatim from
// src/features/groups/group-workspace-panel.tsx. The panel keeps the info
// query and the invite-link mutation; this component only renders the tab.
export function GroupOverviewPanel({
  activeGroup,
  memberCount,
  inviteLink,
  copiedLink,
  canManageGroups,
  isInvitePending,
  onLoadInviteLink,
  onResetInviteLink,
  onCopyInviteLink,
}: {
  activeGroup: MyGroup;
  memberCount: number;
  inviteLink: string;
  copiedLink: boolean;
  canManageGroups: boolean;
  isInvitePending: boolean;
  onLoadInviteLink: () => void;
  onResetInviteLink: () => void;
  onCopyInviteLink: () => void;
}) {
  const {t} = useI18n();

  return (
    <>
      <dl className="divide-y divide-border rounded-xl border border-border bg-card text-xs">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">{t.groups.groupIdLabel}</dt>
          <dd className="truncate font-mono text-foreground" dir="ltr">
            {activeGroup.JID}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">{t.groups.ownerLabel}</dt>
          <dd className="truncate font-mono text-foreground" dir="ltr">
            {activeGroup.OwnerJID || '—'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">{t.groups.tabParticipants}</dt>
          <dd className="font-semibold tabular-nums text-foreground">
            {t.groups.membersCount(memberCount)}
          </dd>
        </div>
        {activeGroup.Topic && (
          <div className="px-4 py-3">
            <dt className="text-muted-foreground">{t.groups.topicLabel}</dt>
            <dd className="mt-1.5 whitespace-pre-wrap text-foreground">
              {activeGroup.Topic}
            </dd>
          </div>
        )}
      </dl>

      <div className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            {t.groups.inviteLinkSection}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={isInvitePending}
              onClick={onLoadInviteLink}
            >
              <Link2 className="size-3.5" />
              <span>{t.groups.loadInviteLink}</span>
            </Button>
            {canManageGroups && (
              <Button
                variant="outline"
                size="sm"
                disabled={isInvitePending}
                onClick={onResetInviteLink}
              >
                <RefreshCw className="size-3.5" />
                <span>{t.groups.resetInviteLink}</span>
              </Button>
            )}
          </div>
        </div>

        {inviteLink && (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
            <span
              className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
              dir="ltr"
            >
              {inviteLink}
            </span>
            <Button variant="ghost" size="sm" onClick={onCopyInviteLink}>
              {copiedLink ? (
                <Check className="size-3.5 text-live" />
              ) : (
                <Copy className="size-3.5" />
              )}
              <span>{copiedLink ? t.groups.copiedLink : t.groups.copyLink}</span>
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
