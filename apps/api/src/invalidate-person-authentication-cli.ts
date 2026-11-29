/** Protected-host entry point. Person IDs/references never belong in argv or logs. */
import { createDatabasePool } from './database.js';
import { invalidatePersonAuthentication, readAuthenticationInvalidationRequest } from './invalidate-person-authentication.js';

async function main() {
  const [flag, path, extra] = process.argv.slice(2);
  if (flag !== '--request' || !path || extra || !process.env.DATABASE_URL) throw new Error('Invalid protected request');
  const request = await readAuthenticationInvalidationRequest(path);
  const pool = createDatabasePool(process.env.DATABASE_URL);
  try {
    const result = await invalidatePersonAuthentication(pool, request);
    console.info(JSON.stringify({ event: 'person.authentication_invalidation.completed', changed: result.changed }));
  } finally { await pool.end(); }
}

main().catch(() => {
  console.error('person_authentication_invalidation_failed');
  process.exitCode = 1;
});
