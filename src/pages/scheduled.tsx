import {useEffect, useState} from 'react';
import {TRANSITIONAL_CONNECTION_ID} from '../../shared/gateway-identity.ts';
import {useNavigate, useSearchParams} from 'react-router-dom';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Plus} from 'lucide-react';
import {toast} from 'sonner';
import {actionSchedule, createSchedule, listSchedules, rescheduleSchedule} from '@/api/client';
import type {
  ScheduleRecurrence,
  ScheduleStatus,
  ScheduledSend,
} from '@/api/types';
import {DeviceSelectorBar, useActiveDevice} from '@/components/device-selector-bar';
import {scopedDeviceKey} from '../../shared/gateway-identity.ts';
import {Button} from '@/components/ui/button';
import {ScheduleEditDialog} from '@/features/schedules/schedule-edit-dialog';
import {ScheduleCancelDialog} from '@/features/schedules/schedule-cancel-dialog';
import {ScheduleCreateDialog} from '@/features/schedules/schedule-create-dialog';
import {ScheduleListPanel} from '@/features/schedules/schedule-list-panel';
import {
  ScheduleValidationError,
  defaultScheduleDateTimeLocal,
  getScheduleRecipient,
  validateAndBuildScheduleFields,
} from '@/features/schedules/schedule-utils';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';
import {toastWithView} from '@/lib/toast-with-view';
import {buildScheduledDeepLink} from '@/features/schedules/scheduled-link';
import {normalizePhoneQueryForGowa, normalizeSearchInput, toWhatsAppJid} from '@/lib/phone';
import {hasUserPermission, useAuthStore} from '@/stores/auth';

const PAGE_SIZE = 25;

export default function ScheduledPage() {
  const {t} = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canWriteSchedules = hasUserPermission(user, 'schedules:write');
  const canManageSchedules = hasUserPermission(user, 'schedules:manage');
  const deviceState = useActiveDevice();
  const deviceId = deviceState.selectedDeviceId;
  const connectionId = deviceState.selectedConnectionId;
  // Task 2.3 (U4): the query key is tagged with the scoped pair — the
  // same device id on two connections must not share one cached list.
  const schedulesKey = scopedDeviceKey(connectionId, deviceId);

  // P2-6: refetch the shared ['devices'] query on entry when the cached
  // copy is older than the app QueryClient's default staleTime (15s) —
  // instead of trusting a stale list (the scheduled page previously showed
  // 14 devices while chats showed 15, from a minutes-old fetch). A fresh
  // copy is NOT refetched: the shared query already guarantees this page
  // sees the same list as chats, and refetching it would disable the P1-9
  // refresh button while the page loads.
  const DEVICES_ENTRY_MAX_AGE_MS = 15_000;
  useEffect(() => {
    const state = queryClient.getQueryState(['devices', TRANSITIONAL_CONNECTION_ID]);
    if (Date.now() - (state?.dataUpdatedAt ?? 0) > DEVICES_ENTRY_MAX_AGE_MS) {
      void deviceState.refetch();
    }
  }, [queryClient, deviceState.refetch]);

  // P2-4: a pending invalid free-text date blocks submitting (reported by
  // the recurrence fields via onFreeTextErrorChange).
  const [freeTextError, setFreeTextError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | ScheduleStatus>('all');
  const [messageTypeFilter, setMessageTypeFilter] = useState<string>('all');
  // P1-15 (decision 20): a toast deep link arrives as /scheduled?search=<phone>
  // — prefill the search box from the URL so the list is already filtered on
  // the created schedule.
  const [searchParams] = useSearchParams();
  const [searchInput, setSearchInput] = useState(() => searchParams.get('search') ?? '');
  const [offset, setOffset] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmCancelTarget, setConfirmCancelTarget] = useState<ScheduledSend | null>(null);
  const [editTarget, setEditTarget] = useState<ScheduledSend | null>(null);

  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [scheduledAtLocal, setScheduledAtLocal] = useState(() =>
    defaultScheduleDateTimeLocal(15),
  );
  const [timezone, setTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  );
  const [recurrence, setRecurrence] = useState<ScheduleRecurrence>('once');
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [dayOfMonth, setDayOfMonth] = useState<string>('1');
  const [occurrenceLimit, setOccurrenceLimit] = useState<string>('');
  const [endAtLocal, setEndAtLocal] = useState<string>('');

  const normalizedSearch = normalizePhoneQueryForGowa(searchInput);

  const schedulesQuery = useQuery({
    queryKey: ['schedules', schedulesKey, statusFilter, messageTypeFilter, normalizedSearch, offset],
    queryFn: () =>
      listSchedules(
        deviceId,
        {
          status: statusFilter,
          message_type: messageTypeFilter,
          search: normalizedSearch,
          limit: PAGE_SIZE,
          offset,
        },
        connectionId,
      ),
    enabled: Boolean(deviceId),
    retry: 1,
  });

  const actionMutation = useMutation({
    mutationFn: ({
      id,
      action,
      recipient,
    }: {
      id: string;
      action: 'pause' | 'resume' | 'cancel';
      recipient?: string;
    }) => actionSchedule(deviceId, id, action, connectionId),
    onSuccess: (_data, vars) => {
      if (vars.action === 'pause')
        toastWithView(t.scheduled.pausedToast, {
          label: t.scheduled.viewAction,
          to: buildScheduledDeepLink(vars.recipient),
          navigate,
        });
      else if (vars.action === 'resume')
        toastWithView(t.scheduled.resumedToast, {
          label: t.scheduled.viewAction,
          to: buildScheduledDeepLink(vars.recipient),
          navigate,
        });
      else {
        toastWithView(t.scheduled.cancelledToast, {
          label: t.scheduled.viewAction,
          to: buildScheduledDeepLink(vars.recipient),
          navigate,
        });
        setConfirmCancelTarget(null);
      }
      void queryClient.invalidateQueries({queryKey: ['schedules', schedulesKey]});
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  // P2-9: edit time (and text for text rows) from the Scheduled page. The
  // server reuses the drawer's reschedule service; a changed text forces
  // the recreate path there. A failed edit surfaces the server's error —
  // including RESCHEDULE_ROLLBACK_FAILED, which names the new schedule so
  // it can be cancelled by hand instead of silently sending twice.
  const editMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: {scheduled_at: string; message?: string};
      recipient?: string;
    }) => rescheduleSchedule(deviceId, id, payload, connectionId),
    onSuccess: (_data, vars) => {
      toastWithView(t.scheduled.editedToast, {
        label: t.scheduled.viewAction,
        to: buildScheduledDeepLink(vars.recipient),
        navigate,
      });
      setEditTarget(null);
      void queryClient.invalidateQueries({queryKey: ['schedules', schedulesKey]});
    },
    onError: (err) => toast.error(toApiError(err).message),
  });

  const createMutation = useMutation({
    mutationFn: () => {
      // P2-4: an unparsed free-text date must not be sent — the picker's
      // previous value is not what the operator typed.
      if (freeTextError) {
        throw new ScheduleValidationError(freeTextError);
      }
      const validated = validateAndBuildScheduleFields(
        {
          message,
          scheduledAtLocal,
          timezone,
          recurrence,
          weekdays,
          dayOfMonth,
          occurrenceLimit,
          endAtLocal,
        },
        {
          pastTime: t.chats.schedulePastError,
          invalidEndAt: t.scheduled.recurrenceEndAfterStart,
          recurrenceEndRequired: t.scheduled.recurrenceEndRequired,
        },
      );
      return createSchedule(
        deviceId,
        {
          phone: normalizeSearchInput(phone) || phone.trim(),
          ...validated,
        },
        connectionId,
      );
    },
    onSuccess: () => {
      toastWithView(t.scheduled.createdToast, {
        label: t.scheduled.viewAction,
        to: buildScheduledDeepLink(toWhatsAppJid(phone)),
        navigate,
      });
      setCreateOpen(false);
      setPhone('');
      setMessage('');
      setScheduledAtLocal(defaultScheduleDateTimeLocal(15));
      setRecurrence('once');
      setWeekdays([]);
      setOccurrenceLimit('');
      setEndAtLocal('');
      void queryClient.invalidateQueries({queryKey: ['schedules', schedulesKey]});
    },
    onError: (err) => {
      if (err instanceof ScheduleValidationError) {
        toast.error(err.message);
        return;
      }
      toast.error(toApiError(err).message);
    },
  });

  const rows = schedulesQuery.data?.data ?? [];
  const pagination = schedulesQuery.data?.pagination ?? {
    limit: PAGE_SIZE,
    offset,
    total: rows.length,
  };
  const total = pagination.total;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-foreground">{t.scheduled.pageTitle}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t.scheduled.pageSubtitle}</p>
        </div>
        {deviceId && canWriteSchedules && (
          <Button
            onClick={() => {
              setScheduledAtLocal(defaultScheduleDateTimeLocal(15));
              setFreeTextError(null);
              setCreateOpen(true);
            }}
          >
            <Plus className="size-4" />
            <span>{t.scheduled.newSchedule}</span>
          </Button>
        )}
      </div>

      <DeviceSelectorBar
        devices={deviceState.devices}
        selectedDevice={deviceState.selectedDevice}
        selectedDeviceId={deviceId}
        onSelectDevice={(id) => {
          setOffset(0);
          deviceState.setSelectedDeviceId(id);
        }}
        isLoading={deviceState.isLoading}
        isFetching={deviceState.isFetching}
        error={deviceState.error}
        onRefresh={() => {
          void deviceState.refetch();
          if (deviceId) void schedulesQuery.refetch();
        }}
      />

      {deviceId && (
        <>
          <ScheduleListPanel
            statusFilter={statusFilter}
            onStatusFilterChange={(key) => {
              setStatusFilter(key);
              setOffset(0);
            }}
            searchInput={searchInput}
            onSearchInputChange={(value) => {
              setSearchInput(value);
              setOffset(0);
            }}
            messageTypeFilter={messageTypeFilter}
            onMessageTypeFilterChange={(value) => {
              setMessageTypeFilter(value);
              setOffset(0);
            }}
            isLoading={schedulesQuery.isLoading}
            error={schedulesQuery.error}
            onRetry={() => void schedulesQuery.refetch()}
            rows={rows}
            total={total}
            offset={offset}
            pageSize={PAGE_SIZE}
            onOffsetChange={setOffset}
            canManageSchedules={canManageSchedules}
            isActionPending={actionMutation.isPending}
            isEditPending={editMutation.isPending}
            onEdit={setEditTarget}
            onPause={(item) =>
              actionMutation.mutate({
                id: item.id,
                action: 'pause',
                recipient: getScheduleRecipient(item),
              })
            }
            onResume={(item) =>
              actionMutation.mutate({
                id: item.id,
                action: 'resume',
                recipient: getScheduleRecipient(item),
              })
            }
            onCancel={setConfirmCancelTarget}
          />
        </>
      )}

      <ScheduleCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        device={deviceState.selectedDevice}
        phone={phone}
        onPhoneChange={setPhone}
        message={message}
        onMessageChange={setMessage}
        scheduledAtLocal={scheduledAtLocal}
        onScheduledAtChange={setScheduledAtLocal}
        timezone={timezone}
        onTimezoneChange={setTimezone}
        recurrence={recurrence}
        onRecurrenceChange={setRecurrence}
        weekdays={weekdays}
        onWeekdaysChange={setWeekdays}
        dayOfMonth={dayOfMonth}
        onDayOfMonthChange={setDayOfMonth}
        occurrenceLimit={occurrenceLimit}
        onOccurrenceLimitChange={setOccurrenceLimit}
        endAtLocal={endAtLocal}
        onEndAtChange={setEndAtLocal}
        onFreeTextErrorChange={setFreeTextError}
        isSaving={createMutation.isPending}
        onSubmit={() => createMutation.mutate()}
      />

      {/* Edit Schedule Dialog (P2-9) */}
      {editTarget && (
        <ScheduleEditDialog
          open={Boolean(editTarget)}
          onOpenChange={(open) => {
            if (!open) setEditTarget(null);
          }}
          item={editTarget}
          isSaving={editMutation.isPending}
          onSave={(payload) =>
            editMutation.mutateAsync({
              id: editTarget.id,
              payload,
              recipient: getScheduleRecipient(editTarget),
            }).then(() => undefined)
          }
        />
      )}

      <ScheduleCancelDialog
        target={confirmCancelTarget}
        isPending={actionMutation.isPending}
        onClose={() => setConfirmCancelTarget(null)}
        onConfirm={(target) =>
          actionMutation.mutate({
            id: target.id,
            action: 'cancel',
            recipient: getScheduleRecipient(target),
          })
        }
      />
    </div>
  );
}
