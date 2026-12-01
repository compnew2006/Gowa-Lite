// Helper script: run the multi-gateway migration in a fresh child
// process against the DB at argv[2] and print the result as JSON.
//
// Usage: node tests/helpers/run-migration.ts <dbPath>
// Env: GOWA_URL / GOWA_USERNAME / GOWA_PASSWORD / GOWA_WEBHOOK_SECRET
// are honoured (getGowaConfig reads DB first, then env), exactly as a
// real server start would. The parent test builds the DB file first
// (old-schema or fresh) and inspects it afterwards.
const dbPath = process.argv[2];
if (!dbPath) {
  console.error('usage: run-migration.ts <dbPath>');
  process.exit(2);
}
process.env.GOWA_LITE_DB_PATH = dbPath;

const {migrateSingleGatewayToFirstConnection} = await import(
  '../../server/db/migrate-multi-gateway.ts'
);
const {closeDatabaseSafely} = await import('../../server/db/connection.ts');
const {bootstrapSchema} = await import('../../server/db/schema.ts');

// Task 3.4 (D9): the schema no longer builds at import — bootstrap it
// before the migration, exactly as a real server start would.
bootstrapSchema();

try {
  const result = await migrateSingleGatewayToFirstConnection();
  // Marker prefix: the migration itself logs to stdout too.
  console.log(`MIGRATION_RESULT ${JSON.stringify(result)}`);
} finally {
  closeDatabaseSafely();
}
