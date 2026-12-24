import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import type { AuthenticatedSubject } from './auth.js';
import { machineIdentityState, usableApplication } from './machine-identities.js';
import type { VerifiedMachine } from './machine-sign-in.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

/**
 * VER-001 and ADR 024 section 6. ZeroTrust Verify checks people and
 * organizations; AccessLobby receives and shows the outcome and checks nobody.
 */
export const verificationResultContract = 'accesslobby.verification-result.v0.1' as const;
export const accountVerificationContract = 'accesslobby.account-verification.v0.1' as const;

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const outcomes = ['pending', 'verified', 'rejected', 'withdrawn'] as const;
type Outcome = typeof outcomes[number];

/** The registered service (MID-001) that may send results. Empty means nobody may, and the route does not exist. */
export function verificationServiceId(value = process.env.VERIFICATION_SERVICE_ID): string | null {
  if (!value) return null;
  if (!validId(value)) throw new Error('VERIFICATION_SERVICE_ID must be the ID of a registered service');
  return value.toLowerCase();
}

interface VerificationResult { subject: { type: 'person' | 'organization'; id: string }; claimedValue: string | null; outcome: Outcome;
  evidenceReference: string; caseReference: string; decidedAt: Date }

const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{4,120}$/.test(value);

/** These keys and nothing else, so a document, name or number can never arrive by accident. */
export function parseVerificationResult(input: unknown): VerificationResult {
  const invalid = () => fail(400, 'invalid_verification_result');
  const aspect = (input as { aspect?: unknown } | null)?.aspect;
  const keys = ['contract', 'subject', 'aspect', 'outcome', 'evidenceReference', 'decidedAt', 'verifierCaseReference'];
  if (!exactly(input, aspect === 'organization_type' ? [...keys, 'claimedValue'] : keys) || input.contract !== verificationResultContract) return invalid();
  const { subject, outcome, evidenceReference, verifierCaseReference, decidedAt } = input;
  if (!exactly(subject, ['type', 'id']) || !validId(subject.id) || !outcomes.includes(outcome as Outcome) ||
      !reference(evidenceReference) || !reference(verifierCaseReference)) return invalid();
  const type = aspect === 'identity' ? 'person' as const : aspect === 'organization_type' ? 'organization' as const : invalid();
  if (subject.type !== type || (type === 'organization' && typeof input.claimedValue !== 'string')) return invalid();
  if (typeof decidedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(decidedAt)) return invalid();
  const decided = new Date(decidedAt);
  if (Number.isNaN(decided.getTime()) || decided.getTime() > Date.now() + 60_000) return invalid();
  return { subject: { type, id: (subject.id as string).toLowerCase() }, claimedValue: type === 'organization' ? input.claimedValue as string : null,
    outcome: outcome as Outcome, evidenceReference, caseReference: verifierCaseReference, decidedAt: decided };
}

interface ResultRow { id: string; person_id: string | null; organization_id: string | null; claimed_value: string | null; outcome: Outcome;
  case_reference: string; evidence_reference: string; decided_at: Date }
const columns = 'id,person_id,organization_id,claimed_value,outcome,case_reference,evidence_reference,decided_at';

export class VerificationResultStore extends AccountSessionsStore {
  constructor(private readonly resultPool: Pool, private readonly serviceId: string | null) { super(resultPool); }

  /**
   * Whether the subject has met the service: the person, or an active owner of
   * the organization, is connected to an app the service may change. Knowing an
   * ID is not enough to attach a result to it.
   */
  private async connected(db: PoolClient, { type, id }: VerificationResult['subject']) {
    const people = type === 'person' ? 'c.person_id=$2'
      : `c.person_id IN (SELECT r.person_id FROM organization_memberships r JOIN persons p ON p.id=r.person_id
          WHERE r.organization_id=$2 AND r.status='active' AND r.role='owner' AND p.status='active')`;
    return (await db.query(`SELECT 1 FROM machine_identities m JOIN machine_identity_applications x ON x.machine_identity_id=m.id AND x.access='write'
      JOIN applications a ON a.id=x.application_id AND ${usableApplication}
      JOIN person_application_connections c ON c.client_id=a.client_id AND c.disconnected_at IS NULL
      WHERE m.id=$1 AND ${people} LIMIT 1`, [this.serviceId, id])).rowCount === 1;
  }

  /** `POST /v1/verification-results`. Every refusal of the caller looks the same. */
  async record(machine: VerifiedMachine, input: unknown) {
    if (!this.serviceId) return fail(404, 'not_found');
    if (machine.identityId !== this.serviceId) return fail(403, 'machine_access_denied');
    const result = parseVerificationResult(input), { type, id } = result.subject;
    const db = await this.resultPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Read live, like GET /v1/machine-entry: a stop, an end date or a new key counts at once.
      const allowed = await db.query(`SELECT 1 FROM machine_identities m JOIN machine_identity_sign_in s ON s.machine_identity_id=m.id
          AND s.status='ready' AND s.ready_at<to_timestamp($2::bigint+1)
        WHERE m.id=$1 AND m.kind='service' AND ${machineIdentityState}='approved' FOR SHARE OF m`, [machine.identityId, machine.issuedAt]);
      if (!allowed.rowCount) return fail(403, 'machine_access_denied');

      const unknown = () => fail(404, 'subject_not_found');
      const subject = (await db.query<{ status: string; organization_type: string | null }>(type === 'person'
        ? 'SELECT status,NULL AS organization_type FROM persons WHERE id=$1 FOR UPDATE'
        : 'SELECT status,organization_type FROM organizations WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!subject) return unknown();
      const latest = (await db.query<ResultRow>(`SELECT ${columns} FROM verification_results WHERE ${type}_id=$1 ORDER BY decided_at DESC LIMIT 1`, [id])).rows[0];
      // Taking a result back must work even after the person disconnected the service or was suspended.
      if (!(latest && result.outcome === 'withdrawn') &&
          (subject.status !== 'active' || !await this.connected(db, result.subject))) return unknown();

      const answer = (resultId: string, changed: boolean) => ({ contract: verificationResultContract, resultId, changed });
      const earlier = (await db.query<ResultRow>(`SELECT ${columns} FROM verification_results WHERE case_reference=$1`, [result.caseReference])).rows[0];
      if (earlier) {
        if ((earlier.person_id ?? earlier.organization_id) !== id || earlier.claimed_value !== result.claimedValue || earlier.outcome !== result.outcome ||
            earlier.evidence_reference !== result.evidenceReference || earlier.decided_at.getTime() !== result.decidedAt.getTime()) return fail(409, 'case_reference_reused');
        await db.query('COMMIT');
        return answer(earlier.id, false);
      }
      // A check never carries over to a type the owner chose afterwards (ADR 023 decision 9).
      if (type === 'organization' && subject.organization_type !== result.claimedValue) return fail(409, 'subject_changed');
      if (latest && latest.decided_at >= result.decidedAt) return fail(409, 'verification_result_out_of_date');

      const resultId = randomUUID();
      const saved = await db.query(`INSERT INTO verification_results(id,person_id,organization_id,aspect,claimed_value,outcome,case_reference,evidence_reference,decided_at,recorded_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (case_reference) DO NOTHING`, [resultId, type === 'person' ? id : null, type === 'organization' ? id : null,
        type === 'person' ? 'identity' : 'organization_type', result.claimedValue, result.outcome, result.caseReference, result.evidenceReference, result.decidedAt, this.serviceId]);
      // The same reference arrived for another subject in the same moment.
      if (!saved.rowCount) return fail(409, 'case_reference_reused');
      if (type === 'organization') await db.query('UPDATE organizations SET type_status=$2 WHERE id=$1',
        [id, result.outcome === 'withdrawn' ? 'self_described' : result.outcome]);
      await db.query('COMMIT');
      return answer(resultId, true);
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** The signed-in person's own result. Apps do not receive it (ADR 024 decision 21 is open). */
  async own(personId: string, actor: AuthenticatedSubject) {
    const db = await this.resultPool.connect();
    try {
      await db.query('BEGIN');
      await this.person(db, personId, actor, 'share');
      const row = (await db.query<ResultRow>(`SELECT ${columns} FROM verification_results WHERE person_id=$1 ORDER BY decided_at DESC LIMIT 1`, [personId])).rows[0];
      await db.query('COMMIT');
      return { contract: accountVerificationContract,
        identity: row && row.outcome !== 'withdrawn' ? { outcome: row.outcome, decidedAt: row.decided_at.toISOString() } : null };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
