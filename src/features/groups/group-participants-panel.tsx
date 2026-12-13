import {Download, ShieldCheck, ShieldMinus, Trash2, UserCheck, UserPlus, UserX} from 'lucide-react';
import {ContactAvatar} from '@/components/contact-avatar';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import type {GroupParticipantsResult, ParticipantRequestEntry} from '@/api/types';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {parseParticipantsList} from '@/lib/participants';
import {chatDisplayName, formatPhoneDisplay} from '@/features/chat/display-name';

export type GroupParticipantAction = 'add' | 'remove' | 'promote' | 'demote';

// A stored display name that is a full JID is not a name (wasla PR #99
// retest): fall back to the known phone, then the unnamed label. The raw
// JID still shows once, in the mono line under the name.
function memberLabel(
  member: {jid: string; display_name?: string | null; phone_number?: string | null},
  unnamed: string,
): string {
  return (
    chatDisplayName({jid: member.jid, name: member.display_name}) ||
    formatPhoneDisplay(member.phone_number) ||
    unnamed
  );
}

// Phase 6.3: participants tab moved verbatim from
// src/features/groups/group-workspace-panel.tsx. The panel keeps the
// participants/requests queries and the action mutations; this component only
// renders the tab and reports clicks.
export function GroupParticipantsPanel({
  deviceId,
  // Review fix (2.7 residue): member avatars are per (connection,
  // device, jid) — the workspace passes its connection_id.
  connectionId,
  canManageGroups,
  addParticipantsRaw,
  onAddParticipantsRawChange,
  onAddParticipants,
  isParticipantActionPending,
  participantList,
  memberCount,
  isExportPending,
  onExport,
  participantsIsLoading,
  participantsError,
  requestsIsLoading,
  requestsError,
  requests,
  isDecidePending,
  onDecide,
  onParticipantAction,
}: {
  deviceId: string;
  connectionId?: string;
  canManageGroups: boolean;
  addParticipantsRaw: string;
  onAddParticipantsRawChange: (value: string) => void;
  onAddParticipants: (participants: string[]) => void;
  isParticipantActionPending: boolean;
  participantList: GroupParticipantsResult['participants'];
  memberCount: number;
  isExportPending: boolean;
  onExport: () => void;
  participantsIsLoading: boolean;
  participantsError: unknown;
  requestsIsLoading: boolean;
  requestsError: unknown;
  requests: ParticipantRequestEntry[];
  isDecidePending: boolean;
  onDecide: (decision: 'approve' | 'reject', jid: string) => void;
  onParticipantAction: (action: GroupParticipantAction, jid: string) => void;
}) {
  const {t} = useI18n();

  return (
    <>
      {canManageGroups && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = parseParticipantsList(addParticipantsRaw);
            if (parsed.length === 0) return;
            onAddParticipants(parsed);
          }}
          className="space-y-2.5 rounded-xl border border-border bg-card p-4"
        >
          <Label htmlFor="add-members-input">{t.groups.addParticipantsTitle}</Label>
          <div className="flex flex-wrap items-start gap-2">
            <textarea
              id="add-members-input"
              rows={2}
              dir="ltr"
              value={addParticipantsRaw}
              onChange={(e) => onAddParticipantsRawChange(e.target.value)}
              placeholder={t.groups.addParticipantsPlaceholder}
              className="min-w-[200px] flex-1 rounded-lg border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
            <Button
              type="submit"
              size="sm"
              disabled={
                isParticipantActionPending ||
                parseParticipantsList(addParticipantsRaw).length === 0
              }
            >
              <UserPlus className="size-3.5" />
              <span>{t.groups.addParticipantsBtn}</span>
            </Button>
          </div>
        </form>
      )}

      <div className="space-y-2.5 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold tabular-nums text-foreground">
            {t.groups.membersCount(participantList.length || memberCount)}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={isExportPending}
            onClick={onExport}
          >
            <Download className="size-3.5" />
            <span>{t.groups.exportCsv}</span>
          </Button>
        </div>

        {participantsIsLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : participantsError ? (
          <p className="text-xs text-destructive">
            {toApiError(participantsError).message}
          </p>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {participantList.map((member) => {
              const roleText = member.is_super_admin
                ? t.groups.roleSuperAdmin
                : member.is_admin
                  ? t.groups.roleAdmin
                  : t.groups.roleMember;
              return (
                <div
                  key={member.jid}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ContactAvatar
                      deviceId={deviceId}
                      connectionId={connectionId}
                      jid={member.jid}
                      name={memberLabel(member, t.chats.unknownContact)}
                      sizeClass="size-8"
                      textClass="text-xs"
                    />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {memberLabel(member, t.chats.unknownContact)}
                      </p>
                      <p
                        className="truncate font-mono text-[11px] text-muted-foreground"
                        dir="ltr"
                      >
                        {member.jid} · {roleText}
                      </p>
                    </div>
                  </div>
                  {canManageGroups && !member.is_super_admin && (
                    <div className="flex items-center gap-1">
                      {member.is_admin ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isParticipantActionPending}
                          onClick={() => onParticipantAction('demote', member.jid)}
                          title={t.groups.demote}
                        >
                          <ShieldMinus className="size-3.5" />
                          <span className="hidden sm:inline">{t.groups.demote}</span>
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isParticipantActionPending}
                          onClick={() => onParticipantAction('promote', member.jid)}
                          title={t.groups.promote}
                        >
                          <ShieldCheck className="size-3.5" />
                          <span className="hidden sm:inline">{t.groups.promote}</span>
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={isParticipantActionPending}
                        onClick={() => onParticipantAction('remove', member.jid)}
                        title={t.groups.removeMember}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-2.5 rounded-xl border border-border bg-card p-4">
        <p className="text-xs font-semibold text-foreground">{t.groups.joinRequestsTitle}</p>
        {requestsIsLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : requestsError ? (
          <p className="text-xs text-muted-foreground">
            {toApiError(requestsError).message}
          </p>
        ) : requests.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t.groups.noJoinRequests}</p>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {requests.map((req) => (
              <div
                key={req.jid}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">
                    {memberLabel(req, t.chats.unknownContact)}
                  </p>
                  <p className="font-mono text-[11px] text-muted-foreground" dir="ltr">
                    {req.jid}
                  </p>
                </div>
                {canManageGroups && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isDecidePending}
                      onClick={() => onDecide('approve', req.jid)}
                    >
                      <UserCheck className="size-3.5" />
                      <span>{t.groups.approve}</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={isDecidePending}
                      onClick={() => onDecide('reject', req.jid)}
                    >
                      <UserX className="size-3.5" />
                      <span>{t.groups.reject}</span>
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
