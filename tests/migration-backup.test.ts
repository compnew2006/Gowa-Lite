import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 0.5 (D1, D2) — scheduled backups + migration backups.
 *
 * - runScheduledBackup (the function the 6-hourly timer calls) writes
 *   a periodic backup that restores for real (integrity ok + row
 *   counts match) and rotates old backups (periodic 7 days,
 *   pre-migration 30 days).
 * - A failed checkpoint stops a migration BEFORE any write: no backup
 *   file is trusted, no rows are stamped, no marker is set — for the
 *   backfill and for the single-gateway migration alike.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-migration-backup-'));
const dbPath = path.join(tmpDir, 'migration.db');
const backupsDir = path.join(tmpDir, 'backups');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const CHAT = '201000000001@s.whatsapp.net';

function listBackupFiles(): string[] {
  if (!fs.existsSync(backupsDir)) return [];
  return fs.readdirSync(backupsDir).sort();
}

function plantOldBackupFile(name: string, ageDays: number): void {
  fs.mkdirSync(backupsDir, {recursive: true});
  const filePath = path.join(backupsDir, name);
  fs.writeFileSync(filePath, 'old backup');
  const mtime = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
  fs.utimesSync(filePath, mtime, mtime);
}

describe('migration-backup', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrate: typeof import('../server/db/migrate-multi-gateway.ts');
  let backupMod: typeof import('../scripts/backup-db.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrate = await import('../server/db/migrate-multi-gateway.ts');
    backupMod = await import('../scripts/backup-db.ts');

    dbMod.createUser({
      username: 'migbackupadmin',
      display_name: 'Migration Backup Admin',
      role: 'admin',
      password: 'x'.repeat(12),
    });
    dbMod.createGowaConnection({name: 'Gateway A', url: 'http://127.0.0.1:9/a'});
    dbMod.createChatListForUser(1, 'mig-backup-list');
  });

  after(() => {
    delete process.env.GOWA_URL;
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('scheduled-backup-restores: the periodic backup restores for real and old backups rotate', () => {
    const base = path.basename(dbPath);
    plantOldBackupFile(`${base}.periodic-2026-11-20T06-00-00-000Z.bak.db`, 8);
    plantOldBackupFile(`${base}.periodic-2026-11-30T06-00-00-000Z.bak.db`, 1);
    plantOldBackupFile(`${base}.pre-backfill-2026-10-25T06-00-00-000Z.bak.db`, 31);
    plantOldBackupFile(`${base}.pre-backfill-2026-11-29T06-00-00-000Z.bak.db`, 1);
    plantOldBackupFile('notes.txt', 40);

    const expectedCounts: Record<string, number> = {};
    for (const table of ['users', 'gowa_connections', 'chat_lists']) {
      expectedCounts[table] = Number(
        (dbMod.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n: number}).n,
      );
    }
    assert.equal(expectedCounts.users, 1);
    assert.equal(expectedCounts.gowa_connections, 1);
    assert.equal(expectedCounts.chat_lists, 1);

    const {result} = backupMod.runScheduledBackup(dbPath, backupsDir);
    assert.equal(result.integrity, 'ok');
    assert.ok(result.backupPath.includes('.periodic-'), 'periodic label must be in the file name');
    assert.equal(fs.statSync(result.backupPath).mode & 0o777, 0o600);

    // A real restore on a temp copy: integrity ok + row counts match.
    assert.equal(backupMod.verifyBackup(result.backupPath, expectedCounts), true);

    // Rotation: 8-day periodic and 31-day pre-migration are gone;
    // 1-day files and unrelated files stay.
    const remaining = listBackupFiles();
    assert.ok(!remaining.some((f) => f.includes('2026-11-20')), '8-day periodic must rotate out');
    assert.ok(!remaining.some((f) => f.includes('2026-10-25')), '31-day pre-migration must rotate out');
    assert.ok(remaining.some((f) => f.includes('2026-11-30')), '1-day periodic must stay');
    assert.ok(remaining.some((f) => f.includes('2026-11-29')), '1-day pre-migration must stay');
    assert.ok(remaining.includes('notes.txt'), 'unrelated files are never deleted');
    assert.ok(remaining.includes(path.basename(result.backupPath)), 'the new backup must stay');
  });

  it('checkpoint-failure-stops-migration: a failed checkpoint aborts the backfill before any write', () => {
    const nowMs = Date.now();
    // Task 3.2 (D5): the fresh schema enforces the connection FK, so a
    // legacy '' row can only be seeded with enforcement off — exactly how
    // a real pre-FK database looks.
    dbMod.db.exec('PRAGMA foreign_keys=OFF');
    try {
      dbMod.db
        .prepare(
          `INSERT INTO cached_messages
             (connection_id, device_id, chat_jid, id, seq, sender_jid, sender_display_name,
              content, timestamp, timestamp_ms, is_from_me, media_type, reactions_json,
              context_metadata, filename, url, file_length, is_revoked, is_unread_candidate,
              cached_at, updated_at, is_edited)
           VALUES ('', 'd1', ?, 'm-ckpt-1', 1, '201000000099@s.whatsapp.net', 'Legacy',
              'legacy message', ?, ?, 0, '', '[]', '', '', '', 0, 0, 0, ?, ?, 0)`,
        )
        .run(CHAT, new Date().toISOString(), nowMs, nowMs, nowMs);
    } finally {
      dbMod.db.exec('PRAGMA foreign_keys=ON');
    }
    const filesBefore = listBackupFiles();
    assert.equal(dbMod.getSetting(migrate.BACKFILL_MARKER_KEY), null);

    assert.throws(
      () =>
        migrate.backfillLegacyConnectionIds({
          checkpoint: () => {
            throw new Error('simulated checkpoint failure');
          },
        }),
      /simulated checkpoint failure/,
    );

    assert.deepEqual(listBackupFiles(), filesBefore, 'no backup file may be written');
    const emptyLeft = Number(
      (
        dbMod.db
          .prepare("SELECT COUNT(*) AS n FROM cached_messages WHERE connection_id = ''")
          .get() as {n: number}
      ).n,
    );
    assert.equal(emptyLeft, 1, 'no rows may be stamped');
    assert.equal(dbMod.getSetting(migrate.BACKFILL_MARKER_KEY), null, 'no marker may be set');
  });

  it('checkpoint-failure-stops-migration: a failed checkpoint aborts the single-gateway migration before any write', async () => {
    // The single-gateway migration skips when connections exist, so
    // clear the registry first (this test runs last in the file).
    dbMod.db.prepare('DELETE FROM gowa_connections').run();
    assert.equal(
      Number((dbMod.db.prepare('SELECT COUNT(*) AS n FROM gowa_connections').get() as {n: number}).n),
      0,
    );
    process.env.GOWA_URL = 'http://127.0.0.1:9/x';
    const filesBefore = listBackupFiles();
    try {
      await assert.rejects(
        migrate.migrateSingleGatewayToFirstConnection({
          checkpoint: () => {
            throw new Error('simulated checkpoint failure');
          },
        }),
        /simulated checkpoint failure/,
      );
    } finally {
      delete process.env.GOWA_URL;
    }
    assert.deepEqual(listBackupFiles(), filesBefore, 'no backup file may be written');
    assert.equal(
      Number((dbMod.db.prepare('SELECT COUNT(*) AS n FROM gowa_connections').get() as {n: number}).n),
      0,
      'no connection row may be created',
    );
    assert.equal(dbMod.getSetting('multi_gateway_migrated_v1'), null, 'no marker may be set');
  });
});
