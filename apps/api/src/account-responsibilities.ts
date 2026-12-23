import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError } from './operators.js';

export const accountResponsibilitiesContract = 'accesslobby.account-responsibilities.v0.1' as const;
/** Far above what one person looks after; `truncated` says so if it is ever reached. */
const maxItems = 100;

interface OrganizationRow { id: string; name: string; role: 'owner' | 'administrator'; other_owners: number; application_count: number }
interface ApplicationRow { id: string; name: string; client_id: string; status: 'requested' | 'active' | 'suspended' }

/**
 * What depends on this person in AccessLobby: the organizations they own or
 * administer, the apps registered to them personally, and their operator roles.
 * Read only. It grants nothing, and it never reports a role held inside an app.
 */
export class AccountResponsibilitiesStore extends AccountSessionsStore {
  constructor(private readonly responsibilitiesPool: Pool) { super(responsibilitiesPool); }

  async responsibilities(personId: string, actor: AuthenticatedSubject) {
    const db = await this.responsibilitiesPool.connect();
    try {
      await db.query('BEGIN');
      await this.person(db, personId, actor, 'share');
      const organizations = (await db.query<OrganizationRow>(`SELECT o.id,o.name,m.role,
          (SELECT count(*)::int FROM organization_memberships x WHERE x.organization_id=o.id AND x.person_id<>m.person_id
            AND x.status='active' AND x.role='owner') AS other_owners,
          (SELECT count(*)::int FROM applications a WHERE a.owner_organization_id=o.id AND a.status<>'cancelled') AS application_count
        FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
        WHERE m.person_id=$1 AND m.status='active' AND m.role IN ('owner','administrator') AND o.status='active'
        ORDER BY lower(o.name),o.id LIMIT $2`, [personId, maxItems + 1])).rows;
      const applications = (await db.query<ApplicationRow>(`SELECT id,name,client_id,status FROM applications
        WHERE owner_person_id=$1 AND owner_organization_id IS NULL AND status<>'cancelled'
        ORDER BY lower(name),id LIMIT $2`, [personId, maxItems + 1])).rows;
      const roles = (await db.query<{ role: string }>(`SELECT role FROM platform_operator_roles
        WHERE person_id=$1 AND ${currentOperatorRole()} ORDER BY role`, [personId])).rows;
      await this.person(db, personId, actor, 'share');
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) throw new OperatorError(401, 'account_session_unauthorized');
      return { contract: accountResponsibilitiesContract,
        truncated: organizations.length > maxItems || applications.length > maxItems,
        organizations: organizations.slice(0, maxItems).map(row => ({ id: row.id, name: row.name, role: row.role,
          soleOwner: row.role === 'owner' && row.other_owners === 0, applicationCount: row.application_count })),
        applications: applications.slice(0, maxItems).map(row => ({ id: row.id, name: row.name, clientId: row.client_id, status: row.status })),
        operatorRoles: roles.map(row => row.role) };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
