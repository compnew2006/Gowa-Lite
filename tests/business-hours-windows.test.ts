import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import type {BusinessHoursSettingsInput} from '../server/db.ts';

/**
 * Task 3.8 (D11) — `business_hour_windows` without uniqueness.
 *
 * Zod already rejects duplicate/overlapping windows before the repo,
 * so the repo layer is the guarantee under test here — it is tested
 * directly, not through the API. Saving the same window twice must
 * store ONE row, and the database itself must refuse a duplicate
 * (UNIQUE index) as defense in depth. Bootstrapping a DB that already
 * holds duplicates dedups them first (keeping the lowest id) and only
 * then creates the index, so the migration never fails on live data.
 *
 * Only node/test modules are imported statically; server modules are
 * imported dynamically in before(), AFTER GOWA_LITE_DB_PATH is set.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-business-hours-windows-'));
const dbPath = path.join(tmpDir, 'windows.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL;
delete process.env.GOWA_USERNAME;
delete process.env.GOWA_PASSWORD;
delete process.env.GOWA_WEBHOOK_SECRET;
delete process.env.BLOCK_PRIVATE_GOWA_URL;

const DEVICE = 'd1';
const WINDOW = {days: [1, 2, 3, 4, 5], start_time: '09:00', end_time: '17:00'};
const OTHER_WINDOW = {days: [6, 0], start_time: '10:00', end_time: '14:00'};

function input(windows: BusinessHoursSettingsInput['windows']): BusinessHoursSettingsInput {
  return {
    enabled: true,
    utc_offset_min: 180,
    away_messages: ['away'],
    min_delay_min: 1,
    max_delay_min: 5,
    windows,
  };
}

describe('business-hour windows uniqueness (D11)', () => {
  let dbMod: typeof import('../server/db.ts');
  let connId: string;

  before(async () => {
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    connId = dbMod.createGowaConnection({name: 'Windows GW', url: 'http://127.0.0.1:3000'}).id;
  });

  after(async () => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function windowCount(deviceId = DEVICE): number {
    return Number(
      (
        dbMod.db
          .prepare('SELECT COUNT(*) AS n FROM business_hour_windows WHERE connection_id = ? AND device_id = ?')
          .get(connId, deviceId) as {n: number}
      ).n,
    );
  }

  it('saving the same window twice stores one row', () => {
    const saved = dbMod.upsertBusinessHoursSettings(DEVICE, input([WINDOW, WINDOW]), connId);
    assert.equal(saved.windows.length, 1, 'the repo must dedup identical windows');
    assert.equal(windowCount(), 1);
    assert.deepEqual(saved.windows[0].days, [1, 2, 3, 4, 5]);
  });

  it('the same days in a different order are the same window', () => {
    dbMod.upsertBusinessHoursSettings(
      DEVICE,
      input([{...WINDOW, days: [5, 4, 3, 2, 1]}, {...WINDOW, days: [1, 2, 3, 4, 5]}]),
      connId,
    );
    assert.equal(windowCount(), 1, 'days are canonicalised (sorted) before storage');
    assert.deepEqual(dbMod.getBusinessHoursSettings(DEVICE, connId).windows[0].days, [1, 2, 3, 4, 5]);
  });

  it('distinct windows are kept, and re-saving replaces instead of duplicating', () => {
    dbMod.upsertBusinessHoursSettings(DEVICE, input([WINDOW, OTHER_WINDOW]), connId);
    assert.equal(windowCount(), 2);
    dbMod.upsertBusinessHoursSettings(DEVICE, input([WINDOW, OTHER_WINDOW]), connId);
    assert.equal(windowCount(), 2, 'a re-save must not add rows');
  });

  it('the database itself refuses a duplicate window (UNIQUE index)', () => {
    dbMod.upsertBusinessHoursSettings(DEVICE, input([WINDOW]), connId);
    assert.throws(
      () =>
        dbMod.db
          .prepare(
            'INSERT INTO business_hour_windows (connection_id, device_id, days, start_time, end_time) VALUES (?, ?, ?, ?, ?)',
          )
          .run(connId, DEVICE, JSON.stringify([1, 2, 3, 4, 5]), '09:00', '17:00'),
      /UNIQUE constraint failed/,
    );
    assert.equal(windowCount(), 1);
    const indexes = dbMod.db
      .prepare("SELECT name, \"unique\" FROM pragma_index_list('business_hour_windows')")
      .all() as {name: string; unique: number}[];
    assert.ok(
      indexes.some((i) => i.name === 'idx_business_hour_windows_unique' && i.unique === 1),
      `expected a unique idx_business_hour_windows_unique, got ${JSON.stringify(indexes)}`,
    );
  });

  it('bootstrapping a DB with duplicates dedups them first, then creates the index', () => {
    // A fresh device, so the count starts at zero.
    const device = 'd2';
    // Simulate a pre-3.8 DB: drop the index, plant two identical rows.
    dbMod.db.exec('DROP INDEX IF EXISTS idx_business_hour_windows_unique');
    dbMod.db
      .prepare(
        'INSERT INTO business_hour_windows (connection_id, device_id, days, start_time, end_time) VALUES (?, ?, ?, ?, ?)',
      )
      .run(connId, device, JSON.stringify([1, 2, 3, 4, 5]), '09:00', '17:00');
    dbMod.db
      .prepare(
        'INSERT INTO business_hour_windows (connection_id, device_id, days, start_time, end_time) VALUES (?, ?, ?, ?, ?)',
      )
      .run(connId, device, JSON.stringify([1, 2, 3, 4, 5]), '09:00', '17:00');
    assert.equal(windowCount(device), 2, 'setup: two identical rows planted');
    dbMod.bootstrapSchema();
    assert.equal(windowCount(device), 1, 'bootstrap must dedup before creating the index');
    const indexes = dbMod.db
      .prepare("SELECT name FROM pragma_index_list('business_hour_windows')")
      .all() as {name: string}[];
    assert.ok(indexes.some((i) => i.name === 'idx_business_hour_windows_unique'));
    // And bootstrap is idempotent: a second run changes nothing.
    dbMod.bootstrapSchema();
    assert.equal(windowCount(device), 1);
  });

  it('bootstrapping dedups [1,2] vs [2,1] as one window and canonicalises the survivor (review fix, item 6)', () => {
    const device = 'd3';
    const insert = dbMod.db.prepare(
      'INSERT INTO business_hour_windows (connection_id, device_id, days, start_time, end_time) VALUES (?, ?, ?, ?, ?)',
    );
    // The UNIQUE index keys on the raw `days` text, so both rows plant
    // fine — they are only duplicates once the days are canonicalised.
    const first = Number(insert.run(connId, device, JSON.stringify([1, 2]), '09:00', '17:00').lastInsertRowid);
    insert.run(connId, device, JSON.stringify([2, 1]), '09:00', '17:00');
    assert.equal(windowCount(device), 2, 'setup: [1,2] and [2,1] planted');
    dbMod.bootstrapSchema();
    assert.equal(windowCount(device), 1, 'bootstrap must treat [1,2] and [2,1] as one window');
    const survivor = dbMod.db
      .prepare('SELECT id, days FROM business_hour_windows WHERE connection_id = ? AND device_id = ?')
      .get(connId, device) as {id: number; days: string};
    assert.equal(survivor.id, first, 'the lowest id survives');
    assert.equal(survivor.days, JSON.stringify([1, 2]), 'the survivor is rewritten to canonical days');
    // And a later [1,2] save must not recreate the duplicate: the
    // UNIQUE index now sees the same canonical text.
    dbMod.upsertBusinessHoursSettings(device, input([{days: [1, 2], start_time: '09:00', end_time: '17:00'}]), connId);
    assert.equal(windowCount(device), 1);
    dbMod.bootstrapSchema();
    assert.equal(windowCount(device), 1);
  });
});
