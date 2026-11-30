/** CI-only probe of the actual monitor SQL against the owned native IAM store.
 * Connection factories are supplied by the recovery driver, never CLI/config. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const policy = types => ({ eventsEnabled: true, eventsExpiration: 600, enabledEventTypes: types, eventsListeners: [],
  adminEventsEnabled: false, adminEventsDetailsEnabled: false });
const restrictionNames = ['column_grants_only', 'exact_login', 'no_role_membership', 'read_only', 'read_only_default',
  'sensitive_tables_denied', 'unprivileged_role', 'writes_denied'];
const stages = new Set(['owner_connect', 'role_create', 'role_configure', 'column_grants', 'reader_connect',
  'read_transaction', 'privilege_shape', 'stored_policy_read', 'stored_policy_match', 'fixed_metrics_read', 'metrics_shape',
  'read_commit', 'policy_write_readback', 'default_policy_metrics', 'excluded_policy_metrics', 'included_policy_metrics',
  'browser_password_refusal', 'browser_login_form', 'browser_password_submit', 'browser_refusal_document',
  'browser_refusal_text', 'browser_refusal_controls', 'browser_context_cleanup', 'increment_readback', 'cleanup', 'sql_load',
  ...restrictionNames.map(name => 'privilege_' + name), ...Object.keys(policy([])).map(name => 'policy_' + name)]);

class NativeMonitorError extends Error {
  constructor(stage, error) {
    super('native_monitor_probe_failed'); this.stage = stage;
    this.category = ['AssertionError', 'TimeoutError', 'AbortError'].includes(error?.name) ? error.name :
      ['42P01', '42703'].includes(error?.code) ? 'native_schema_refused' :
      error?.code === '42501' ? 'native_privilege_refused' : error?.code === '28P01' ? 'native_login_refused' : 'native_operation_failed';
  }
}
export async function nativeMonitorStep(stage, work) {
  assert(stages.has(stage), 'Unknown native monitor diagnostic stage');
  try { return await work(); }
  catch (error) { throw error instanceof NativeMonitorError ? error : new NativeMonitorError(stage, error); }
}
export function nativeMonitorDiagnostic(error) {
  return error instanceof NativeMonitorError ? { stage: error.stage, category: error.category } : null;
}

/** Native GET projects defaults when the actual stored type set is empty.
 * Verify the stored set independently; explicit selections still match exactly. */
export async function verifyNativeEventPolicy(actual, types, storedTypes) {
  await nativeMonitorStep('stored_policy_match', async () => {
    assert(Array.isArray(storedTypes)); assert.deepEqual([...storedTypes].sort(), [...types].sort());
  });
  for (const [key, expected] of Object.entries(policy(types))) await nativeMonitorStep('policy_' + key, async () => {
    if (key !== 'enabledEventTypes' || types.length) assert.deepEqual(actual?.[key], expected);
    else {
      const projected = actual?.enabledEventTypes;
      assert(Array.isArray(projected) && projected.length > 0 && projected.length <= 256);
      assert(projected.every(value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,127}$/.test(value)));
      assert.equal(new Set(projected).size, projected.length); assert(projected.includes('LOGIN_ERROR'));
    }
  });
}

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
    owner = await nativeMonitorStep('owner_connect', openOwner);
    // Both interpolated values are freshly generated lowercase hex; no caller
    // input or credential ever enters process arguments or report fields.
    await nativeMonitorStep('role_create', () => owner.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
      NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1 PASSWORD '${password}'`)); created = true;
    await nativeMonitorStep('role_configure', async () => {
      await owner.query(`ALTER ROLE "${role}" SET default_transaction_read_only=on`);
      await owner.query(`ALTER ROLE "${role}" SET statement_timeout='5s'`);
      await owner.query(`ALTER ROLE "${role}" SET search_path=pg_catalog,public`);
    });
    await nativeMonitorStep('column_grants', async () => {
      await owner.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
      await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
      await owner.query(`GRANT SELECT(id,name,events_enabled) ON public.realm TO "${role}"`);
      await owner.query(`GRANT SELECT(realm_id,value) ON public.realm_enabled_event_types TO "${role}"`);
      await owner.query(`GRANT SELECT(realm_id,type,event_time) ON public.event_entity TO "${role}"`);
    });
    reader = await nativeMonitorStep('reader_connect', () => openMonitor({ user: role, password }));
    let privilegeProof;
    async function read(actual, types) {
      try {
        await nativeMonitorStep('read_transaction', async () => {
          await reader.query('BEGIN READ ONLY');
          await reader.query('SET LOCAL statement_timeout=5000');
        });
        const permissions = await nativeMonitorStep('privilege_shape', async () => {
          const rows = (await reader.query(privilegesSql, [role])).rows;
          assert.equal(rows.length, 1); assert.deepEqual(Object.keys(rows[0]).sort(), restrictionNames); return rows;
        });
        for (const key of restrictionNames) await nativeMonitorStep('privilege_' + key,
          async () => assert.equal(permissions[0][key], true, 'Native monitor privileges exceeded'));
        privilegeProof = { ...permissions[0] };
        if (actual !== undefined) {
          const stored = await nativeMonitorStep('stored_policy_read', async () => (await reader.query(
            "SELECT t.value FROM public.realm_enabled_event_types t JOIN public.realm r ON r.id=t.realm_id WHERE r.name='accesslobby-first-party' ORDER BY t.value")).rows);
          await verifyNativeEventPolicy(actual, types, stored.map(row => row?.value));
        }
        const rows = await nativeMonitorStep('fixed_metrics_read', async () => (await reader.query(fixedSql)).rows);
        const value = await nativeMonitorStep('metrics_shape', async () => { assert.equal(rows.length, 1); return metrics(rows[0].json_build_object); });
        await nativeMonitorStep('read_commit', () => reader.query('COMMIT')); return value;
      } catch (error) { try { await reader.query('ROLLBACK'); } catch {} throw error; }
    }
    async function configuredRead(types) {
      const actual = await nativeMonitorStep('policy_write_readback', async () => {
        const observed = await setEventTypes(types); assert(observed !== undefined, 'Native event policy readback required'); return observed;
      });
      return read(actual, types);
    }
    const defaults = await configuredRead([]);
    await nativeMonitorStep('default_policy_metrics', async () => { assert.equal(defaults.eventsEnabled, true); assert.equal(defaults.loginErrorsRecorded, true); });
    const excluded = await configuredRead(['LOGOUT']);
    await nativeMonitorStep('excluded_policy_metrics', async () => { assert.equal(excluded.eventsEnabled, true); assert.equal(excluded.loginErrorsRecorded, false); });
    const before = await configuredRead(['LOGIN_ERROR']);
    await nativeMonitorStep('included_policy_metrics', async () => { assert.equal(before.eventsEnabled, true); assert.equal(before.loginErrorsRecorded, true); });
    await nativeMonitorStep('browser_password_refusal', async () => assert.equal(await failLogin(), true, 'Genuine native browser password refusal was not established'));
    const until = performance.now() + 10000; let after;
    do {
      after = await read();
      if (after.loginErrors === before.loginErrors + 1) break;
      await nativeMonitorStep('increment_readback', async () => assert(after.loginErrors <= before.loginErrors + 1, 'Unexpected additional native login errors'));
      if (performance.now() < until) await new Promise(done => setTimeout(done, 250));
    } while (performance.now() < until);
    await nativeMonitorStep('increment_readback', async () => {
      assert.equal(after.eventsEnabled, true); assert.equal(after.loginErrorsRecorded, true);
      assert.equal(after.loginErrors, before.loginErrors + 1, 'Native failed login did not increment the fixed monitor query');
    });
    result = { fixedMonitorSqlUsed: true, nativeSchemaUsed: true, separateMonitorLogin: true,
      privileges: privilegeProof, defaultEmptyTypesRecordLoginError: true, explicitExclusionRefused: true,
      explicitLoginErrorTypeRecorded: true, storedPolicyVerifiedSeparatelyFromNativeDefaultProjection: true, genuineBrowserPasswordRefusal: true,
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
  if (!cleanupPassed) failure ??= new NativeMonitorError('cleanup', new Error('native_monitor_cleanup_failed'));
  if (failure) throw failure;
  return { ...result, cleanupPassed };
}
