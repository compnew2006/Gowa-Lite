import {useQuery} from '@tanstack/react-query';
import {AlertTriangle, RefreshCw} from 'lucide-react';
import {getAnalyticsAgents, getAnalyticsOverview} from '@/api/requests/analytics';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {formatDay, formatNumber} from '@/lib/format';
import {toApiError} from '@/lib/http';
import {useI18n} from '@/lib/i18n';

/**
 * Track D1: dashboard page (admin only, analytics:read).
 *
 * Big numbers + agents table, no chart library. Numbers are computed on
 * demand by the server for the current Riyadh day (no cache in v1); the
 * refresh button re-fetches both queries. Per-agent "messages sent today"
 * is intentionally absent: Lite never records which user sent a message,
 * so the table says so in one footnote line instead of showing a wrong
 * number.
 */
export default function DashboardPage() {
  const {t} = useI18n();
  const overviewQuery = useQuery({
    queryKey: ['analytics', 'overview'],
    queryFn: getAnalyticsOverview,
    staleTime: 0,
  });
  const agentsQuery = useQuery({
    queryKey: ['analytics', 'agents'],
    queryFn: getAnalyticsAgents,
    staleTime: 0,
  });

  const isLoading = overviewQuery.isPending || agentsQuery.isPending;
  const isFetching = overviewQuery.isFetching || agentsQuery.isFetching;
  const error = overviewQuery.error ?? agentsQuery.error;
  const overview = overviewQuery.data;
  const agents = agentsQuery.data ?? [];

  const stats = overview
    ? [
        {label: t.dashboard.openChats, value: overview.openChats},
        {label: t.dashboard.waitingChats, value: overview.waitingChats},
        {label: t.dashboard.closedToday, value: overview.closedToday},
        {label: t.dashboard.messagesReceivedToday, value: overview.messagesReceivedToday},
        {label: t.dashboard.messagesSentToday, value: overview.messagesSentToday},
      ]
    : [];

  const handleRefresh = () => {
    void overviewQuery.refetch();
    void agentsQuery.refetch();
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground">{t.dashboard.pageTitle}</h1>
          <p className="text-xs text-muted-foreground">{t.dashboard.pageSubtitle}</p>
          {overview ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t.dashboard.dayLabel}: {formatDay(`${overview.day}T00:00:00`)}
            </p>
          ) : null}
        </div>
        <Button variant="outline" size="sm" onClick={handleRefresh} disabled={isFetching}>
          <RefreshCw className={isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
          {t.dashboard.refresh}
        </Button>
      </div>

      {error && !overview ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card p-4">
          <p className="flex items-center gap-2 text-sm text-foreground">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            {t.dashboard.loadError}
          </p>
          <p className="text-xs text-muted-foreground">{toApiError(error).message}</p>
          <Button variant="outline" size="sm" onClick={handleRefresh}>
            {t.retry}
          </Button>
        </div>
      ) : null}

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {Array.from({length: 5}).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      ) : null}

      {overview ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {stats.map((stat) => (
            <div key={stat.label} className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs text-muted-foreground">{stat.label}</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">
                {formatNumber(stat.value)}
              </p>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-base font-bold text-foreground">{t.dashboard.agentsTitle}</h2>
          <p className="text-xs text-muted-foreground">{t.dashboard.agentsSubtitle}</p>
        </div>
        {isLoading ? (
          <Skeleton className="h-40 w-full rounded-xl" />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                  <th className="px-4 py-3 font-medium">{t.dashboard.colAgent}</th>
                  <th className="px-4 py-3 font-medium">{t.dashboard.colAssignedNow}</th>
                  <th className="px-4 py-3 font-medium">{t.dashboard.colClosedToday}</th>
                </tr>
              </thead>
              <tbody>
                {agents.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-muted-foreground">
                      {t.dashboard.noAgents}
                    </td>
                  </tr>
                ) : (
                  agents.map((agent) => (
                    <tr key={agent.userId} className="border-b border-border last:border-0">
                      <td className="px-4 py-3 font-medium text-foreground">
                        {agent.displayName}
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        {formatNumber(agent.assignedNow)}
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        {formatNumber(agent.closedToday)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t.dashboard.sentPerAgentNote}</p>
      </div>
    </div>
  );
}
