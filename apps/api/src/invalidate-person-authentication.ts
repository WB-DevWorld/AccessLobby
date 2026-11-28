/** Protected runner only. This module deliberately has no public HTTP route. */
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Pool } from 'pg';
import { validId } from './organizations.js';
import { validOperatorReference } from './operators.js';

export const personAuthenticationInvalidationContract = 'accesslobby.person-authentication-invalidation.v0.1' as const;
export interface PersonAuthenticationInvalidationRequest {
  contract: typeof personAuthenticationInvalidationContract;
  personId: string;
  expectedStatusVersion: string;
  reference: string;
}
export class AuthenticationInvalidationError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
const fail = (status: number, code: string): never => { throw new AuthenticationInvalidationError(status, code); };
export function parseAuthenticationInvalidationRequest(value: unknown): PersonAuthenticationInvalidationRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(400, 'invalid_authentication_invalidation_request');
  const request = value as Record<string, unknown>;
  const keys = ['contract', 'personId', 'expectedStatusVersion', 'reference'];
  if (Object.keys(request).length !== keys.length || keys.some(key => !Object.hasOwn(request, key)) ||
      request.contract !== personAuthenticationInvalidationContract || !validId(request.personId) ||
      !validOperatorReference(request.reference) || typeof request.expectedStatusVersion !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(request.expectedStatusVersion) || BigInt(request.expectedStatusVersion) > 9223372036854775807n) {
    return fail(400, 'invalid_authentication_invalidation_request');
  }
  return { contract: personAuthenticationInvalidationContract, personId: request.personId.toLowerCase(),
    expectedStatusVersion: request.expectedStatusVersion, reference: request.reference };
}

/** Exact, bounded, literal JSON in a private regular request file. The file
 * remains open while identity/mode and stable bytes are checked twice. */
export async function readAuthenticationInvalidationRequest(path: string): Promise<PersonAuthenticationInvalidationRequest> {
  if (typeof path !== 'string' || !isAbsolute(path)) return fail(400, 'invalid_authentication_invalidation_file');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    const uid = process.getuid?.();
    if (!before.isFile() || (before.mode & 0o7777n) !== 0o600n || uid === undefined || before.uid !== BigInt(uid) ||
        before.nlink !== 1n || before.size < 2n || before.size > 4096n) return fail(400, 'invalid_authentication_invalidation_file');
    const bytes = Buffer.alloc(4097); let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const after = await handle.stat({ bigint: true }), named = await lstat(path, { bigint: true });
    for (const current of [after, named]) {
      if (!current.isFile() || ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].some(key =>
        current[key as keyof typeof current] !== before[key as keyof typeof before])) return fail(400, 'invalid_authentication_invalidation_file');
    }
    if (length !== Number(before.size) || length > 4096) return fail(400, 'invalid_authentication_invalidation_file');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    // This flat request uses only literal ASCII IDs, version, contract and
    // reference. Escapes and duplicate keys are deliberately not a profile.
    const fields = [...text.matchAll(/"([^"\\]*)"\s*:/g)].map(match => match[1]);
    if (text.includes('\\') || fields.length !== 4 || new Set(fields).size !== 4) return fail(400, 'invalid_authentication_invalidation_request');
    return parseAuthenticationInvalidationRequest(JSON.parse(text));
  } finally { await handle.close(); }
}

/** Invalidate prior human authentication without changing the durable person,
 * current status, provider links, operator grants or domain/business records. */
export async function invalidatePersonAuthentication(pool: Pool, input: unknown) {
  const request = parseAuthenticationInvalidationRequest(input);
  const db = await pool.connect();
  try {
    await db.query('BEGIN'); await db.query("SET LOCAL statement_timeout='5000ms'");
    // References are unique to this protected action, including concurrent
    // commands for different people. No new table or public mutation is added.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [JSON.stringify(['person-authentication-invalidation', request.reference])]);
    const person = (await db.query<{ status_version: string; session_not_before: string }>(
      'SELECT status_version,session_not_before FROM persons WHERE id=$1 FOR UPDATE', [request.personId])).rows[0];
    if (!person) return fail(404, 'authentication_invalidation_person_not_found');
    const previous = (await db.query<{ target_id: string }>(`SELECT target_id FROM operator_audit_events
      WHERE action='person.authentication_invalidated' AND target_type='person' AND reference=$1 FOR SHARE`, [request.reference])).rows;
    if (previous.some(event => event.target_id !== request.personId)) return fail(409, 'authentication_invalidation_reference_conflict');
    if (previous.length) {
      await db.query('COMMIT');
      return { contract: personAuthenticationInvalidationContract, changed: false, sessionNotBefore: Number(person.session_not_before),
        statusVersion: person.status_version, receiptCount: 0 };
    }
    if (person.status_version !== request.expectedStatusVersion) return fail(409, 'authentication_invalidation_stale');
    const changed = (await db.query<{ status_version: string; session_not_before: string }>(`UPDATE persons
      SET session_not_before=GREATEST(session_not_before,floor(extract(epoch FROM clock_timestamp()))::bigint+1),
      status_version=status_version+1,updated_at=now() WHERE id=$1 RETURNING status_version,session_not_before`, [request.personId])).rows[0]!;
    const removed = await db.query('DELETE FROM peer_session_receipts WHERE person_id=$1', [request.personId]);
    await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES(NULL,'person.authentication_invalidated','person',$1,$2)`, [request.personId, request.reference]);
    await db.query('COMMIT');
    return { contract: personAuthenticationInvalidationContract, changed: true, sessionNotBefore: Number(changed.session_not_before),
      statusVersion: changed.status_version, receiptCount: removed.rowCount ?? 0 };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}
