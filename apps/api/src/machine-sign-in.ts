import { calculateJwkThumbprint, createRemoteJWKSet, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { MachineIdentityStore, machineIdentitiesContract, machineIdentityState, permittedApplication, usableApplication, type MachineIdentityState } from './machine-identities.js';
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
 *
 * MID-003: a token is good for every app of the identity's own owner, so one
 * of those could show it to another. It is therefore never accepted for an app
 * of another owner, which takes a pass made for that app alone.
 */
export async function machineEntry(pool: Pool, machine: VerifiedMachine, clientId: unknown) {
  if (!validClientId(clientId)) return fail(400, 'invalid_machine_entry_query');
  const access = await currentMachineAccess(pool, machine, clientId, null);
  return access?.ownApplication ? entryAnswer(access, clientId) : fail(403, 'machine_access_denied');
}

export const validClientId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value);

interface MachineAccess {
  id: string; kind: 'service' | 'ai_agent'; name: string; organizationId: string | null; expiresAt: Date; applicationId: string;
  access: 'read' | 'write'; ownApplication: boolean; person: { id: string; expiresAt: Date } | null;
  /** MID-005: the person wants to be asked before each change. `change` is the one they said yes to, for this pass. */
  asksBeforeChange: boolean; change: { id: string; summary: string } | null;
}

/**
 * Everything an identity needs to act in one app, read from the live records in
 * one statement: approved, its key in place since before the sign-in, and
 * allowed in the app by its own owner or by the app's. With a person's
 * permission (MID-004) also that it still stands, that the person is active,
 * still uses the app and may still enter it; the lower access counts.
 */
export async function currentMachineAccess(db: Pool | PoolClient, machine: VerifiedMachine, clientId: string, personPermissionId: string | null,
  changeId: string | null = null): Promise<MachineAccess | null> {
  const row = (await db.query<{ id: string; kind: 'service' | 'ai_agent'; name: string; owner_organization_id: string | null; expires_at: Date; application_id: string;
    own_access: 'read' | 'write' | null; allowed_access: 'read' | 'write' | null; person_id: string | null; person_access: 'read' | 'write' | null; person_expires_at: Date | null;
    asks_before_change: boolean | null; change_summary: string | null }>(
    `SELECT m.id,m.kind,m.name,m.owner_organization_id,m.expires_at,a.id AS application_id,
        CASE WHEN ${usableApplication} THEN x.access END AS own_access,g.access AS allowed_access,
        d.person_id,d.access AS person_access,d.expires_at AS person_expires_at,d.asks_before_change,
        (SELECT h.summary FROM agent_change_requests h WHERE h.id=$5 AND h.permission_id=d.id AND h.answer='allowed') AS change_summary
      FROM machine_identities m
      JOIN machine_identity_sign_in s ON s.machine_identity_id=m.id AND s.status='ready' AND s.ready_at<to_timestamp($3::bigint+1)
      JOIN applications a ON a.client_id=$2 AND a.status='active'
      LEFT JOIN machine_identity_applications x ON x.machine_identity_id=m.id AND x.application_id=a.id
      LEFT JOIN machine_app_permissions g ON g.machine_identity_id=m.id AND g.application_id=a.id AND ${permittedApplication}
      LEFT JOIN person_agent_permissions d ON d.id=$4 AND d.machine_identity_id=m.id AND d.application_id=a.id AND ${currentPersonPermission}
      WHERE m.id=$1 AND ${machineIdentityState}='approved'`, [machine.identityId, clientId, machine.issuedAt, personPermissionId, changeId])).rows[0];
  const access = row?.own_access ?? row?.allowed_access;
  if (!row || !access || (personPermissionId !== null && !row.person_id)) return null;
  // A change counts only while the person's permission still asks for one and the agent itself may change things there.
  const change = changeId !== null && row.change_summary !== null && row.asks_before_change && access === 'write' ? { id: changeId, summary: row.change_summary } : null;
  if (changeId !== null && !change) return null;
  return { id: row.id, kind: row.kind, name: row.name, organizationId: row.owner_organization_id, expiresAt: row.expires_at, applicationId: row.application_id,
    access: row.person_access === 'read' && !change ? 'read' : access, ownApplication: row.own_access !== null,
    person: row.person_id ? { id: row.person_id, expiresAt: row.person_expires_at! } : null,
    asksBeforeChange: row.asks_before_change === true && access === 'write', change };
}

/** MID-004. SQL for a person's permission `d` that agent `m` may use in app `a` now. */
export const currentPersonPermission = `d.ended_at IS NULL AND d.expires_at>clock_timestamp() AND m.kind='ai_agent' AND a.trust_class='first_party'
  AND EXISTS(SELECT 1 FROM persons q WHERE q.id=d.person_id AND q.status='active')
  AND EXISTS(SELECT 1 FROM person_application_connections c WHERE c.person_id=d.person_id AND c.client_id=a.client_id AND c.disconnected_at IS NULL)
  AND (a.admission<>'grant_required' OR EXISTS(SELECT 1 FROM application_grants e WHERE e.person_id=d.person_id AND e.application_id=a.id
    AND e.status='active' AND (e.expires_at IS NULL OR e.expires_at>clock_timestamp())))`;

/** One answer for every reason to refuse: an app does not learn why, or what else the identity may use. */
export function entryAnswer(access: MachineAccess, clientId: string) {
  return { contract: machineEntryContract, identity: { id: access.id, kind: access.kind, name: access.name, organizationId: access.organizationId,
    expiresAt: access.expiresAt.toISOString() }, application: { clientId, access: access.access },
    ...(access.person ? { person: { id: access.person.id, expiresAt: access.person.expiresAt.toISOString() } } : {}),
    // This pass is for this one change. The app carries out each change number once.
    ...(access.change ? { change: access.change } : {}) };
}
