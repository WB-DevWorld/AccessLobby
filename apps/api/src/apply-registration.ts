/** Protected-runner CLI only (ADR 031). Never expose this as an HTTP route.
 * Applies the operator-recorded sign-up setting to the IAM realm with the same
 * private admin path as other protected IAM work, then reads it back. */
import { Pool } from 'pg';
import { readActivationToken } from './activation-worker.js';
import { internalBase } from './provision-app.js';
import { readRegistrationSetting } from './platform-registration.js';
import { databaseUrl } from './database-url.js';

export const registrationApplyContract = 'accesslobby.registration-apply.v0.1' as const;
const realm = 'accesslobby-first-party';

export class RegistrationApplyError extends Error {
  constructor(public readonly code: string) { super(code); }
}
const fail = (code: string): never => { throw new RegistrationApplyError(code); };

interface RealmFlags { registrationAllowed?: unknown; verifyEmail?: unknown }
export interface ApplyOptions { token: string; base?: string; fetcher?: typeof fetch; deployDefault?: string }

function deployDefault(value: string | undefined): boolean | null {
  if (value === undefined || value === '') return null;
  if (value !== 'true' && value !== 'false') return fail('invalid_deploy_default');
  return value === 'true';
}

export async function applyRegistration(pool: Pool, mode: 'check' | 'apply', options: ApplyOptions) {
  const base = internalBase(options.base ?? 'http://iam:8080');
  const fetcher = options.fetcher ?? fetch;
  const fallback = deployDefault(options.deployDefault);
  const endpoint = `${base}/admin/realms/${encodeURIComponent(realm)}`;
  const request = (init: RequestInit = {}) => fetcher(endpoint, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${options.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
  const readRealm = async () => {
    const response = await request();
    if (!response.ok) fail(response.status === 401 || response.status === 403 ? 'iam_admin_token_refused' : 'iam_unavailable');
    const flags = await response.json() as RealmFlags;
    if (typeof flags.registrationAllowed !== 'boolean' || typeof flags.verifyEmail !== 'boolean') fail('iam_realm_unreadable');
    return { registrationAllowed: flags.registrationAllowed as boolean, verifyEmail: flags.verifyEmail as boolean };
  };
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Hold the setting row so a console change cannot interleave with this apply.
    const row = await readRegistrationSetting(db, true);
    const before = await readRealm();
    const report = {
      contract: registrationApplyContract, realm, recorded: !!row, desired: row ? row.enabled : null,
      version: row?.version ?? '0', realmRegistrationAllowed: before.registrationAllowed, realmVerifyEmail: before.verifyEmail,
      deployDefault: fallback, deployDefaultMatches: row && fallback !== null ? fallback === row.enabled : null,
      inSync: row ? before.registrationAllowed === row.enabled : null,
    };
    if (!row || mode === 'check') {
      await db.query('ROLLBACK');
      return { ...report, state: row ? (report.inSync ? 'in-sync' : 'drift') : 'no-recorded-setting' };
    }
    // Open sign-up must require a verified email (ADR 028, PR 165).
    if (row.enabled && !before.verifyEmail) fail('registration_requires_verified_email');
    if (before.registrationAllowed !== row.enabled) {
      // Partial representation: the engine updates only the fields supplied.
      const written = await request({ method: 'PUT', body: JSON.stringify({ registrationAllowed: row.enabled }) });
      if (!written.ok) fail('iam_update_refused');
    }
    const after = await readRealm();
    if (after.registrationAllowed !== row.enabled || after.verifyEmail !== before.verifyEmail) fail('iam_readback_mismatch');
    const first = row.applied_version !== row.version || row.applied_enabled !== row.enabled;
    if (first) {
      await db.query(`UPDATE platform_registration_setting SET applied_version=version,applied_enabled=enabled,applied_at=now()
        WHERE singleton`);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES(NULL,'operator.registration.applied','platform_setting','registration',$1)`, [row.reference]);
    }
    await db.query('COMMIT');
    return { ...report, state: 'applied' as const, realmRegistrationAllowed: after.registrationAllowed, inSync: true,
      changedRealm: before.registrationAllowed !== row.enabled, recordedApplication: first };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0] === '--check' ? 'check' : args[0] === '--apply' ? 'apply' : null;
  if (args.length !== 2 || !mode || args[1] !== '--token-stdin') {
    throw new RegistrationApplyError('usage: apply-registration --check|--apply --token-stdin');
  }
  const database = databaseUrl();
  if (!database) throw new RegistrationApplyError('protected_configuration_required');
  const token = await readActivationToken(process.stdin, !!process.stdin.isTTY);
  const pool = new Pool({ connectionString: database, max: 1 });
  try {
    const result = await applyRegistration(pool, mode, { token, base: process.env.IAM_INTERNAL_URL,
      deployDefault: process.env.PUBLIC_REGISTRATION_ENABLED });
    console.info(JSON.stringify(result));
    if (result.state === 'drift') process.exitCode = 3;
  } finally { await pool.end(); }
}

if (process.argv[1]?.endsWith('/apply-registration.js') || process.argv[1]?.endsWith('/apply-registration.ts')) {
  main().catch(error => {
    console.error(error instanceof RegistrationApplyError ? error.message : 'Registration apply failed; inspect protected configuration');
    process.exitCode = 1;
  });
}
