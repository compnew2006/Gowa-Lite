import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';
import {backupDatabase, verifyBackup} from '../scripts/backup-db.ts';

/**
 * Task 0.1 (D1/D2) — DB backup tool.
 *
 * backupDatabase must use a SQLite-native online backup (VACUUM INTO —
 * node:sqlite in Node 24 exposes no `db.backup()` API), never a bare
 * `fs.copyFileSync` of the main file alone. Any checkpoint or integrity
 * failure aborts before a backup is trusted. verifyBackup restores the
 * backup onto a temp copy and checks integrity + row counts.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-db-backup-'));
const dbPath = path.join(tmpDir, 'source.db');
const destDir = path.join(tmpDir, 'backups');

function makeSourceDb(): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec('CREATE TABLE alpha (id INTEGER PRIMARY KEY, name TEXT NOT NULL);');
    db.exec('CREATE TABLE beta (id INTEGER PRIMARY KEY, alpha_id INTEGER NOT NULL);');
    db.prepare('INSERT INTO alpha (id, name) VALUES (?, ?)').run(1, 'one');
    db.prepare('INSERT INTO alpha (id, name) VALUES (?, ?)').run(2, 'two');
    db.prepare('INSERT INTO alpha (id, name) VALUES (?, ?)').run(3, 'three');
    db.prepare('INSERT INTO beta (id, alpha_id) VALUES (?, ?)').run(1, 1);
    db.prepare('INSERT INTO beta (id, alpha_id) VALUES (?, ?)').run(2, 2);
  } finally {
    db.close();
  }
}

describe('db-backup', () => {
  before(() => {
    makeSourceDb();
  });

  after(() => {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('backup-then-restore-roundtrip: backup verifies with matching row counts', () => {
    const result = backupDatabase(dbPath, destDir);
    assert.equal(result.integrity, 'ok');
    assert.match(result.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(result.rowCounts, {alpha: 3, beta: 2});
    assert.ok(fs.existsSync(result.backupPath));

    // verifyBackup restores onto a temp copy: integrity ok + counts match.
    assert.equal(verifyBackup(result.backupPath, result.rowCounts), true);
    // Wrong expected counts must fail verification.
    assert.equal(verifyBackup(result.backupPath, {alpha: 99, beta: 2}), false);

    // The backup file itself opens standalone and holds the same rows.
    const restored = new DatabaseSync(result.backupPath, {readOnly: true});
    try {
      const alpha = restored.prepare('SELECT COUNT(*) AS n FROM alpha').get() as {n: number};
      const beta = restored.prepare('SELECT COUNT(*) AS n FROM beta').get() as {n: number};
      assert.equal(alpha.n, 3);
      assert.equal(beta.n, 2);
    } finally {
      restored.close();
    }
  });

  it('backup-journal-mode-is-delete: a VACUUM INTO backup leaves journal_mode delete (schema re-enforces WAL at boot)', () => {
    const result = backupDatabase(dbPath, destDir);
    const restored = new DatabaseSync(result.backupPath, {readOnly: true});
    try {
      const row = restored.prepare('PRAGMA journal_mode').get() as {journal_mode: string};
      assert.equal(row.journal_mode, 'delete');
    } finally {
      restored.close();
    }
  });

  it('backup-connection-has-busy-timeout: the backup connection waits out concurrent writes (5000 ms)', () => {
    // Review fix 10 — the backup connection must carry
    // `PRAGMA busy_timeout = 5000` (same as the server's main
    // connection), so a scheduled backup taken during a concurrent
    // write waits the writer out instead of failing at once with
    // SQLITE_BUSY. The injected checkpoint observes the pragma on the
    // very connection backupDatabase opens, then runs the real
    // checkpoint. (A live lock-hold test cannot run here: the backup
    // call is synchronous, so a timer holding the lock could never
    // release it mid-call.)
    let observedBusyTimeout = -1;
    const result = backupDatabase(dbPath, destDir, {
      checkpoint: (db) => {
        observedBusyTimeout = Number(
          (db.prepare('PRAGMA busy_timeout').get() as {timeout: number}).timeout,
        );
        const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as {busy: number};
        if (row && row.busy !== 0) {
          throw new Error('wal_checkpoint(TRUNCATE) could not complete: database busy');
        }
      },
    });
    assert.equal(observedBusyTimeout, 5000);
    assert.equal(result.integrity, 'ok');
  });

  it('checkpoint-failure-aborts-backup: no partial backup is written', () => {
    const failingDir = path.join(tmpDir, 'failing-backups');
    assert.throws(
      () =>
        backupDatabase(dbPath, failingDir, {
          checkpoint: () => {
            throw new Error('simulated checkpoint failure');
          },
        }),
      /simulated checkpoint failure/,
    );
    const written = fs.existsSync(failingDir)
      ? fs.readdirSync(failingDir).filter((f) => f.endsWith('.db'))
      : [];
    assert.deepEqual(written, []);
  });

  it('verifyBackup rejects a corrupt backup file', () => {
    const result = backupDatabase(dbPath, destDir);
    const corruptPath = path.join(tmpDir, 'corrupt.db');
    fs.copyFileSync(result.backupPath, corruptPath);
    const handle = fs.openSync(corruptPath, 'r+');
    try {
      // Corrupt the header so the file cannot even open as a database.
      fs.writeSync(handle, Buffer.from('NOT-A-SQLITE-FILE-AT-ALL'), 0, 24, 0);
    } finally {
      fs.closeSync(handle);
    }
    assert.equal(verifyBackup(corruptPath), false);
  });

  it('label-is-part-of-backup-filename: a labelled backup carries the label', () => {
    const labelled = backupDatabase(dbPath, destDir, {label: 'pre-backfill'});
    assert.ok(
      path.basename(labelled.backupPath).includes('.pre-backfill-'),
      labelled.backupPath,
    );
    const plain = backupDatabase(dbPath, destDir);
    assert.ok(!path.basename(plain.backupPath).includes('.pre-backfill-'), plain.backupPath);
  });

  it('corrupt-source-aborts-backup: integrity_check runs on the source before any backup is written', () => {
    const corruptSource = path.join(tmpDir, 'corrupt-source.db');
    fs.copyFileSync(dbPath, corruptSource);
    const handle = fs.openSync(corruptSource, 'r+');
    try {
      // Corrupt a data page (not the header): the file still opens,
      // but integrity_check must catch it before VACUUM INTO runs.
      const garbage = Buffer.alloc(512, 0xaa);
      fs.writeSync(handle, garbage, 0, garbage.length, 4096);
    } finally {
      fs.closeSync(handle);
    }
    const failingDir = path.join(tmpDir, 'corrupt-source-backups');
    assert.throws(() => backupDatabase(corruptSource, failingDir), /integrity_check failed/);
    const written = fs.existsSync(failingDir)
      ? fs.readdirSync(failingDir).filter((f) => f.endsWith('.db'))
      : [];
    assert.deepEqual(written, []);
  });

  it('pruneBackups-retention: periodic 7 days, pre-migration 30 days, unknown files untouched', async () => {
    const {pruneBackups} = await import('../scripts/backup-db.ts');
    const pruneDir = path.join(tmpDir, 'prune');
    fs.mkdirSync(pruneDir, {recursive: true});
    const plant = (name: string, ageDays: number): void => {
      const filePath = path.join(pruneDir, name);
      fs.writeFileSync(filePath, 'old');
      const mtime = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
      fs.utimesSync(filePath, mtime, mtime);
    };
    plant('source.db.periodic-2026-11-20T06-00-00-000Z.bak.db', 8);
    plant('source.db.periodic-2026-11-30T06-00-00-000Z.bak.db', 1);
    plant('source.db.pre-backfill-2026-10-25T06-00-00-000Z.bak.db', 31);
    plant('source.db.pre-multi-gateway-2026-11-01T06-00-00-000Z.bak.db', 29);
    plant('notes.txt', 40);
    plant('random.db', 40);

    const pruned = pruneBackups(pruneDir);
    assert.deepEqual(
      pruned.deleted.sort(),
      [
        'source.db.periodic-2026-11-20T06-00-00-000Z.bak.db',
        'source.db.pre-backfill-2026-10-25T06-00-00-000Z.bak.db',
      ].sort(),
    );
    const remaining = fs.readdirSync(pruneDir).sort();
    assert.deepEqual(remaining, [
      'notes.txt',
      'random.db',
      'source.db.periodic-2026-11-30T06-00-00-000Z.bak.db',
      'source.db.pre-multi-gateway-2026-11-01T06-00-00-000Z.bak.db',
    ]);
  });
});
