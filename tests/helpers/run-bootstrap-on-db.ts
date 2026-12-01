// Helper script: import server/db.ts against the DB at argv[2] (which
// must NOT throw, even if the schema is broken), then call
// bootstrapSchema() and report whether it threw and with what message.
//
// Usage: node tests/helpers/run-bootstrap-on-db.ts <dbPath>
// The parent test inspects the printed BOOTSTRAP_RESULT line. The child
// process exists so the broken file gets its own DB connection (the
// parent test's in-process singleton already owns a different DB file).
const dbPath = process.argv[2];
if (!dbPath) {
  console.error('usage: run-bootstrap-on-db.ts <dbPath>');
  process.exit(2);
}
process.env.GOWA_LITE_DB_PATH = dbPath;

let importOk = false;
let bootstrapThrew = false;
let errorMessage = '';
let dbMod: typeof import('../../server/db.ts') | undefined;
try {
  dbMod = await import('../../server/db.ts');
  importOk = true;
  try {
    dbMod.bootstrapSchema();
  } catch (err) {
    bootstrapThrew = true;
    errorMessage = err instanceof Error ? err.message : String(err);
  }
} catch (err) {
  errorMessage = err instanceof Error ? err.message : String(err);
} finally {
  try {
    dbMod?.closeDatabaseSafely();
  } catch {
    // ignore
  }
}
console.log(
  `BOOTSTRAP_RESULT ${JSON.stringify({importOk, bootstrapThrew, errorMessage})}`,
);
