import type { PoolClient } from 'pg';

/**
 * Least-privilege database role for the API process (launch review A18).
 *
 * The migration job keeps the schema owner. The API can then connect as a
 * role that may read and write rows, but cannot create, alter or drop schema
 * objects, truncate tables, or change history tables after the fact.
 */

/** History tables: no DELETE for the runtime role; their triggers refuse every change too. */
export const appendOnlyTables = ['operator_audit_events', 'application_events', 'organization_events', 'organization_membership_terms',
  'application_description_history', 'authority_events', 'organization_unit_events', 'person_application_organization_choices', 'ai_requests',
  'machine_identities', 'machine_identity_applications', 'machine_identity_events', 'machine_app_requesters', 'machine_app_registrations',
  'sharing_requests', 'sharing_decisions', 'company_checks', 'sharing_deletions', 'organization_sharing_decisions',
  'organization_stop_deletions', 'member_stop_deletions', 'machine_app_permissions', 'person_agent_permissions', 'agent_change_requests',
  'terms_versions', 'person_terms_acceptances', 'application_change_requests',
  'organization_departures', 'organization_departure_apps', 'billing_plans', 'organization_invoices', 'organization_standing_changes'] as const;

const roleName = /^[a-z][a-z0-9_]{2,62}$/;

export class RuntimeRoleError extends Error {
  constructor(readonly code: 'invalid_runtime_role' | 'invalid_runtime_password' | 'runtime_role_is_owner') { super(code); }
}

export function runtimeRoleName(value: string | undefined): string {
  if (!value || !roleName.test(value)) throw new RuntimeRoleError('invalid_runtime_role');
  return value;
}

const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Creates or updates a login role with no special attributes. */
export async function ensureRuntimeLogin(db: PoolClient, role: string, password: string): Promise<void> {
  runtimeRoleName(role);
  if (password.length < 24 || password.length > 256 || /[\u0000-\u001f]/.test(password)) {
    throw new RuntimeRoleError('invalid_runtime_password');
  }
  const owner = (await db.query<{ current_user: string }>('SELECT current_user')).rows[0]?.current_user;
  if (owner === role) throw new RuntimeRoleError('runtime_role_is_owner');
  const exists = (await db.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount === 1;
  const attributes = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT';
  // DDL cannot take bind parameters; the name is validated and both values are quoted.
  await db.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${identifier(role)} WITH ${attributes} PASSWORD ${literal(password)}`);
}

/**
 * Grants exactly row access on every table in `schema`. Safe to repeat on
 * every deploy, so tables added by later migrations are covered.
 */
export async function grantRuntimeAccess(db: PoolClient, role: string, schema: string,
  options: { connect?: boolean } = {}): Promise<{ tables: number }> {
  runtimeRoleName(role);
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new RuntimeRoleError('invalid_runtime_role');
  const r = identifier(role), s = identifier(schema);
  if (options.connect !== false) {
    const database = (await db.query<{ name: string }>('SELECT current_database() AS name')).rows[0]!.name;
    await db.query(`GRANT CONNECT ON DATABASE ${identifier(database)} TO ${r}`);
  }
  await db.query(`REVOKE CREATE ON SCHEMA ${s} FROM ${r}`);
  await db.query(`GRANT USAGE ON SCHEMA ${s} TO ${r}`);
  await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${s} FROM ${r}`);
  await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${s} TO ${r}`);
  for (const table of appendOnlyTables) {
    const present = (await db.query('SELECT 1 FROM pg_tables WHERE schemaname=$1 AND tablename=$2', [schema, table])).rowCount === 1;
    // UPDATE stays granted because locking reads (FOR SHARE/UPDATE) need it;
    // the table's own triggers still refuse every change.
    if (present) await db.query(`REVOKE DELETE ON ${s}.${identifier(table)} FROM ${r}`);
  }
  // The migration ledger belongs to the migration job only.
  if ((await db.query('SELECT 1 FROM pg_tables WHERE schemaname=$1 AND tablename=$2', [schema, 'schema_migrations'])).rowCount === 1) {
    await db.query(`REVOKE ALL ON ${s}.schema_migrations FROM ${r}`);
  }
  // Only the migration job sets how long history is kept (HIS-001).
  if ((await db.query('SELECT 1 FROM pg_tables WHERE schemaname=$1 AND tablename=$2', [schema, 'history_period'])).rowCount === 1) {
    await db.query(`REVOKE INSERT, UPDATE, DELETE ON ${s}.history_period FROM ${r}`);
  }
  await db.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${s} TO ${r}`);
  const tables = (await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM pg_tables WHERE schemaname=$1", [schema])).rows[0]!.count;
  return { tables: Number(tables) };
}
