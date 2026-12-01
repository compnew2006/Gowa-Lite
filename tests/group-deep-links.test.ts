import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {findDeepLinkedGroup} from '../src/lib/deep-links.ts';
import type {UnifiedDirectoryItem, UnifiedGroupItem} from '../src/api/contracts/groups.ts';

/**
 * Review fix (2.9 vs U12) — the groups landing ignored `connection=`
 * (and `device=`), so a deep link to a group that exists on two
 * gateways always landed on the first match. `findDeepLinkedGroup`
 * prefers the tagged connection, then the tagged device, and falls
 * back to the first JID match so an untagged link keeps working.
 *
 * Written RED before the fix (the helper does not exist yet).
 */
function group(jid: string, connectionId: string, deviceId: string): UnifiedGroupItem {
  return {
    kind: 'group',
    connection_id: connectionId,
    device_id: deviceId,
    device_display_name: deviceId,
    device_state: 'logged_in',
    jid,
    name: `Group ${connectionId}`,
    participant_count: 3,
    group: {JID: jid, Name: 'x', IsAnnounce: false},
  };
}

const JID = '120363000000000001@g.us';
const items = [group(JID, 'conn-a', 'd1'), group(JID, 'conn-b', 'd1'), group(JID, 'conn-b', 'd2')];

describe('findDeepLinkedGroup (review fix 9)', () => {
  it('an untagged link still lands on the first match (back-compat)', () => {
    assert.equal(findDeepLinkedGroup(items, {jid: JID})?.connection_id, 'conn-a');
  });

  it('a tagged link lands on the matching connection, not the first match', () => {
    assert.equal(
      findDeepLinkedGroup(items, {jid: JID, connectionId: 'conn-b'})?.device_id,
      'd1',
    );
  });

  it('connection wins over device when both are given and disagree', () => {
    const found = findDeepLinkedGroup(items, {jid: JID, deviceId: 'd2', connectionId: 'conn-a'});
    assert.equal(found?.connection_id, 'conn-a');
    assert.equal(found?.device_id, 'd1');
  });

  it('a device-only link lands on the matching device', () => {
    assert.equal(
      findDeepLinkedGroup(items, {jid: JID, deviceId: 'd2'})?.connection_id,
      'conn-b',
    );
  });

  it('an unknown connection falls back to the first JID match', () => {
    assert.equal(
      findDeepLinkedGroup(items, {jid: JID, connectionId: 'conn-z'})?.connection_id,
      'conn-a',
    );
  });

  it('an unknown JID returns null', () => {
    assert.equal(findDeepLinkedGroup(items, {jid: '120363000000000099@g.us'}), null);
  });

  it('JID matching is case-insensitive', () => {
    assert.equal(
      findDeepLinkedGroup(items, {jid: JID.toUpperCase(), connectionId: 'conn-b'})?.device_id,
      'd1',
    );
  });
});
