import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { effectiveReasons, isCapability, type Capability } from './organization-assignments.js';
import { lockRequestAuthentication } from './request-authentication.js';
import { validId } from './organizations.js';

/** ACCESS-001 (audit EX10). An app asks, for the signed-in person and its
 * own installation, whether one capability holds right now. The app and the
 * person come from the validated token, never from the request. The answer
 * is either "eligible" with what it rests on, or a refusal; it never reveals
 * groups, other members, other workspaces or a profile, and it never admits
 * the person to the app (no application_members row is written). The app
 * still makes its own business decision; a missing or late answer means no.
 * Existing membership contracts (v0.1, opt-in v0.2) are unchanged. */
export const organizationAccessContract = 'accesslobby.organization-access.v0.1' as const;
/** How long an eligible answer may be relied on for one in-flight write. */
export const eligibleForMs = 5_000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

function checkInput(value: unknown) {
  const body = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!body || Object.keys(body).some(key => !['installationId', 'capability', 'expectedTermId'].includes(key)) ||
      !validId(body.installationId) || !isCapability(body.capability) ||
      (body.expectedTermId !== undefined && !validId(body.expectedTermId))) return fail(400, 'invalid_access_check');
  return { installationId: (body.installationId as string).toLowerCase(), capability: body.capability as Capability,
    expectedTermId: typeof body.expectedTermId === 'string' ? body.expectedTermId.toLowerCase() : null };
}

export class OrganizationAccessCheck {
  constructor(private readonly pool: Pool) {}

  async check(personId: string, value: unknown, auth: AuthenticatedSubject, requestId: string) {
    const input = checkInput(value);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='3000ms'");
      // The calling app: an active, first-party client, taken from the token.
      const app = (await db.query<{ id: string; admission: string }>(`SELECT id,admission FROM applications
        WHERE client_id=$1 AND status='active' AND trust_class='first_party' FOR SHARE`, [auth.client])).rows[0];
      if (!app) return fail(403, 'application_unavailable');
      await lockRequestAuthentication(db, personId, auth);
      // Admission, read without the entry path that can add a member: the
      // person must already have entered, and hold a current grant if required.
      const entered = await db.query('SELECT 1 FROM application_members WHERE application_id=$1 AND person_id=$2', [app.id, personId]);
      if (!entered.rowCount) return fail(403, 'application_entry_required');
      if (app.admission === 'grant_required') {
        const grant = (await db.query<{ status: string; expires_at: Date | null }>(
          'SELECT status,expires_at FROM application_grants WHERE application_id=$1 AND person_id=$2 FOR SHARE', [app.id, personId])).rows[0];
        if (!grant || grant.status !== 'active' || (grant.expires_at !== null && grant.expires_at.getTime() <= Date.now())) {
          return fail(403, 'application_entry_denied');
        }
      }
      // The installation must be this app's own and confirmed; anything else is not described.
      const installation = (await db.query<{ organization_id: string }>(`SELECT i.organization_id FROM organization_installations i
        JOIN organizations o ON o.id=i.organization_id AND o.status='active'
        WHERE i.id=$1 AND i.application_id=$2 AND i.state='confirmed' FOR SHARE OF i`, [input.installationId, app.id])).rows[0];
      if (!installation) return fail(404, 'installation_not_found');
      const term = (await db.query<{ id: string }>(`SELECT p.id FROM organization_membership_periods p
        JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
        WHERE p.organization_id=$1 AND p.person_id=$2 AND p.ended_at IS NULL FOR SHARE OF p, m`, [installation.organization_id, personId])).rows[0];
      if (!term) return fail(403, 'not_a_current_member');
      await limitToOrganization(db, installation.organization_id);
      if (input.expectedTermId && input.expectedTermId !== term.id) return fail(409, 'term_changed');
      // GUEST-001: a guest or supplier past their end date is refused outright.
      const ended = await db.query(`SELECT 1 FROM organization_external_participants WHERE term_id=$1 AND ended_at IS NULL
        AND ends_at<=clock_timestamp() FOR SHARE`, [term.id]);
      if (ended.rowCount) return fail(403, 'participation_ended');
      const reasons = await effectiveReasons(db, input.installationId, term.id, input.capability);
      if (!reasons.length) return fail(403, 'capability_not_assigned');
      const stream = (await db.query<{ revision: string }>(`SELECT revision::text AS revision FROM authority_streams
        WHERE scope_kind='installation' AND scope_id=$1`, [input.installationId])).rows[0];
      const checkedAt = new Date();
      const earliest = Math.min(...reasons.map(reason => reason.expiresAt.getTime()),
        Number.isSafeInteger(auth.expiresAt) ? auth.expiresAt! * 1000 : Infinity);
      const validBefore = new Date(Math.min(checkedAt.getTime() + eligibleForMs, earliest));
      await db.query('COMMIT');
      return { contract: organizationAccessContract, personId: personId.toLowerCase(), organizationId: installation.organization_id,
        installationId: input.installationId, termId: term.id, revision: stream?.revision ?? '0', capability: input.capability,
        decision: 'eligible' as const, checkedAt: checkedAt.toISOString(), validBefore: validBefore.toISOString(), requestId };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
