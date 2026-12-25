import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { useAgentChange } from './agent-changes.js';
import { currentMachineAccess, entryAnswer, validClientId, type VerifiedMachine } from './machine-sign-in.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

export const machinePassContract = 'accesslobby.machine-pass.v0.1' as const;
export const machinePassSeconds = 300;
const passPattern = /^almp_[A-Za-z0-9_-]{43}$/;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const hash = (pass: string) => createHash('sha256').update(pass).digest('hex');
export const isMachinePass = (value: string) => passPattern.test(value);

/**
 * MID-003. A signed-in service or agent swaps its token for a pass that works
 * in one app only. An app that receives a pass cannot use it anywhere else,
 * which is what makes apps of different owners safe to use.
 *
 * Body `{ "clientId": "<app>" }`, and `"permissionId"` when an AI agent acts
 * for a person who allowed it (MID-004), with `"changeId"` for the one change the
 * person said yes to (MID-005). The pass is shown once; only its hash is kept,
 * and it is removed after it ends.
 */
export async function issueMachinePass(pool: Pool, machine: VerifiedMachine, input: unknown) {
  const body = input as { clientId?: unknown; permissionId?: unknown; changeId?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || !validClientId(body.clientId) ||
      Object.keys(body).some(key => !['clientId', 'permissionId', 'changeId'].includes(key)) ||
      ('permissionId' in body && !validId(body.permissionId)) || ('changeId' in body && (!validId(body.changeId) || !('permissionId' in body)))) return fail(400, 'invalid_machine_pass');
  const permissionId = 'permissionId' in body ? (body.permissionId as string).toLowerCase() : null;
  const changeId = 'changeId' in body ? (body.changeId as string).toLowerCase() : null, clientId = body.clientId;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const access = await currentMachineAccess(db, machine, clientId, permissionId, changeId);
    if (!access) return fail(403, 'machine_access_denied');
    if (changeId) await useAgentChange(db, changeId, permissionId!);
    const pass = `almp_${randomBytes(32).toString('base64url')}`;
    const row = (await db.query<{ expires_at: Date }>(`WITH old AS (DELETE FROM machine_passes WHERE pass_hash IN
        (SELECT pass_hash FROM machine_passes WHERE expires_at<now() ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED))
      INSERT INTO machine_passes(pass_hash,machine_identity_id,application_id,person_permission_id,token_issued_at,created_at,expires_at,change_request_id)
      VALUES($1,$2,$3,$4,to_timestamp($5::bigint),now(),now()+make_interval(secs => $6),$7) RETURNING expires_at`,
    [hash(pass), access.id, access.applicationId, permissionId, machine.issuedAt, machinePassSeconds, changeId])).rows[0]!;
    await db.query('COMMIT');
    // Whom the agent acts for is told to the app, not to the agent.
    return { contract: machinePassContract, pass, expiresAt: row.expires_at.toISOString(), application: { clientId, access: access.access,
      ...(access.asksBeforeChange && !changeId ? { asksBeforeChange: true as const } : {}) } };
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}

/** The app's side: the same live check as for a token, for the one app the pass was made for. */
export async function machinePassEntry(pool: Pool, pass: string, clientId: unknown) {
  if (!validClientId(clientId)) return fail(400, 'invalid_machine_entry_query');
  const row = (await pool.query<{ machine_identity_id: string; person_permission_id: string | null; change_request_id: string | null; issued_at: number }>(`SELECT p.machine_identity_id,p.person_permission_id,p.change_request_id,
      extract(epoch FROM p.token_issued_at)::int AS issued_at FROM machine_passes p JOIN applications a ON a.id=p.application_id AND a.client_id=$2
      WHERE p.pass_hash=$1 AND p.expires_at>clock_timestamp()`, [hash(pass), clientId])).rows[0];
  const access = row && await currentMachineAccess(pool, { identityId: row.machine_identity_id, issuedAt: row.issued_at }, clientId, row.person_permission_id, row.change_request_id);
  return access ? entryAnswer(access, clientId) : fail(403, 'machine_access_denied');
}
