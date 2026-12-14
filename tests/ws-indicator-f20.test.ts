import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';

describe('F-20 WS indicator honesty', () => {
  it('desktop rail renders the indicator (not only mobile drawer/header)', () => {
    const shell = readFileSync('src/components/layout/app-shell.tsx', 'utf8');
    const uses = shell.match(/<WsStatusIndicator/g) ?? [];
    // desktop rail + mobile drawer + compact mobile header
    assert.equal(uses.length, 3);
    assert.match(shell, /<WsStatusIndicator iconOnly=\{!expanded\} \/>/);
  });

  it("a closed socket reports 'disconnected', not 'connecting', during backoff", () => {
    const ws = readFileSync('src/lib/ws.ts', 'utf8');
    const onclose = ws.slice(ws.indexOf('socket.onclose'));
    assert.match(onclose, /useWsStore\.setState\(\{status: 'disconnected'\}\)/);
    assert.doesNotMatch(onclose, /status: 'connecting'/);
    // Ticket failure is also disconnected, and 'connecting' is set
    // only when an attempt actually starts (reopen).
    assert.equal((ws.match(/status: 'connecting'/g) ?? []).length, 1);
  });

  it('indicator announces state changes (role=status, text label)', () => {
    const indicator = readFileSync('src/components/ws-status-indicator.tsx', 'utf8');
    assert.match(indicator, /role="status"/);
    assert.match(indicator, /sr-only/);
  });
});
