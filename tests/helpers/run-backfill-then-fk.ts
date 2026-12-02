// Helper script: run the legacy-connection backfill and then the
// foreign-key migration in a fresh child process against the DB at
// argv[2] and print the result as JSON.
//
// Usage: node tests/helpers/run-backfill-then-fk.ts <dbPath>
// The parent test builds the legacy DB file first (generated in-test
// from the live schema, with '' rows) and inspects the printed result. The child process exists
// so the legacy file gets its own DB connection (the parent test's
// in-process singleton already owns a different DB file).
const dbPath = process.argv[2];
if (!dbPath) {
  console.error('usage: run-backfill-then-fk.ts <dbPath>');
  process.exit(2);
}
process.env.GOWA_LITE_DB_PATH = dbPath;

const {bootstrapSchema, closeDatabaseSafely, db, DEVICE_TABLES} = await import('../../server/db.ts');
const {backfillLegacyConnectionIds} = await import(
  '../../server/db/migrate-multi-gateway.ts'
);
const {applyConnectionForeignKeys} = await import(
  '../../server/db/foreign-keys-migration.ts'
);

// Task 3.4 (D9): the schema no longer builds at import — bootstrap it
// before the backfill, exactly as a real server start would.
bootstrapSchema();

try {
  const backfill = backfillLegacyConnectionIds();
  let emptyAfterBackfill = 0;
  for (const {table} of DEVICE_TABLES) {
    const row = db
      .prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE connection_id = ''`)
      .get() as {n: number};
    emptyAfterBackfill += Number(row?.n ?? 0);
  }
  const fk = applyConnectionForeignKeys();
  const integrity = (
    db.prepare('PRAGMA integrity_check').get() as {integrity_check: string}
  ).integrity_check;
  const violations = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  console.log(
    `BACKFILL_THEN_FK ${JSON.stringify({
      backfillStatus: backfill.status,
      emptyAfterBackfill,
      fkApplied: fk.applied,
      fkSkippedEmpty: fk.skippedEmpty,
      integrity,
      violations: violations.length,
    })}`,
  );
} finally {
  closeDatabaseSafely();
}
