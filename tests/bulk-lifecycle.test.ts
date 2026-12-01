import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 3.5 (D13) — bulk lifecycle is one transaction, not N.
 *
 * Before this task `bulkChatLifecycle` ran each item in its own
 * `withImmediateTransaction` (via closeChat/assignChat/...), so a
 * crash mid-bulk left a half-applied batch: some chats closed, some
 * not, with no way to tell which. Now the whole bulk operation runs
 * inside ONE immediate transaction; each item runs in a nested
 * SAVEPOINT, so a per-item failure rolls back only that item (and is
 * recorded in `failed`), while a crash rolls back everything.
 *
 * `withImmediateTransaction` itself becomes re-entrant: nested calls
 * use a SAVEPOINT instead of failing on `BEGIN` inside a transaction.
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-bulk-'));
const dbPath = path.join(tmpDir, 'bulk.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

describe('bulk lifecycle atomicity (D13)', () => {
  let dbMod: typeof import('../server/db.ts');
  let lifecycleMod: typeof import('../server/services/chat-lifecycle.ts');
  let bulkMod: typeof import('../server/services/chat-lifecycle-bulk.ts');
  let connId: string;
  let agent: ReturnType<typeof import('../server/db.ts').createUser>;

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    lifecycleMod = await import('../server/services/chat-lifecycle.ts');
    bulkMod = await import('../server/services/chat-lifecycle-bulk.ts');
    connId = dbMod.createGowaConnection({name: 'Bulk GW', url: 'http://127.0.0.1:9/bulk'}).id;
    const agentRole = dbMod.listRoles().find((r) => r.slug === 'agent')!;
    agent = dbMod.createUser({
      username: 'bulk_agent',
      display_name: 'Bulk Agent',
      role: 'agent',
      role_id: agentRole.id,
      allowed_device_ids: ['dev-1'],
      password: 'password-123',
    });
    // Scratch table for the withImmediateTransaction nesting tests.
    dbMod.db.exec('CREATE TABLE IF NOT EXISTS _tx_probe (n TEXT PRIMARY KEY)');
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function claim(jid: string): void {
    lifecycleMod.claimChat(agent, 'dev-1', jid, {connectionId: connId});
  }

  it('withImmediateTransaction nests via savepoints', () => {
    const {withImmediateTransaction, db} = dbMod;
    const count = (): number =>
      Number((db.prepare('SELECT COUNT(*) AS n FROM _tx_probe').get() as {n: number}).n);
    // Nested success commits both levels.
    withImmediateTransaction(() => {
      db.prepare("INSERT INTO _tx_probe (n) VALUES ('outer-1')").run();
      withImmediateTransaction(() => {
        db.prepare("INSERT INTO _tx_probe (n) VALUES ('inner-1')").run();
      });
    });
    assert.equal(count(), 2);
    // A failing inner block rolls back only itself; the outer commits.
    withImmediateTransaction(() => {
      db.prepare("INSERT INTO _tx_probe (n) VALUES ('outer-2')").run();
      assert.throws(() =>
        withImmediateTransaction(() => {
          db.prepare("INSERT INTO _tx_probe (n) VALUES ('inner-2')").run();
          throw new Error('injected inner failure');
        }),
      );
      assert.equal(
        Number(
          (db.prepare("SELECT COUNT(*) AS n FROM _tx_probe WHERE n = 'inner-2'").get() as {n: number})
            .n,
        ),
        0,
        'the failed inner write must be gone',
      );
    });
    assert.equal(count(), 3);
    // A failing outer block rolls back everything, inner included.
    assert.throws(() =>
      withImmediateTransaction(() => {
        db.prepare("INSERT INTO _tx_probe (n) VALUES ('outer-3')").run();
        withImmediateTransaction(() => {
          db.prepare("INSERT INTO _tx_probe (n) VALUES ('inner-3')").run();
        });
        throw new Error('injected outer failure');
      }),
    );
    assert.equal(count(), 3);
  });

  it('bulk close applies all items and returns their payloads', () => {
    const jids = ['a1@s.whatsapp.net', 'a2@s.whatsapp.net', 'a3@s.whatsapp.net'];
    for (const jid of jids) claim(jid);
    const res = bulkMod.bulkChatLifecycle(
      agent,
      jids.map((chat_jid) => ({device_id: 'dev-1', chat_jid, connection_id: connId})),
      'close',
      {reason: 'Done'},
    );
    assert.equal(res.failed.length, 0, JSON.stringify(res.failed));
    assert.equal(res.succeeded.length, 3);
    for (const {assignment, wsPayload} of res.succeeded) {
      assert.equal(assignment.status, 'closed');
      assert.ok(wsPayload, 'a close event must produce a WS payload');
    }
    for (const jid of jids) {
      assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'closed');
      assert.equal(lifecycleMod.listChatLifecycleEvents('dev-1', jid, 100, connId).length, 2);
    }
  });

  it('a failing item rolls back only itself; the rest still commit', () => {
    const good1 = 'b1@s.whatsapp.net';
    const fail = 'fail@s.whatsapp.net';
    const good2 = 'b2@s.whatsapp.net';
    for (const jid of [good1, fail, good2]) claim(jid);
    // Abort ONLY the failing chat's assignment update.
    dbMod.db.exec(`
      CREATE TRIGGER trg_fail_bulk_close
      BEFORE UPDATE ON chat_assignments
      WHEN NEW.chat_jid = 'fail@s.whatsapp.net'
      BEGIN SELECT RAISE(ABORT, 'injected bulk failure'); END;
    `);
    try {
      const res = bulkMod.bulkChatLifecycle(
        agent,
        [good1, fail, good2].map((chat_jid) => ({device_id: 'dev-1', chat_jid, connection_id: connId})),
        'close',
        {reason: 'Done'},
      );
      assert.equal(res.succeeded.length, 2, JSON.stringify(res));
      assert.equal(res.failed.length, 1);
      assert.equal(res.failed[0]?.chat_jid, fail);
      // The failing chat is untouched: still open, no close event.
      assert.equal(lifecycleMod.getChatLifecycleState('dev-1', fail, connId).status, 'open');
      assert.equal(lifecycleMod.listChatLifecycleEvents('dev-1', fail, 100, connId).length, 1);
      // The good chats closed normally, with events.
      for (const jid of [good1, good2]) {
        assert.equal(lifecycleMod.getChatLifecycleState('dev-1', jid, connId).status, 'closed');
        assert.equal(lifecycleMod.listChatLifecycleEvents('dev-1', jid, 100, connId).length, 2);
      }
    } finally {
      dbMod.db.exec('DROP TRIGGER IF EXISTS trg_fail_bulk_close');
    }
  });
});
