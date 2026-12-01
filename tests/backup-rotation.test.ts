import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Task 3.5 (D13) — backups rotate when a new one is made.
 *
 * Before this task `makeBackup` wrote a labelled backup into
 * `<dbDir>/backups` and never pruned: the directory grew forever (a
 * backup per migration, plus the 6-hourly periodic ones). Now a
 * successful backup prunes the directory by the retention rules in
 * `scripts/backup-db.ts` (7 days periodic, 30 days pre-migration;
 * unknown labels and non-matching names are never touched). A prune
 * failure is housekeeping, not a migration failure.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-backup-rotation-'));
const dbPath = path.join(tmpDir, 'rotation.db');
const backupsDir = path.join(tmpDir, 'backups');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

function stamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function seedBackup(name: string, mtimeMs: number): void {
  fs.mkdirSync(backupsDir, {recursive: true});
  const filePath = path.join(backupsDir, name);
  fs.writeFileSync(filePath, 'fake-backup-bytes');
  fs.utimesSync(filePath, new Date(mtimeMs), new Date(mtimeMs));
}

describe('backup rotation on makeBackup (D13)', () => {
  let dbMod: typeof import('../server/db.ts');
  let migrationMod: typeof import('../server/db/migrate-multi-gateway.ts');

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    migrationMod = await import('../server/db/migrate-multi-gateway.ts');
    dbMod.createGowaConnection({name: 'Rotation GW', url: 'http://127.0.0.1:9/rotation'});
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('a new backup prunes expired periodic and pre-migration files and keeps the rest', () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const oldPeriodic = `gowa-lite.periodic-${stamp(new Date(now - 12 * day))}.bak.db`;
    const freshPeriodic = `gowa-lite.periodic-${stamp(new Date(now - 1 * day))}.bak.db`;
    const oldPre = `gowa-lite.pre-migration-${stamp(new Date(now - 45 * day))}.bak.db`;
    const freshPre = `gowa-lite.pre-migration-${stamp(new Date(now - 10 * day))}.bak.db`;
    const unknownLabel = `gowa-lite.custom-${stamp(new Date(now - 300 * day))}.bak.db`;
    seedBackup(oldPeriodic, now - 12 * day);
    seedBackup(freshPeriodic, now - 1 * day);
    seedBackup(oldPre, now - 45 * day);
    seedBackup(freshPre, now - 10 * day);
    seedBackup(unknownLabel, now - 300 * day);
    fs.writeFileSync(path.join(backupsDir, 'notes.txt'), 'do not touch');

    const backupPath = migrationMod.makeBackup('pre-test');
    assert.ok(backupPath, 'makeBackup must return the new backup path');
    assert.ok(fs.existsSync(backupPath!), 'the new backup file must exist');

    const remaining = new Set(fs.readdirSync(backupsDir));
    assert.equal(remaining.has(oldPeriodic), false, 'expired periodic backup must be pruned');
    assert.equal(remaining.has(oldPre), false, 'expired pre-migration backup must be pruned');
    assert.equal(remaining.has(freshPeriodic), true, 'fresh periodic backup must be kept');
    assert.equal(remaining.has(freshPre), true, 'fresh pre-migration backup must be kept');
    assert.equal(remaining.has(unknownLabel), true, 'an unknown label is kept, never deleted');
    assert.equal(remaining.has('notes.txt'), true, 'non-matching names are never touched');
    assert.equal(
      [...remaining].filter((n) => n.includes('pre-test')).length,
      1,
      'exactly one new pre-test backup',
    );
  });
});
