import {http, results} from '@/lib/http';
import type {
  GowaConnection,
  GowaConnectionInput,
  GowaConnectionPatch,
  GowaProbeResult,
} from '@/api/contracts/accounts';
import type {AgentNameSettings, InboxPolicy} from '@/api/contracts/workflow';

// Stage 6 (multi-gateway): the gateway registry replaces the legacy
// single-gateway settings form. The legacy /settings/gowa endpoints stay
// server-side for first-run setup and migration; the settings page no
// longer uses them.
export function listGowaConnections(): Promise<GowaConnection[]> {
  return results(http.get('/settings/gateways'));
}

export function createGowaConnection(payload: GowaConnectionInput): Promise<GowaConnection> {
  return results(http.post('/settings/gateways', payload));
}

export function updateGowaConnection(
  id: string,
  payload: GowaConnectionPatch,
): Promise<GowaConnection> {
  return results(http.patch(`/settings/gateways/${encodeURIComponent(id)}`, payload));
}

export function deleteGowaConnection(id: string): Promise<{id: string}> {
  return results(http.delete(`/settings/gateways/${encodeURIComponent(id)}`));
}

export function testGowaConnection(payload: {
  url?: string;
  username?: string;
  password?: string;
}): Promise<GowaProbeResult> {
  return results(http.post('/settings/gateways/test', payload));
}

export function testSavedGowaConnection(
  id: string,
  payload?: {url?: string; username?: string; password?: string},
): Promise<GowaProbeResult> {
  return results(http.post(`/settings/gateways/${encodeURIComponent(id)}/test`, payload ?? {}));
}

export function enableGowaConnection(id: string): Promise<GowaConnection> {
  return results(http.post(`/settings/gateways/${encodeURIComponent(id)}/enable`, {}));
}

export function disableGowaConnection(id: string): Promise<GowaConnection> {
  return results(http.post(`/settings/gateways/${encodeURIComponent(id)}/disable`, {}));
}


export function testGowaSettings(payload?: {
  gowa_url?: string;
  gowa_username?: string;
  gowa_password?: string;
}): Promise<GowaProbeResult> {
  return results(http.post('/settings/gowa/test', payload ?? {}));
}

export function getInboxPolicy(): Promise<InboxPolicy> {
  return results(http.get('/settings/inbox-policy'));
}

export function saveInboxPolicy(payload: Partial<InboxPolicy>): Promise<InboxPolicy> {
  return results(http.put('/settings/inbox-policy', payload));
}

export function getAgentNameSettings(): Promise<AgentNameSettings> {
  return results(http.get('/settings/agent-name'));
}

export function saveAgentNameSettings(
  payload: Partial<Pick<AgentNameSettings, 'mode' | 'format' | 'allow_skip'>>,
): Promise<AgentNameSettings> {
  return results(http.put('/settings/agent-name', payload));
}

// Accounts / Devices
