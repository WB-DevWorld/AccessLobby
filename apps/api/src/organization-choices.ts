import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { OperatorError } from './operators.js';
import { chosenMemberships, latestOrganizationChoice } from './organization-choice-rules.js';
import { validId, type OrganizationRole } from './organizations.js';

/** ORG-001: a person picks the one organization, or none, that a connected app may see. */
export const organizationChoiceContract = 'accesslobby.organization-choice.v0.1' as const;
const firstPartyClient = 'accesslobby-web';
const clientPattern = /^[a-z0-9_-]{1,80}$/;
const maxOrganizations = 200;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

export class OrganizationChoiceStore extends AccountSessionsStore {
  constructor(private readonly choicePool: Pool, private readonly launchLinks: { forApplications(ids: readonly string[]): Promise<Map<string, string>> }) {
    super(choicePool);
  }

  async get(personId: string, actor: AuthenticatedSubject, clientId: unknown) {
    const view = await this.transaction(async db => {
      await this.person(db, personId, actor, 'share');
      const client = await this.connection(db, personId, clientId, 'SHARE');
      const app = (await db.query<{ id: string; name: string }>('SELECT id,name FROM applications WHERE client_id=$1', [client])).rows[0];
      const choice = await latestOrganizationChoice(db, personId, client);
      const memberships = (await db.query<{ id: string; name: string; role: OrganizationRole; status: string; joined_at: Date }>(
        `SELECT o.id,o.name,m.role,o.status,m.joined_at FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
          WHERE m.person_id=$1 AND m.status='active' AND o.status IN ('active','suspended') ORDER BY o.name,o.id LIMIT $2`,
        [personId, maxOrganizations + 1])).rows;
      const { state } = chosenMemberships(memberships, choice);
      const organizations = memberships.filter(row => row.status === 'active').slice(0, maxOrganizations);
      await this.person(db, personId, actor, 'share');
      return { applicationId: app?.id ?? null, body: { contract: organizationChoiceContract, clientId: client, applicationName: app?.name ?? null,
        choice: { state, organizationId: state === 'chosen' ? choice!.organization_id : null, version: choice?.version ?? 0,
          chosenAt: choice?.chosen_at.toISOString() ?? null },
        organizations: organizations.map(row => ({ id: row.id, name: row.name, role: row.role })), truncated: memberships.length > maxOrganizations } };
    });
    const launchUrl = view.applicationId ? (await this.launchLinks.forApplications([view.applicationId])).get(view.applicationId) ?? null : null;
    return { ...view.body, launchUrl };
  }

  async choose(personId: string, actor: AuthenticatedSubject, clientId: unknown, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_organization_choice');
    const body = input as Record<string, unknown>;
    if (Object.keys(body).length !== 2 || !Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 0 ||
        !(body.organizationId === null || validId(body.organizationId))) return fail(400, 'invalid_organization_choice');
    const organizationId = body.organizationId === null ? null : (body.organizationId as string).toLowerCase();
    return this.transaction(async db => {
      await this.person(db, personId, actor, 'share');
      // The connection row serializes two answers for the same app.
      const client = await this.connection(db, personId, clientId, 'UPDATE');
      let joinedAt: Date | null = null;
      if (organizationId !== null) {
        const member = await db.query<{ joined_at: Date }>(`SELECT m.joined_at FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
          WHERE m.organization_id=$1 AND m.person_id=$2 AND m.status='active' AND o.status='active' FOR SHARE`, [organizationId, personId]);
        if (!member.rowCount) return fail(404, 'organization_not_found');
        joinedAt = member.rows[0]!.joined_at;
      }
      const latest = await latestOrganizationChoice(db, personId, client);
      const same = !!latest && latest.organization_id === organizationId && (joinedAt === null || joinedAt <= latest.chosen_at);
      const version = latest?.version ?? 0;
      // A retried request that already saved this answer succeeds without a second record.
      if (version !== body.expectedVersion && !(same && version === (body.expectedVersion as number) + 1)) return fail(409, 'organization_choice_changed');
      if (!same) {
        await db.query(`INSERT INTO person_application_organization_choices(person_id,client_id,version,organization_id) VALUES($1,$2,$3,$4)`,
          [personId, client, version + 1, organizationId]);
      }
      await this.person(db, personId, actor, 'share');
      return { contract: organizationChoiceContract, clientId: client, organizationId, version: same ? version : version + 1, changed: !same };
    });
  }

  private async connection(db: PoolClient, personId: string, clientId: unknown, lock: 'SHARE' | 'UPDATE'): Promise<string> {
    if (typeof clientId !== 'string' || !clientPattern.test(clientId) || clientId === firstPartyClient) return fail(404, 'app_connection_not_found');
    const found = await db.query(`SELECT 1 FROM person_application_connections WHERE person_id=$1 AND client_id=$2 AND disconnected_at IS NULL FOR ${lock}`,
      [personId, clientId]);
    return found.rowCount ? clientId : fail(404, 'app_connection_not_found');
  }

  private async transaction<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.choicePool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      const value = await work(db);
      await db.query('COMMIT');
      return value;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
