/** Protected-host entry point. Person IDs/references never belong in argv or logs. */
import { createDatabasePool } from './database.js';
import { invalidatePersonAuthentication, readAuthenticationInvalidationRequest } from './invalidate-person-authentication.js';
import { databaseUrl } from './database-url.js';

async function main() {
  const [flag, path, extra] = process.argv.slice(2);
  const database = databaseUrl();
  if (flag !== '--request' || !path || extra || !database) throw new Error('Invalid protected request');
  const request = await readAuthenticationInvalidationRequest(path);
  const pool = createDatabasePool(database);
  try {
    const result = await invalidatePersonAuthentication(pool, request);
    console.info(JSON.stringify({ event: 'person.authentication_invalidation.completed', changed: result.changed }));
  } finally { await pool.end(); }
}

main().catch(() => {
  console.error('person_authentication_invalidation_failed');
  process.exitCode = 1;
});
