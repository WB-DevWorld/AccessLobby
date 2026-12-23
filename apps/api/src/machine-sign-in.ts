import { calculateJwkThumbprint, createRemoteJWKSet, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { MachineIdentityStore, machineIdentitiesContract, machineIdentityState, usableApplication, type MachineIdentityState } from './machine-identities.js';
import { OperatorError } from './operators.js';

export const machineEntryContract = 'accesslobby.machine-entry.v0.1' as const;
/** The only audience in a machine's token. The person API requires `accesslobby-api`, so it refuses these tokens. */
export const machineAudience = 'accesslobby-machine' as const;
export const machineTokenSeconds = 300;
export const machineClientId = (id: string) => `machine-${id}`;
const machineClient = /^machine-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const encoded = (value: unknown, minimum: number, maximum: number): value is string =>
  typeof value === 'string' && value.length >= minimum && value.length <= maximum && /^[A-Za-z0-9_-]+$/.test(value);

export type MachinePublicKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string } | { kty: 'RSA'; n: string; e: 'AQAB' };
export const machineKeyAlgorithm = (key: MachinePublicKey) => key.kty === 'EC' ? 'ES256' as const : 'RS256' as const;

/**
 * Accepts one public key in JWK form: P-256, or RSA of 2048 to 4096 bits. A key
 * that carries any private part is refused with its own code, because its
 * owner has just sent a secret and must make a new pair.
 */
export async function parseMachineKey(input: unknown): Promise<{ key: MachinePublicKey; keyId: string }> {
  const invalid = () => fail(400, 'invalid_machine_key');
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const jwk = input as Record<string, unknown>;
  if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some(member => member in jwk)) return fail(400, 'machine_key_is_private');
  let key: MachinePublicKey;
  if (jwk.kty === 'EC' && jwk.crv === 'P-256' && encoded(jwk.x, 43, 43) && encoded(jwk.y, 43, 43)) {
    key = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  } else if (jwk.kty === 'RSA' && jwk.e === 'AQAB' && encoded(jwk.n, 342, 683)) {
    const modulus = Buffer.from(jwk.n, 'base64url');
    if (modulus.length < 256 || modulus.length > 512 || modulus[0]! < 0x80) return invalid();
    key = { kty: 'RSA', n: jwk.n, e: 'AQAB' };
  } else return invalid();
  // Importing proves an EC point is on the curve.
  try { await importJWK(key as JWK, machineKeyAlgorithm(key)); } catch { return invalid(); }
  return { key, keyId: await calculateJwkThumbprint(key as JWK) };
}

/** MID-002. The owner registers or replaces the public key; the private worker does the rest. */
export class MachineSignInStore extends MachineIdentityStore {
  constructor(pool: Pool) { super(pool); }

  /**
   * Body `{ "publicKey": <JWK>, "expectedVersion": n }`. Replacing a key pauses
   * sign-in until the new one is in place, so a leaked key stops working at once.
   */
  async setKey(personId: string, actor: AuthenticatedSubject, id: unknown, input: unknown) {
    const body = input as { publicKey?: unknown; expectedVersion?: unknown } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'expectedVersion,publicKey' ||
        !Number.isSafeInteger(body.expectedVersion)) return fail(400, 'invalid_machine_key');
    const { key, keyId } = await parseMachineKey(body.publicKey);
    return this.inTransaction(actor, async db => {
      const row = await this.managed(db, personId, actor, id, 'UPDATE');
      const current = (await db.query<{ state: MachineIdentityState; key_id: string | null }>(`SELECT ${machineIdentityState} AS state,
        (SELECT key_id FROM machine_identity_sign_in s WHERE s.machine_identity_id=m.id) AS key_id FROM machine_identities m WHERE m.id=$1`, [row.id])).rows[0]!;
      if (['rejected', 'stopped', 'expired'].includes(current.state)) return fail(409, 'machine_identity_closed');
      const changed = current.key_id !== keyId;
      if (changed) {
        if (row.version !== body.expectedVersion) return fail(409, 'machine_identity_changed');
        try {
          await db.query(`INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by) VALUES($1,$2,$3,$4)
            ON CONFLICT (machine_identity_id) DO UPDATE SET public_key=EXCLUDED.public_key,key_id=EXCLUDED.key_id,submitted_by=EXCLUDED.submitted_by,
              submitted_at=clock_timestamp(),revision=machine_identity_sign_in.revision+1,status='waiting',attempts=0,next_attempt_at=clock_timestamp(),
              last_error=NULL,ready_at=NULL`, [row.id, JSON.stringify(key), keyId, personId]);
        } catch (error) {
          if ((error as { code?: string }).code === '23505') return fail(409, 'machine_key_in_use');
          throw error;
        }
        await this.changed(db, row.id, personId, 'key_set');
      }
      const identity = await this.read(db, row.id);
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, identity, changed };
    });
  }
}

export interface VerifiedMachine { identityId: string; issuedAt: number }
export type VerifyMachine = (token: string) => Promise<VerifiedMachine>;

export function validateMachineClaims(payload: JWTPayload): VerifiedMachine {
  const identityId = typeof payload.azp === 'string' ? machineClient.exec(payload.azp)?.[1] : undefined;
  const now = Math.floor(Date.now() / 1000);
  if (!identityId || payload.aud !== machineAudience || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
      payload.iat! > now + 5 || payload.exp! - payload.iat! > machineTokenSeconds) throw new Error('Invalid machine token');
  return { identityId, issuedAt: payload.iat! };
}

export function machineTokenVerifier(issuer: string, jwksUri: string): VerifyMachine {
  const keys = createRemoteJWKSet(new URL(jwksUri));
  return async token => validateMachineClaims((await jwtVerify(token, keys, { issuer, audience: machineAudience,
    algorithms: ['RS256'], clockTolerance: 5, requiredClaims: ['exp', 'iat', 'azp'] })).payload);
}

/**
 * MID-002. An app passes on the token a service or agent showed it and names
 * itself; the answer is what that identity may do there now. It is read live, so
 * a stop, a passed end date or a replaced key counts at once, whatever
 * the token says. No person is resolved, created or returned.
 */
export async function machineEntry(pool: Pool, machine: VerifiedMachine, clientId: unknown) {
  if (typeof clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(clientId)) return fail(400, 'invalid_machine_entry_query');
  const row = (await pool.query<{ id: string; kind: 'service' | 'ai_agent'; name: string; owner_organization_id: string | null; expires_at: Date; access: 'read' | 'write' }>(
    `SELECT m.id,m.kind,m.name,m.owner_organization_id,m.expires_at,x.access FROM machine_identities m
      JOIN machine_identity_sign_in s ON s.machine_identity_id=m.id AND s.status='ready' AND s.ready_at<to_timestamp($3::bigint+1)
      JOIN machine_identity_applications x ON x.machine_identity_id=m.id
      JOIN applications a ON a.id=x.application_id AND a.client_id=$2 AND ${usableApplication}
      WHERE m.id=$1 AND ${machineIdentityState}='approved'`, [machine.identityId, clientId, machine.issuedAt])).rows[0];
  // One answer for every reason: an app does not learn why, or what else the identity may use.
  if (!row) return fail(403, 'machine_access_denied');
  return { contract: machineEntryContract, identity: { id: row.id, kind: row.kind, name: row.name, organizationId: row.owner_organization_id,
    expiresAt: row.expires_at.toISOString() }, application: { clientId, access: row.access } };
}
