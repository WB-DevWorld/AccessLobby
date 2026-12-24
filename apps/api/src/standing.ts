import type { Pool } from 'pg';
import { currentMachineAccess, validClientId, type VerifiedMachine } from './machine-sign-in.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

export const standingContract = 'accesslobby.standing.v0.1' as const;
/** People and memberships together, in one question. */
export const standingLimit = 100;

export type PersonStanding = 'active' | 'suspended' | 'closed' | 'unknown';
export type MembershipStanding = 'active' | 'suspended' | 'ended' | 'not_shared' | 'unknown';
interface MembershipQuestion { personId: string; organizationId: string }
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>) => Object.keys(value).sort().join();

export function parseStandingQuestion(input: unknown): { clientId: string; people: string[]; memberships: MembershipQuestion[] } {
  const invalid = () => fail(400, 'invalid_standing_query');
  if (!record(input) || !validClientId(input.clientId) || Object.keys(input).some(key => !['clientId', 'people', 'memberships'].includes(key))) return invalid();
  const people = input.people ?? [], memberships = input.memberships ?? [];
  if (!Array.isArray(people) || !Array.isArray(memberships)) return invalid();
  const total = people.length + memberships.length;
  if (total < 1 || total > standingLimit || !people.every(validId) ||
      !memberships.every(item => record(item) && keys(item) === 'organizationId,personId' && validId(item.personId) && validId(item.organizationId))) return invalid();
  return { clientId: input.clientId, people: people.map((id: string) => id.toLowerCase()),
    memberships: memberships.map((item: MembershipQuestion) => ({ personId: item.personId.toLowerCase(), organizationId: item.organizationId.toLowerCase() })) };
}

/**
 * What an app may learn about person `q.person_id` through client `$1`. Someone
 * who never connected the app is unknown. So is someone who disconnected it,
 * except that a completed account deletion is still told, because the app has
 * to clear what it kept. A deletion that was undone no longer counts.
 */
const personStanding = `CASE WHEN c.person_id IS NULL THEN 'unknown' WHEN p.status<>'active' AND d.closed_at IS NOT NULL THEN 'closed'
  WHEN c.disconnected_at IS NOT NULL THEN 'unknown' WHEN p.status='active' THEN 'active' ELSE 'suspended' END`;
const personSource = `LEFT JOIN person_application_connections c ON c.person_id=q.person_id AND c.client_id=$1
  LEFT JOIN persons p ON p.id=c.person_id
  LEFT JOIN LATERAL (SELECT r.closed_at FROM account_deletion_requests r WHERE r.person_id=c.person_id AND r.status='completed'
    ORDER BY r.closed_at DESC LIMIT 1) d ON true`;

/**
 * STD-001. An app's own server asks about people it already knows who are not
 * signed in: is the account still there, and does the membership the person
 * shared with the app still stand. Everything is read live and nothing is
 * stored. The caller is a service (MID-002) with the same owner as the app.
 */
export async function standing(pool: Pool, machine: VerifiedMachine, input: unknown) {
  const question = parseStandingQuestion(input);
  const access = await currentMachineAccess(pool, machine, question.clientId, null);
  // An active app is always first-party (migration 004), so no outside company, which knows people by private IDs, gets here.
  if (!access?.ownApplication || access.kind !== 'service') return fail(403, 'machine_access_denied');

  const people = question.people.length ? (await pool.query<{ person_id: string; standing: PersonStanding; closed_at: Date | null }>(
    `SELECT q.person_id,${personStanding} AS standing,d.closed_at
      FROM unnest($2::uuid[]) WITH ORDINALITY q(person_id,position) ${personSource} ORDER BY q.position`,
    [question.clientId, question.people])).rows : [];

  // Only an organization the person once chose for this app is ever answered (ORG-001).
  const memberships = question.memberships.length ? (await pool.query<{ person_id: string; organization_id: string; standing: MembershipStanding; ended_at: Date | null }>(
    `SELECT x.person_id,x.organization_id,x.standing,CASE WHEN x.standing='ended' THEN x.ended_at END AS ended_at FROM (
      SELECT q.position,q.person_id,q.organization_id,
        CASE WHEN w.person='unknown' OR NOT EXISTS(SELECT 1 FROM person_application_organization_choices e
            WHERE e.person_id=q.person_id AND e.client_id=$1 AND e.organization_id=q.organization_id) THEN 'unknown'
          WHEN h.organization_id IS DISTINCT FROM q.organization_id THEN 'not_shared'
          WHEN w.person='closed' OR m.status IS DISTINCT FROM 'active' OR m.joined_at>h.chosen_at THEN 'ended'
          WHEN w.person='suspended' OR o.status<>'active' THEN 'suspended' ELSE 'active' END AS standing,
        CASE WHEN m.status<>'active' THEN m.ended_at WHEN w.person='closed' THEN d.closed_at END AS ended_at
      FROM unnest($2::uuid[],$3::uuid[]) WITH ORDINALITY q(person_id,organization_id,position) ${personSource}
      CROSS JOIN LATERAL (SELECT ${personStanding} AS person) w
      LEFT JOIN LATERAL (SELECT v.organization_id,v.chosen_at FROM person_application_organization_choices v
        WHERE v.person_id=q.person_id AND v.client_id=$1 ORDER BY v.version DESC LIMIT 1) h ON true
      LEFT JOIN organizations o ON o.id=q.organization_id
      LEFT JOIN organization_memberships m ON m.organization_id=q.organization_id AND m.person_id=q.person_id) x ORDER BY x.position`,
    [question.clientId, question.memberships.map(item => item.personId), question.memberships.map(item => item.organizationId)])).rows : [];

  return { contract: standingContract, clientId: question.clientId, checkedAt: new Date().toISOString(),
    people: people.map(row => ({ id: row.person_id, standing: row.standing, closedAt: row.standing === 'closed' ? row.closed_at!.toISOString() : null })),
    memberships: memberships.map(row => ({ personId: row.person_id, organizationId: row.organization_id, standing: row.standing, endedAt: row.ended_at?.toISOString() ?? null })) };
}
