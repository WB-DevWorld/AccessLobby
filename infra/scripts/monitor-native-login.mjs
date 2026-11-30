/** CI-only probe of the actual monitor SQL against the owned native IAM store.
 * Connection factories are supplied by the recovery driver, never CLI/config. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const privilegesSql = `SELECT current_user=$1 AND session_user=$1 AS exact_login,
 current_setting('default_transaction_read_only')='on' AS read_only_default,
 current_setting('transaction_read_only')='on' AS read_only,
 (SELECT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
  AND NOT rolreplication AND NOT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS unprivileged_role,
 NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
  WHERE r.rolname=current_user) AS no_role_membership,
 NOT has_table_privilege(current_user,'public.credential','SELECT') AND
 NOT has_table_privilege(current_user,'public.user_entity','SELECT') AND
 NOT has_table_privilege(current_user,'public.client','SELECT') AS sensitive_tables_denied,
 NOT has_table_privilege(current_user,'public.realm','SELECT') AND
 NOT has_table_privilege(current_user,'public.realm_enabled_event_types','SELECT') AND
 NOT has_table_privilege(current_user,'public.event_entity','SELECT') AS column_grants_only,
 (SELECT bool_and(NOT has_table_privilege(current_user,t,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
  FROM unnest(ARRAY['public.realm','public.realm_enabled_event_types','public.event_entity',
   'public.credential','public.user_entity','public.client']) t) AS writes_denied`;

function metrics(value) {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), ['eventsEnabled', 'loginErrors', 'loginErrorsRecorded']);
  assert.equal(typeof value.eventsEnabled, 'boolean'); assert.equal(typeof value.loginErrorsRecorded, 'boolean');
  assert(Number.isSafeInteger(value.loginErrors) && value.loginErrors >= 0 && value.loginErrors <= 1000000000);
  return { eventsEnabled: value.eventsEnabled, loginErrorsRecorded: value.loginErrorsRecorded, loginErrors: value.loginErrors };
}

export async function qualifyNativeLoginCounter({ fixedSql, database, openOwner, openMonitor, setEventTypes,
  failLogin, environment = process.env }) {
  assert.equal(environment.CI, 'true'); assert.equal(environment.GITHUB_ACTIONS, 'true');
  assert.match(database, /^al_recovery_iam_(before|after)$/);
  assert(typeof fixedSql === 'string' && fixedSql.startsWith('SELECT json_build_object('));
  const role = 'al_monitor_' + randomBytes(12).toString('hex'), password = randomBytes(32).toString('hex');
  let owner, reader, created = false, failure, result, cleanupPassed = true;
  try {
    owner = await openOwner();
    // Both interpolated values are freshly generated lowercase hex; no caller
    // input or credential ever enters process arguments or report fields.
    await owner.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
      NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1 PASSWORD '${password}'`); created = true;
    await owner.query(`ALTER ROLE "${role}" SET default_transaction_read_only=on`);
    await owner.query(`ALTER ROLE "${role}" SET statement_timeout='5s'`);
    await owner.query(`ALTER ROLE "${role}" SET search_path=pg_catalog,public`);
    await owner.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
    await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await owner.query(`GRANT SELECT(id,name,events_enabled) ON public.realm TO "${role}"`);
    await owner.query(`GRANT SELECT(realm_id,value) ON public.realm_enabled_event_types TO "${role}"`);
    await owner.query(`GRANT SELECT(realm_id,type,event_time) ON public.event_entity TO "${role}"`);
    reader = await openMonitor({ user: role, password });
    let privilegeProof;
    async function read() {
      try {
        await reader.query('BEGIN READ ONLY');
        await reader.query('SET LOCAL statement_timeout=5000');
        const permissions = (await reader.query(privilegesSql, [role])).rows;
        assert.equal(permissions.length, 1);
        assert.deepEqual(Object.keys(permissions[0]).sort(), ['column_grants_only', 'exact_login', 'no_role_membership',
          'read_only', 'read_only_default', 'sensitive_tables_denied', 'unprivileged_role', 'writes_denied']);
        assert(Object.values(permissions[0]).every(value => value === true), 'Native monitor privileges exceeded');
        privilegeProof = { ...permissions[0] };
        const rows = (await reader.query(fixedSql)).rows; assert.equal(rows.length, 1);
        const value = metrics(rows[0].json_build_object);
        await reader.query('COMMIT'); return value;
      } catch (error) { try { await reader.query('ROLLBACK'); } catch {} throw error; }
    }
    await setEventTypes([]);
    const defaults = await read(); assert.equal(defaults.eventsEnabled, true); assert.equal(defaults.loginErrorsRecorded, true);
    await setEventTypes(['LOGOUT']);
    const excluded = await read(); assert.equal(excluded.eventsEnabled, true); assert.equal(excluded.loginErrorsRecorded, false);
    await setEventTypes(['LOGIN_ERROR']);
    const before = await read(); assert.equal(before.eventsEnabled, true); assert.equal(before.loginErrorsRecorded, true);
    assert.equal(await failLogin(), true, 'Genuine native browser password refusal was not established');
    const until = performance.now() + 10000; let after;
    do {
      after = await read();
      if (after.loginErrors === before.loginErrors + 1) break;
      assert(after.loginErrors <= before.loginErrors + 1, 'Unexpected additional native login errors');
      if (performance.now() < until) await new Promise(done => setTimeout(done, 250));
    } while (performance.now() < until);
    assert.equal(after.eventsEnabled, true); assert.equal(after.loginErrorsRecorded, true);
    assert.equal(after.loginErrors, before.loginErrors + 1, 'Native failed login did not increment the fixed monitor query');
    result = { fixedMonitorSqlUsed: true, nativeSchemaUsed: true, separateMonitorLogin: true,
      privileges: privilegeProof, defaultEmptyTypesRecordLoginError: true, explicitExclusionRefused: true,
      explicitLoginErrorTypeRecorded: true, genuineBrowserPasswordRefusal: true,
      loginErrorsBefore: before.loginErrors, loginErrorsAfter: after.loginErrors };
  } catch (error) { failure = error; }
  finally {
    if (reader) try { await reader.end(); } catch { cleanupPassed = false; }
    if (owner && created) try {
      await owner.query(`DROP OWNED BY "${role}"`); await owner.query(`DROP ROLE "${role}"`);
      const remaining = (await owner.query('SELECT count(*)::integer AS count FROM pg_roles WHERE rolname=$1', [role])).rows;
      assert.equal(remaining.length, 1); assert.equal(remaining[0].count, 0);
    } catch { cleanupPassed = false; }
    if (owner) try { await owner.end(); } catch { cleanupPassed = false; }
  }
  if (!cleanupPassed) failure ??= new Error('native_monitor_cleanup_failed');
  if (failure) throw failure;
  return { ...result, cleanupPassed };
}
