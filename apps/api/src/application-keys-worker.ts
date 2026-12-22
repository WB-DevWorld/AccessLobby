import type { Pool } from 'pg';
import { applicationKeyAlgorithm, type ApplicationPublicKey } from './application-keys.js';
import { internalBase } from './provision-app.js';
import { disableIamClient } from './suspend-app.js';

/**
 * DEV-003. The private activation worker also copies an app's keys to its
 * client in the sign-in service. It changes only how that client proves itself:
 * addresses, scopes and everything else stay as they were approved.
 */
const realm = 'accesslobby-first-party';
type Client = Record<string, unknown> & { id?: string; clientId?: string; enabled?: boolean; publicClient?: boolean; clientAuthenticatorType?: string;
  redirectUris?: string[]; attributes?: Record<string, string> };
export interface WantedKeys { clientId: string; redirectUri: string; required: boolean; keys: { key: ApplicationPublicKey; keyId: string }[] }

/** A state this worker must not change. The code is shown to the app's managers. */
export class KeySettingsConflict extends Error {
  constructor(readonly code: 'sign_in_settings_differ' | 'administrator_secret_in_use') { super(code); }
}

export const keySet = (keys: WantedKeys['keys']) => JSON.stringify({ keys: keys.map(({ key, keyId }) =>
  ({ ...key, use: 'sig', alg: applicationKeyAlgorithm(key), kid: keyId })) });

export async function applyClientKeys(base: string, token: string, wanted: WantedKeys, fetcher: typeof fetch = fetch): Promise<void> {
  if (wanted.required && !wanted.keys.length) throw new KeySettingsConflict('sign_in_settings_differ');
  const endpoint = `${internalBase(base)}/admin/realms/${realm}/clients`;
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(endpoint + path, { ...init, headers: { authorization: `Bearer ${token}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}) }, redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Sign-in service refused a client key request (${response.status})`);
    return response;
  };
  const found = (await (await call(`?clientId=${encodeURIComponent(wanted.clientId)}`)).json() as Client[]).filter(client => client.clientId === wanted.clientId);
  if (found.length !== 1 || !found[0]!.id) throw new KeySettingsConflict('sign_in_settings_differ');
  const path = `/${encodeURIComponent(found[0]!.id)}`, read = async () => await (await call(path)).json() as Client;
  const client = await read();
  if (client.clientId !== wanted.clientId || client.enabled !== true || client.redirectUris?.length !== 1 || client.redirectUris[0] !== wanted.redirectUri) {
    throw new KeySettingsConflict('sign_in_settings_differ');
  }
  // An administrator may have given this app a secret by hand. Replacing that here would stop its sign-ins.
  if (client.publicClient === false && client.clientAuthenticatorType !== 'client-jwt') throw new KeySettingsConflict('administrator_secret_in_use');
  const any = wanted.keys.length > 0, keys = any ? keySet(wanted.keys) : '';
  await call(path, { method: 'PUT', body: JSON.stringify({ ...client, publicClient: !wanted.required,
    clientAuthenticatorType: any ? 'client-jwt' : 'client-secret',
    // A signing algorithm is not fixed: two keys of different kinds may overlap. Each key names its own.
    attributes: { ...client.attributes, 'use.jwks.string': String(any), 'jwks.string': keys } }) });
  const saved = await read();
  if (saved.publicClient !== !wanted.required || (any && saved.clientAuthenticatorType !== 'client-jwt') || (saved.attributes?.['jwks.string'] ?? '') !== keys ||
      (saved.attributes?.['use.jwks.string'] ?? 'false') !== String(any) || saved.redirectUris?.length !== 1 || saved.redirectUris[0] !== wanted.redirectUri ||
      saved.attributes?.['pkce.code.challenge.method'] !== client.attributes?.['pkce.code.challenge.method']) {
    throw new Error('Client keys differ from the register');
  }
}

export type KeysTickResult = { keys: 'idle' } | { keys: 'in_place' | 'waiting'; applicationId: string };

/** At most one app per pass. A failure is retried later, from two minutes up to an hour apart. */
export async function applicationKeysTick(config: { pool: Pool; base: string; fetcher?: typeof fetch }, token: () => Promise<string>): Promise<KeysTickResult> {
  const { pool } = config;
  // Claiming moves the next attempt ahead, so a crash or a second worker cannot repeat it at once.
  // No lock is held while the sign-in service is called.
  const claimed = (await pool.query<{ id: string }>(`WITH due AS (
      SELECT s.application_id AS id FROM application_key_settings s JOIN applications a ON a.id=s.application_id
      WHERE s.applied_revision<s.revision AND s.next_attempt_at<=clock_timestamp() AND a.status='active' AND a.trust_class='first_party'
      ORDER BY s.next_attempt_at,s.application_id LIMIT 1 FOR UPDATE OF s SKIP LOCKED)
    UPDATE application_key_settings s SET attempts=s.attempts+1,
      next_attempt_at=clock_timestamp()+make_interval(mins => least(60,power(2,least(s.attempts+1,6))::int))
    FROM due WHERE s.application_id=due.id RETURNING s.application_id AS id`)).rows[0];
  if (!claimed) return { keys: 'idle' };
  const { id } = claimed;
  // Read again on its own: one snapshot must hold both the revision and the keys it stands for.
  const row = (await pool.query<{ revision: number; required: boolean; client_id: string; redirect_uri: string; keys: WantedKeys['keys'] }>(
    `SELECT s.revision,s.required,a.client_id,a.redirect_uri,
      (SELECT COALESCE(json_agg(json_build_object('key',k.public_key,'keyId',k.key_id) ORDER BY k.added_at,k.id),'[]') FROM application_keys k
        WHERE k.application_id=a.id AND k.removed_at IS NULL) AS keys
      FROM application_key_settings s JOIN applications a ON a.id=s.application_id WHERE s.application_id=$1`, [id])).rows[0]!;
  try {
    const access = await token();
    await applyClientKeys(config.base, access, { clientId: row.client_id, redirectUri: row.redirect_uri, required: row.required, keys: row.keys }, config.fetcher);
    // The app may have been suspended while its client was being written, which would have switched it back on.
    const active = (await pool.query("SELECT 1 FROM applications WHERE id=$1 AND status='active'", [id])).rowCount;
    if (!active) await disableIamClient(internalBase(config.base), realm, access, row.client_id, config.fetcher);
    // A change made meanwhile has a newer revision and stays waiting for its own pass.
    await pool.query(`UPDATE application_key_settings SET applied_revision=greatest(applied_revision,$2),
      last_error=CASE WHEN revision=$2 THEN NULL ELSE last_error END WHERE application_id=$1`, [id, row.revision]);
    return { keys: 'in_place', applicationId: id };
  } catch (error) {
    await pool.query('UPDATE application_key_settings SET last_error=$3 WHERE application_id=$1 AND revision=$2',
      [id, row.revision, error instanceof KeySettingsConflict ? error.code : 'sign_in_service_unavailable']);
    return { keys: 'waiting', applicationId: id };
  }
}
