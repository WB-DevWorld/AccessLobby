/** Protected-host CLI only. Deliberately has no HTTP route or IAM dependency. */
import { Pool } from 'pg';
import { validId } from './organizations.js';
import { OperatorError, operatorRoles, validOperatorReference, validOperatorRole } from './operators.js';
import { roleEnd, writeRoleChange } from './platform-roles.js';
import { databaseUrl } from './database-url.js';

export async function manageOperatorRole(pool: Pool, personId: unknown, operation: unknown,
  role: unknown, reference: unknown, lastDay: unknown = null) {
  if (!validId(personId) || (operation !== 'grant' && operation !== 'revoke') ||
      !validOperatorRole(role) || !validOperatorReference(reference)) {
    throw new OperatorError(400, 'invalid_operator_role_change');
  }
  const expiresAt = roleEnd(operation, role, lastDay);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id = $1 FOR UPDATE', [personId]);
    if (!person.rows[0] || (operation === 'grant' && person.rows[0].status !== 'active')) {
      throw new OperatorError(404, 'active_operator_person_required');
    }
    // A protected shell operation has no authenticated browser-person actor.
    const changed = await writeRoleChange(db, personId, operation, role, reference, null, expiresAt);
    await db.query('COMMIT');
    return { personId: personId.toLowerCase(), role, operation, changed };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

async function main() {
  const [personId, operation, role, reference, lastDay, extra] = process.argv.slice(2);
  if (extra || !validId(personId) || !['grant', 'revoke'].includes(operation ?? '') ||
      !validOperatorRole(role) || !validOperatorReference(reference)) {
    throw new Error(`Usage: manage-operator <person-uuid> grant|revoke ${operatorRoles.join('|')} <review-reference> [last-day YYYY-MM-DD, grants only]`);
  }
  const database = databaseUrl();
  if (!database) throw new Error('DATABASE_URL required on the protected operator runner');
  const pool = new Pool({ connectionString: database, max: 1 });
  try { console.info(JSON.stringify(await manageOperatorRole(pool, personId, operation, role, reference, lastDay ?? null))); }
  finally { await pool.end(); }
}

if (process.argv[1]?.endsWith('/manage-operator.js') || process.argv[1]?.endsWith('/manage-operator.ts')) {
  main().catch(error => {
    console.error(error instanceof OperatorError ? error.code : 'Operator role change failed; check protected configuration and usage');
    process.exitCode = 1;
  });
}
