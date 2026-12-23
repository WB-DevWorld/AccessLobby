import type { Pool } from 'pg';
import { machineIdentityState } from './machine-identities.js';
import { machineAudience, machineClientId, machineKeyAlgorithm, machineTokenSeconds, type MachinePublicKey } from './machine-sign-in.js';
import { internalBase } from './provision-app.js';

/**
 * MID-002. The private activation worker's second job: keep the sign-in
 * service in step with the register of services and AI agents. It creates one
 * client for an approved identity with a public key, updates it when the key is
 * replaced, and switches it off when the identity is stopped or ends.
 *
 * No database lock is held while the sign-in service is called, so the stop
 * switch is never kept waiting. Whatever happens here, `machineEntry` reads the
 * register live and is what decides.
 */
const marker = 'accesslobby.machine.identity';
const realm = 'accesslobby-first-party';

interface MachineClient {
  id?: string; clientId: string; description?: string; enabled: boolean; protocol: string; publicClient: boolean; bearerOnly: boolean; clientAuthenticatorType: string;
  standardFlowEnabled: boolean; implicitFlowEnabled: boolean; directAccessGrantsEnabled: boolean; serviceAccountsEnabled: boolean;
  fullScopeAllowed: boolean; redirectUris: string[]; webOrigins: string[]; defaultClientScopes: string[]; optionalClientScopes: string[];
  attributes: Record<string, string>; protocolMappers: { name: string; protocol: string; protocolMapper: string; config: Record<string, string> }[];
}

/** No name is set: names of clients are copied into email texts, which are for apps people sign in to. */
export function machineClientRepresentation(id: string, key: MachinePublicKey, keyId: string, enabled: boolean): MachineClient {
  const algorithm = machineKeyAlgorithm(key);
  return {
    clientId: machineClientId(id), description: 'A service or AI agent registered in AccessLobby', enabled, protocol: 'openid-connect',
    publicClient: false, bearerOnly: false, clientAuthenticatorType: 'client-jwt', standardFlowEnabled: false, implicitFlowEnabled: false,
    directAccessGrantsEnabled: false, serviceAccountsEnabled: true, fullScopeAllowed: false, redirectUris: [], webOrigins: [],
    defaultClientScopes: [], optionalClientScopes: [],
    attributes: { [marker]: id, 'use.jwks.string': 'true', 'jwks.string': JSON.stringify({ keys: [{ ...key, use: 'sig', alg: algorithm, kid: keyId }] }),
      'token.endpoint.auth.signing.alg': algorithm, 'access.token.lifespan': String(machineTokenSeconds),
      'use.refresh.tokens': 'false', 'client_credentials.use_refresh_token': 'false' },
    protocolMappers: [{ name: 'accesslobby-machine-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
      config: { 'included.custom.audience': machineAudience, 'access.token.claim': 'true', 'id.token.claim': 'false' } }],
  };
}

export class MachineClientConflict extends Error {}

/** Create or update the identity's own client, then read it back. A client that is not marked as this identity's is never touched. */
export async function reconcileMachineClient(base: string, token: string, wanted: MachineClient, fetcher: typeof fetch = fetch): Promise<void> {
  const endpoint = `${internalBase(base)}/admin/realms/${realm}/clients`;
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(endpoint + path, { ...init, headers: { authorization: `Bearer ${token}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}) }, redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Sign-in service refused a machine client request (${response.status})`);
    return response;
  };
  const find = async () => (await (await call(`?clientId=${encodeURIComponent(wanted.clientId)}`)).json() as MachineClient[])
    .find(client => client.clientId === wanted.clientId);
  const existing = await find();
  if (existing) {
    if (existing.attributes?.[marker] !== wanted.attributes[marker]) throw new MachineClientConflict();
    await call(`/${encodeURIComponent(existing.id!)}`, { method: 'PUT', body: JSON.stringify({ ...wanted, id: existing.id }) });
  } else if (!wanted.enabled) return;
  else await call('', { method: 'POST', body: JSON.stringify(wanted) });
  const id = existing?.id ?? (await find())?.id;
  if (!id) throw new Error('Machine client missing after registration');
  const saved = await (await call(`/${encodeURIComponent(id)}`)).json() as MachineClient;
  const plain = ['enabled', 'protocol', 'publicClient', 'bearerOnly', 'clientAuthenticatorType', 'standardFlowEnabled', 'implicitFlowEnabled',
    'directAccessGrantsEnabled', 'serviceAccountsEnabled', 'fullScopeAllowed'] as const;
  const mapper = saved.protocolMappers?.length === 1 ? saved.protocolMappers[0] : undefined;
  if (plain.some(field => saved[field] !== wanted[field]) || Object.entries(wanted.attributes).some(([name, value]) => saved.attributes?.[name] !== value) ||
      saved.redirectUris?.length || saved.webOrigins?.length || mapper?.protocolMapper !== 'oidc-audience-mapper' ||
      mapper.config['included.custom.audience'] !== machineAudience || mapper.config['included.client.audience']) {
    throw new Error('Machine client differs from the register');
  }
}

export type MachineTickResult = { machine: 'idle' } | { machine: 'ready' | 'closed' | 'waiting' | 'failed'; identityId: string };

/** At most one identity per pass. A failure is retried later, from one minute up to an hour apart. */
export async function machineSignInTick(config: { pool: Pool; base: string; fetcher?: typeof fetch }, token: () => Promise<string>): Promise<MachineTickResult> {
  const { pool } = config;
  // Claiming moves the next attempt ahead, so a crash or a second worker cannot repeat it at once.
  const row = (await pool.query<{ machine_identity_id: string; public_key: MachinePublicKey; key_id: string; revision: number; client_may_exist: boolean;
    wanted: boolean; reference: string | null }>(`WITH due AS (
      SELECT s.machine_identity_id AS id,s.client_may_exist AS existed,m.decision_reference AS reference,${machineIdentityState}='approved' AS wanted
      FROM machine_identity_sign_in s JOIN machine_identities m ON m.id=s.machine_identity_id
      WHERE s.status<>'closed' AND s.next_attempt_at<=clock_timestamp()
        AND ((s.status='waiting' AND ${machineIdentityState}='approved') OR ${machineIdentityState} IN ('stopped','rejected','expired'))
      ORDER BY s.next_attempt_at,s.machine_identity_id LIMIT 1 FOR UPDATE OF s SKIP LOCKED)
    UPDATE machine_identity_sign_in s SET attempts=s.attempts+1,client_may_exist=s.client_may_exist OR due.wanted,
      next_attempt_at=clock_timestamp()+make_interval(mins => least(60,power(2,least(s.attempts,6))::int))
    FROM due WHERE s.machine_identity_id=due.id
    RETURNING s.machine_identity_id,s.public_key,s.key_id,s.revision,due.existed AS client_may_exist,due.wanted,due.reference`)).rows[0];
  if (!row) return { machine: 'idle' };
  const id = row.machine_identity_id;
  const finish = async (status: 'ready' | 'closed') => {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      // A key replaced meanwhile has a newer revision and stays waiting for its own pass.
      const saved = await db.query(`UPDATE machine_identity_sign_in SET status=$2,last_error=NULL,attempts=0,next_attempt_at=clock_timestamp(),
        ready_at=CASE WHEN $2='ready' THEN clock_timestamp() ELSE ready_at END WHERE machine_identity_id=$1 AND revision=$3 AND status<>'closed'`, [id, status, row.revision]);
      if (saved.rowCount && row.reference) await db.query(`INSERT INTO operator_audit_events(action,target_type,target_id,reference)
        VALUES($1,'machine_identity',$2,$3)`, [`machine_identity.sign_in_${status}`, id, row.reference]);
      await db.query('COMMIT');
      return saved.rowCount ? status : 'waiting' as const;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  };
  try {
    if (row.wanted || row.client_may_exist) {
      await reconcileMachineClient(config.base, await token(), machineClientRepresentation(id, row.public_key, row.key_id, row.wanted), config.fetcher);
    }
    return { machine: await finish(row.wanted ? 'ready' : 'closed'), identityId: id };
  } catch (error) {
    const conflict = error instanceof MachineClientConflict;
    // A conflict on closing leaves someone else's client alone; the register already refuses this identity.
    await pool.query(`UPDATE machine_identity_sign_in SET status=$2,last_error=$3 WHERE machine_identity_id=$1 AND revision=$4 AND status<>'closed'`,
      [id, conflict ? row.wanted ? 'failed' : 'closed' : 'waiting', conflict ? 'sign_in_client_conflict' : 'sign_in_service_unavailable', row.revision]);
    return { machine: conflict && row.wanted ? 'failed' : 'waiting', identityId: id };
  }
}
