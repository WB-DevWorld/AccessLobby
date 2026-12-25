import type { AuthenticatedSubject } from './auth.js';
import { CompanyCheckStore } from './company-checks.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';
import { deletionDays, endedPermissions, stayReference } from './sharing-ended.js';

/**
 * CNS-003, rule 8: when a person stops sharing, the company is told and deletes
 * what AccessLobby supplied within 30 days. The company sees only its private
 * ID for the person, never why they stopped. CNS-005 adds members whose organization
 * stopped sharing or removed the app, and CNS-007 members who left it or whose
 * end date there passed. A stop is worked out from the
 * decisions themselves, so none can be missed or lost.
 */
export const sharingStopsContract = 'accesslobby.sharing-stops.v0.3' as const;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

interface StopRow { application_id: string; app: string; purpose_code: string; version: number; organization_answer: number; stay: string | null; subject: string; ended_at: Date; delete_by: Date; overdue: boolean; everything: boolean; name: boolean; email: boolean; work: boolean }
interface StopReference { applicationId: string; purposeCode: string; version: number; organizationAnswer: number; stay: string | null; subject: string }
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const count = (value: unknown, least: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= least && value <= 2_147_483_647;

export function parseStopReferences(input: unknown): StopReference[] {
  const invalid = () => fail(400, 'invalid_sharing_stops');
  if (!record(input) || Object.keys(input).join() !== 'stops' || !Array.isArray(input.stops) || !input.stops.length || input.stops.length > 100) return invalid();
  const stops = input.stops.map((item: unknown): StopReference => {
    if (!record(item) || Object.keys(item).sort().join() !== 'applicationId,organizationAnswer,purposeCode,stay,subject,version' || !validId(item.applicationId) ||
        typeof item.purposeCode !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(item.purposeCode) || !count(item.version, 1) || !count(item.organizationAnswer, 0) ||
        typeof item.subject !== 'string' || !/^alx_[A-Za-z0-9_-]{43}$/.test(item.subject) ||
        !(item.stay === null || (typeof item.stay === 'string' && /^[0-9a-f]{32}$/.test(item.stay) && item.organizationAnswer === 0))) return invalid();
    return { applicationId: item.applicationId.toLowerCase(), purposeCode: item.purposeCode, version: item.version, organizationAnswer: item.organizationAnswer, stay: item.stay, subject: item.subject };
  });
  return new Set(stops.map(item => JSON.stringify(item))).size === stops.length ? stops : invalid();
}

export class SharingStopStore extends CompanyCheckStore {
  /** What the company still has to delete, oldest first. */
  async stops(personId: string, actor: AuthenticatedSubject, organizationId: unknown) {
    return this.transaction(async db => {
      const organization = await this.manager(db, personId, actor, organizationId, 'SHARE');
      const rows = (await db.query<StopRow>(`SELECT t.*,${stayReference} AS stay,a.name AS app,t.delete_by<=clock_timestamp() AS overdue FROM (${endedPermissions('r.owner_organization_id=$1')}) t
        JOIN applications a ON a.id=t.application_id WHERE t.confirmed_at IS NULL ORDER BY t.ended_at,t.subject,t.purpose_code,t.version,t.organization_answer,t.stay_id LIMIT 101`, [organization.id])).rows;
      await this.person(db, personId, actor, 'share');
      return { contract: sharingStopsContract, organization: { id: organization.id, name: organization.name }, deletionDays, truncated: rows.length > 100,
        stops: rows.slice(0, 100).map(row => ({ applicationId: row.application_id, app: row.app, purposeCode: row.purpose_code, version: row.version, organizationAnswer: row.organization_answer, stay: row.stay, subject: row.subject,
          stoppedAt: row.ended_at.toISOString(), deleteBy: row.delete_by.toISOString(), overdue: row.overdue, everything: row.everything, name: row.name, email: row.email, work: row.work })) };
    }, actor.expiresAt);
  }

  /** The company states that it deleted these. All or none are saved; repeating it changes nothing. */
  async confirmDeleted(personId: string, actor: AuthenticatedSubject, organizationId: unknown, input: unknown) {
    const stops = parseStopReferences(input);
    return this.transaction(async db => {
      const organization = await this.manager(db, personId, actor, organizationId, 'SHARE');
      const found = (await db.query<{ person_id: string }>(`SELECT t.person_id,t.application_id,t.purpose_code,t.version,t.organization_answer,t.stay_id
        FROM (${endedPermissions('r.owner_organization_id=$1')}) t JOIN jsonb_to_recordset($2::jsonb) AS w("applicationId" uuid,"purposeCode" text,version integer,"organizationAnswer" integer,stay text,subject text)
          ON w."applicationId"=t.application_id AND w."purposeCode"=t.purpose_code AND w.version=t.version AND w."organizationAnswer"=t.organization_answer AND w.subject=t.subject AND w.stay IS NOT DISTINCT FROM ${stayReference}`, [organization.id, JSON.stringify(stops)])).rows;
      if (found.length !== stops.length) return fail(409, 'sharing_stops_changed');
      const saved = await db.query(`WITH p AS (SELECT * FROM jsonb_to_recordset($3::jsonb) AS p(person_id uuid,application_id uuid,purpose_code text,version integer,organization_answer integer,stay_id uuid)),
        own AS (INSERT INTO sharing_deletions(person_id,application_id,purpose_code,version,organization_id,confirmed_by)
          SELECT person_id,application_id,purpose_code,version,$1,$2 FROM p WHERE organization_answer=0 AND stay_id IS NULL ON CONFLICT DO NOTHING RETURNING 1),
        organizations_own AS (INSERT INTO organization_stop_deletions(person_id,application_id,purpose_code,version,shared_organization_id,organization_answer,organization_id,confirmed_by)
          SELECT p.person_id,p.application_id,p.purpose_code,p.version,d.share_organization_id,p.organization_answer,$1,$2 FROM p JOIN sharing_decisions d USING (person_id,application_id,purpose_code,version)
          WHERE p.organization_answer>0 ON CONFLICT DO NOTHING RETURNING 1),
        members_own AS (INSERT INTO member_stop_deletions(person_id,application_id,purpose_code,version,stay_id,organization_id,confirmed_by)
          SELECT person_id,application_id,purpose_code,version,stay_id,$1,$2 FROM p WHERE stay_id IS NOT NULL ON CONFLICT DO NOTHING RETURNING 1)
        SELECT 1 FROM own UNION ALL SELECT 1 FROM organizations_own UNION ALL SELECT 1 FROM members_own`, [organization.id, personId, JSON.stringify(found)]);
      await this.person(db, personId, actor, 'share');
      return { contract: sharingStopsContract, confirmed: saved.rowCount ?? 0 };
    }, actor.expiresAt);
  }

  /** The review queues, and companies past their deletion date. No person or private ID. */
  override async queue(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    const overdue = await this.operators.read(actor, async db => (await db.query<{ id: string; name: string; waiting: number; oldest: Date }>(`SELECT o.id,o.name,count(*)::int AS waiting,min(t.delete_by) AS oldest
      FROM (${endedPermissions('true')}) t JOIN organizations o ON o.id=t.organization_id WHERE t.confirmed_at IS NULL AND t.delete_by<=clock_timestamp()
      GROUP BY o.id,o.name ORDER BY oldest,o.id LIMIT 50`)).rows.map(row => ({ organization: { id: row.id, name: row.name }, waiting: row.waiting, oldestDeleteBy: row.oldest.toISOString() })), auth);
    return { ...await super.queue(actor, auth), overdue };
  }
}
