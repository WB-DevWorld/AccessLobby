import { randomUUID } from 'node:crypto';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore } from './organization-assignments.js';
import { validId } from './organizations.js';

/** GUEST-001. An organization's owners and administrators mark a member as a
 * guest or a supplier, with a sponsor and an end date (at most a year away),
 * or make them an ordinary member again. From the end date their company
 * access stops counting, with no write needed. */
export const externalParticipantsContract = 'accesslobby.external-participants.v0.1' as const;
const maxLifetimeMs = 366 * 24 * 60 * 60 * 1000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

function participationInput(value: unknown, now: number) {
  const body = object(value);
  if (!body) return fail(400, 'invalid_participation');
  if (body.kind === 'member' && Object.keys(body).length === 1) return null;
  const allowed = body.kind === 'supplier' ? ['kind', 'supplierName', 'sponsorPersonId', 'endsAt'] : ['kind', 'sponsorPersonId', 'endsAt'];
  const endsAt = typeof body.endsAt === 'string' && /Z$/.test(body.endsAt) ? Date.parse(body.endsAt) : NaN;
  const supplier = typeof body.supplierName === 'string' ? body.supplierName.trim() : '';
  if ((body.kind !== 'guest' && body.kind !== 'supplier') || !allowed.every(key => key in body) || Object.keys(body).some(key => !allowed.includes(key)) ||
      !validId(body.sponsorPersonId) || !Number.isFinite(endsAt) || endsAt <= now + 60_000 || endsAt > now + maxLifetimeMs ||
      (body.kind === 'supplier' && (supplier.length < 2 || supplier.length > 100 || /[\u0000-\u001f\u007f]/.test(supplier)))) {
    return fail(400, 'invalid_participation');
  }
  return { kind: body.kind, supplierName: body.kind === 'supplier' ? supplier : null, sponsor: (body.sponsorPersonId as string).toLowerCase(),
    endsAt: new Date(endsAt) };
}

type Row = { term_id: string; person_id: string; kind: string; supplier_name: string | null; sponsor_person_id: string; ends_at: Date; set_at: Date };
const view = (row: Row) => ({ termId: row.term_id, personId: row.person_id, kind: row.kind,
  ...(row.supplier_name ? { supplierName: row.supplier_name } : {}), sponsorPersonId: row.sponsor_person_id,
  endsAt: row.ends_at.toISOString(), ended: row.ends_at.getTime() <= Date.now(), setAt: row.set_at.toISOString() });

export class ExternalParticipantStore extends OrganizationAssignmentStore {
  async setParticipation(actor: string, organizationId: string, personId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = participationInput(value, Date.now());
    if (!validId(organizationId) || !validId(personId)) return fail(404, 'member_not_found');
    return this.transaction(actor, auth, async db => {
      const active = await db.query("SELECT 1 FROM organizations WHERE id=$1 AND status='active' FOR SHARE", [organizationId]);
      if (!active.rowCount || !await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor)) {
        return fail(404, 'organization_not_found');
      }
      await limitToOrganization(db, organizationId);
      const member = (await db.query<{ id: string; role: string }>(`SELECT p.id,m.role FROM organization_membership_periods p
        JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
        WHERE p.organization_id=$1 AND p.person_id=$2 AND p.ended_at IS NULL FOR SHARE OF p, m`, [organizationId, personId])).rows[0];
      if (!member) return fail(404, 'member_not_found');
      // Owners and administrators run the organization; they cannot be guests.
      if (input && member.role !== 'member') return fail(409, 'participant_has_admin_role');
      if (input) {
        const sponsor = await db.query(`SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'
          AND role IN ('owner','administrator') FOR SHARE`, [organizationId, input.sponsor]);
        if (!sponsor.rowCount || input.sponsor === personId.toLowerCase()) return fail(409, 'sponsor_not_eligible');
      }
      const current = (await db.query<{ id: string }>('SELECT id FROM organization_external_participants WHERE term_id=$1 AND ended_at IS NULL FOR UPDATE',
        [member.id])).rows[0];
      if (!input && !current) return { contract: externalParticipantsContract, personId: personId.toLowerCase(), participation: null, changed: false };
      if (current) {
        await db.query(`UPDATE organization_external_participants SET ended_at=clock_timestamp(),ended_by=$2,end_reason=$3 WHERE id=$1`,
          [current.id, actor, input ? 'changed' : 'made_member']);
      }
      if (input) {
        await db.query(`INSERT INTO organization_external_participants(id,organization_id,term_id,kind,supplier_name,sponsor_person_id,ends_at,set_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), organizationId, member.id, input.kind, input.supplierName, input.sponsor, input.endsAt, actor]);
      }
      const row = (await db.query<Row>(`SELECT x.term_id,p.person_id,x.kind,x.supplier_name,x.sponsor_person_id,x.ends_at,x.set_at
        FROM organization_external_participants x JOIN organization_membership_periods p ON p.id=x.term_id
        WHERE x.term_id=$1 AND x.ended_at IS NULL`, [member.id])).rows[0];
      return { contract: externalParticipantsContract, personId: personId.toLowerCase(), participation: row ? view(row) : null, changed: true };
    });
  }

  /** Current guests and suppliers, soonest end first, including those already past their date. */
  async listParticipants(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    return this.transaction(actor, auth, async db => {
      if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor)) return fail(404, 'organization_not_found');
      await limitToOrganization(db, organizationId);
      const rows = (await db.query<Row>(`SELECT x.term_id,p.person_id,x.kind,x.supplier_name,x.sponsor_person_id,x.ends_at,x.set_at
        FROM organization_external_participants x JOIN organization_membership_periods p ON p.id=x.term_id
        WHERE x.organization_id=$1 AND x.ended_at IS NULL ORDER BY x.ends_at,x.term_id LIMIT 500`, [organizationId])).rows;
      return { contract: externalParticipantsContract, organizationId, participants: rows.map(view) };
    });
  }
}
