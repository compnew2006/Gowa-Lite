import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';

/**
 * Track A2: canned-responses repository unit tests (in-process temp DB).
 *
 * Follows tests/phase4-rbac.test.ts: GOWA_LITE_DB_PATH is set before the
 * server/db.ts import so the schema is created against the temp file.
 * This file never spawns a server, so it stays independent of
 * tests/canned-responses.test.ts (each test file runs in its own process).
 */

describe('canned responses repository', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-canned-repo-'));
  const dbPath = path.join(tmpDir, 'repo.db');
  let dbMod: typeof import('../server/db.ts');

  before(async () => {
    process.env.GOWA_LITE_DB_PATH = dbPath;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    // Task 3.2 (D5): canned_responses.created_by now references
    // users(id), so the tests' hardcoded creator id 7 must exist as a
    // real user row (the assertions keep using 7 verbatim).
    dbMod.db
      .prepare(
        `INSERT INTO users (id, username, display_name, role, password_hash)
         VALUES (7, 'manager', 'المدير', 'admin', 'repo-test')`,
      )
      .run();
  });

  after(() => {
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('creates and lists responses in creation order with creator info', () => {
    assert.deepEqual(dbMod.listCannedResponses(), []);
    const first = dbMod.createCannedResponse({
      title: 'تحية',
      body: 'أهلًا بك.',
      createdById: 7,
      createdByName: 'المدير',
    });
    assert.equal(first.id, 1);
    assert.equal(first.title, 'تحية');
    assert.equal(first.body, 'أهلًا بك.');
    assert.equal(first.created_by, 7);
    assert.equal(first.created_by_name, 'المدير');
    assert.ok(first.created_at.length > 0);
    assert.equal(first.created_at, first.updated_at);

    const second = dbMod.createCannedResponse({
      title: 'أسعار',
      body: 'الأسعار تبدأ من 10.',
      createdById: 7,
      createdByName: 'المدير',
    });
    const listed = dbMod.listCannedResponses();
    assert.equal(listed.length, 2);
    assert.equal(listed[0].id, first.id);
    assert.equal(listed[1].id, second.id);
    assert.equal(dbMod.getCannedResponseById(second.id)?.title, 'أسعار');
    assert.equal(dbMod.getCannedResponseById(9999), undefined);
  });

  it('updates title/body and refreshes updated_at, returns null for unknown ids', () => {
    const created = dbMod.createCannedResponse({
      title: 'مواعيد',
      body: 'نفتح 8 صباحًا.',
      createdById: 7,
      createdByName: 'المدير',
    });
    const updated = dbMod.updateCannedResponse(created.id, {title: 'مواعيد العمل'});
    assert.ok(updated);
    assert.equal(updated.title, 'مواعيد العمل');
    assert.equal(updated.body, 'نفتح 8 صباحًا.');
    assert.ok(updated.updated_at >= created.updated_at);

    const bodyOnly = dbMod.updateCannedResponse(created.id, {body: 'نفتح 8 صباحًا حتى 3 عصرًا.'});
    assert.ok(bodyOnly);
    assert.equal(bodyOnly.title, 'مواعيد العمل');
    assert.equal(bodyOnly.body, 'نفتح 8 صباحًا حتى 3 عصرًا.');

    assert.equal(dbMod.updateCannedResponse(9999, {title: 'x'}), null);
    assert.equal(dbMod.updateCannedResponse(created.id, {}), null);
  });

  it('deletes by id and reports whether a row existed', () => {
    const created = dbMod.createCannedResponse({
      title: 'للحذف',
      body: 'نص مؤقت.',
      createdById: 7,
      createdByName: 'المدير',
    });
    assert.equal(dbMod.deleteCannedResponse(created.id), true);
    assert.equal(dbMod.getCannedResponseById(created.id), undefined);
    assert.equal(dbMod.deleteCannedResponse(created.id), false);
  });
});
