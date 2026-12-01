import {parseScopedDeviceKey} from '../../shared/gateway-identity.ts';

/**
 * Task 2.11 (U15, first half only) — the value of the chat-list
 * connection filter, derived from the pair selection.
 *
 * - '' means "all connections" (nothing selected, or an unparseable
 *   legacy bare id).
 * - A single connection id means the selection sits on that gateway.
 * - MIXED_CONNECTION_FILTER_VALUE means the selection spans two or
 *   more gateways — the dropdown must show that, not "All connections".
 */
export const MIXED_CONNECTION_FILTER_VALUE = '__mixed__';

export function connectionFilterValue(selectedDeviceIds: string[]): string {
  if (selectedDeviceIds.length === 0) return '';
  const connections = new Set<string>();
  for (const id of selectedDeviceIds) {
    const parsed = parseScopedDeviceKey(id);
    if (!parsed) return '';
    connections.add(parsed.connectionId);
  }
  if (connections.size === 1) return [...connections][0] as string;
  return MIXED_CONNECTION_FILTER_VALUE;
}
