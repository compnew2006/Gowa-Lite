/**
 * Misc statuses route handler (phase 5, task 5.3 / A2).
 *
 * Moved verbatim from `server/routes/misc.ts` — the register function
 * there only wires this handler now. No behaviour change.
 */
import type {Response} from 'express';
import {getAccountAliases, parseTimestampMs} from '../db.ts';
import {GowaError, gowaFetch, type GowaDevice, type GowaMessageInfo, type GowaPagination} from '../gowa-client.ts';
import {assertDeviceAccess, handleRouteError} from '../middleware/auth.ts';
import {filterAllowedDevices} from '../rbac.ts';
import {listDevicesForAllConnections} from './connection-device-list.ts';
import {matchesSelectedDevice} from './group-directory.ts';
import {normalizeWhatsAppJid, resolveAccountDisplayName} from './chat-sync.ts';
import {parseScopedDeviceKey, scopedDeviceKey} from '../../shared/gateway-identity.ts';
import type {AuthedRequest} from '../types.ts';

export async function getMiscStatuses(req: AuthedRequest, res: Response): Promise<void> {
  const rawDeviceIds =
    typeof req.query.deviceIds === 'string' ? req.query.deviceIds : '';
  const selectedDeviceSet = new Set(
    rawDeviceIds
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  );

  try {
    // Task 2.7 (U13): the filter carries scoped `connection::device`
    // keys — check RBAC on the pair, never on the whole key as a bare
    // device id (that 403s a restricted user holding exactly the pair
    // they asked for). Same treatment as the groups directory (2.1).
    for (const requestedId of selectedDeviceSet) {
      const parsed = parseScopedDeviceKey(requestedId);
      if (parsed) {
        assertDeviceAccess(req.user, parsed.deviceId, parsed.connectionId);
      } else {
        assertDeviceAccess(req.user, requestedId);
      }
    }
    const aliases = getAccountAliases();
    // Task 2.7 (U13): devices come from EVERY enabled connection,
    // each tagged with the connection it was listed from — the
    // default connection alone hides the other gateway's accounts
    // and makes the filter compare against ids that never match.
    const listing = await listDevicesForAllConnections({timeoutMs: 10_000});
    if (listing.perConnection.length === 0) {
      // No gateway at all (and no legacy URL): keep the old failure —
      // the page shows the setup notice instead of an empty list.
      throw new GowaError(503, 'GOWA_NOT_CONFIGURED', 'لم يتم إعداد عنوان خادم gowa بعد');
    }
    const connectionNames = new Map(
      listing.perConnection.map((pc) => [pc.connectionId, pc.connectionName]),
    );
    const devices = filterAllowedDevices(
      req.user!,
      listing.perConnection.flatMap((pc) => pc.devices),
    );
    const targetDevices =
      selectedDeviceSet.size > 0
        ? devices.filter((d) => matchesSelectedDevice(d, selectedDeviceSet, devices))
        : devices;

    const statusCounts = new Map<string, number>();
    const deviceErrors: Array<{device_id: string; display_name: string; message: string}> = [];
    const items: Array<
      GowaMessageInfo & {
        device_id: string;
        // Task 2.7 (U13): the connection the status was fetched from.
        connection_id: string;
        device_display_name: string;
        device_state: GowaDevice['state'];
        sender_display_name: string;
      }
    > = [];

    await Promise.all(
      targetDevices.map(async (dev) => {
        const displayName = resolveAccountDisplayName(dev, aliases);
        // Task 2.7 (U13): counts are keyed by the scoped pair — the
        // same device id on two connections must not overwrite each
        // other's count.
        const scopedKey = scopedDeviceKey(dev.connection_id ?? '', dev.id);
        statusCounts.set(scopedKey, 0);
        if (dev.state !== 'logged_in' && dev.state !== 'connected') {
          return;
        }
        try {
          // Task 2.7 (U13): this device was listed from the tagged
          // connection — fetch its statuses from that same gateway.
          // Re-resolving by bare id is ambiguous when the id exists
          // on two connections and would drop the statuses.
          const connectionId = dev.connection_id ?? '';
          const [msgRes, contactsRes] = await Promise.all([
            gowaFetch<{data?: GowaMessageInfo[]; pagination?: GowaPagination} | null>(
              '/chat/status@broadcast/messages',
              {
                deviceId: dev.id,
                connectionId,
                query: {limit: 50, offset: 0},
                timeoutMs: 12_000,
              },
            ).catch((err) => {
              if (err instanceof GowaError && err.status === 404) {
                return null;
              }
              throw err;
            }),
            gowaFetch<{data?: Array<{jid?: string; name?: string}>} | null>(
              '/user/my/contacts',
              {
                deviceId: dev.id,
                connectionId,
                timeoutMs: 3_500,
              },
            ).catch(() => null),
          ]);

          const contactNames = new Map<string, string>();
          for (const c of contactsRes?.data ?? []) {
            if (c.jid && c.name?.trim()) {
              contactNames.set(c.jid.trim().toLowerCase(), c.name.trim());
              const norm = normalizeWhatsAppJid(c.jid);
              if (norm) contactNames.set(norm, c.name.trim());
            }
          }

          const rawMessages = msgRes?.data ?? [];
          let count = 0;
          for (const msg of rawMessages) {
            if (!msg || !msg.id) continue;
            if (msg.is_revoked || msg.media_type === 'revoked') continue;
            const senderJid = (msg.sender_jid || '').trim();
            const normalizedSender = normalizeWhatsAppJid(senderJid) || senderJid.toLowerCase();
            const resolvedSenderName =
              msg.sender_display_name?.trim() ||
              contactNames.get(senderJid.toLowerCase()) ||
              contactNames.get(normalizedSender) ||
              senderJid.split('@')[0].split(':')[0] ||
              displayName;

            count += 1;
            items.push({
              ...msg,
              chat_jid: 'status@broadcast',
              sender_jid: normalizedSender || senderJid,
              sender_display_name: resolvedSenderName,
              device_id: dev.id,
              // Task 2.7 (U13): tag the status with its connection so
              // the client can tell the same device id apart.
              connection_id: dev.connection_id ?? '',
              device_display_name: displayName,
              device_state: dev.state,
            });
          }
          statusCounts.set(scopedKey, count);
        } catch (err) {
          const msg = err instanceof GowaError ? err.message : 'تعذر جلب الحالات';
          deviceErrors.push({
            device_id: dev.id,
            display_name: displayName,
            message: msg,
          });
        }
      }),
    );

    items.sort((a, b) => parseTimestampMs(b.timestamp) - parseTimestampMs(a.timestamp));

    const accounts = devices.map((dev) => ({
      id: dev.id,
      display_name: resolveAccountDisplayName(dev, aliases),
      phone_number: dev.phone_number,
      state: dev.state,
      status_count: statusCounts.get(scopedDeviceKey(dev.connection_id ?? '', dev.id)) ?? 0,
      // Task 2.7 (U13): the client builds scoped `connection::device`
      // filter keys from these — without them the same device id on
      // two connections collapses into one indistinguishable account.
      connection_id: dev.connection_id ?? '',
      connection_name: connectionNames.get(dev.connection_id ?? ''),
    }));

    res.json({
      code: 'SUCCESS',
      message: 'ok',
      results: {
        data: items,
        accounts,
        device_errors: deviceErrors,
      },
    });
  } catch (err) {
    handleRouteError(res, err);
  }
}
