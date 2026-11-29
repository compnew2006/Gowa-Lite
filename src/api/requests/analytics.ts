import {http, results} from '@/lib/http';
import type {AgentAnalyticsRow, AnalyticsOverview} from '@/api/contracts/analytics';

export function getAnalyticsOverview(): Promise<AnalyticsOverview> {
  return results(http.get('/analytics/overview'));
}

export function getAnalyticsAgents(): Promise<AgentAnalyticsRow[]> {
  return results(http.get('/analytics/agents'));
}
