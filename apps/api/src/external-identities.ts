import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { ApplicationError } from './applications.js';
import { validId } from './organizations.js';

/** PID-001: the private ID an outside app gets for a person (PRV-001 rule 1).
 *
 * Internal only: no HTTP route returns these IDs, and this store never activates an app.
 * An app's company follows from the organization that owns the app, so a sale
 * separates the IDs without anyone having to remember it.
 * Lock order: application, organization, external application, person. */
export const defaultHandoverDays = 60;
const reference = /^[A-Za-z0-9._:/-]{4,120}$/;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

export interface ExternalSubject {
  subject: string;
  /** The ID this same app held before it changed company. Only during the handover. */
  previousSubject?: string;
  /** When the handover ends. Present only with `previousSubject`. */
  handoverUntil?: Date;
}
interface ExternalApplicationRow { application_id: string; organization_id: string; space_id: string }

export class ExternalIdentityStore {
  private readonly handoverDays: number;

  constructor(private readonly pool: Pool, options: { handoverDays?: number } = {}) {
    this.handoverDays = options.handoverDays ?? defaultHandoverDays;
    if (!Number.isSafeInteger(this.handoverDays) || this.handoverDays < 0 || this.handoverDays > 365) {
      throw new Error('invalid_handover_days');
    }
  }

  private async transaction<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  private async createSpace(db: PoolClient, companyId: string | null): Promise<string> {
    const id = randomUUID();
    await db.query('INSERT INTO external_id_spaces(id,company_id) VALUES($1,$2)', [id, companyId]);
    return id;
  }

  /** The owning organization of an outside app, held for the transaction. */
  private async lockOwner(db: PoolClient, appId: string): Promise<string> {
    const app = (await db.query<{ trust_class: string; owner_organization_id: string | null }>(
      'SELECT trust_class,owner_organization_id FROM applications WHERE id=$1 FOR UPDATE', [appId])).rows[0];
    if (app?.trust_class !== 'external') return fail(404, 'external_application_not_found');
    if (!app.owner_organization_id) return fail(409, 'external_organization_required');
    await db.query('SELECT 1 FROM organizations WHERE id=$1 FOR SHARE', [app.owner_organization_id]);
    return app.owner_organization_id;
  }

  /** The confirmed company's space, or a new one that belongs to this app alone. */
  private async spaceFor(db: PoolClient, organizationId: string): Promise<string> {
    return (await db.query<{ id: string }>(`SELECT s.id FROM external_id_spaces s JOIN external_companies c ON c.id=s.company_id
      WHERE c.organization_id=$1`, [organizationId])).rows[0]?.id ?? await this.createSpace(db, null);
  }

  private async move(db: PoolClient, app: ExternalApplicationRow, organizationId: string, to: string, changeReference: string): Promise<void> {
    await db.query('UPDATE external_space_applications SET organization_id=$2,space_id=$3 WHERE application_id=$1', [app.application_id, organizationId, to]);
    await db.query(`INSERT INTO external_space_moves(id,application_id,from_space_id,to_space_id,reference,moved_at,handover_until)
      SELECT $1,$2,$3,$4,$5,t,t+make_interval(days=>$6) FROM clock_timestamp() AS t`,
    [randomUUID(), app.application_id, app.space_id, to, changeReference, this.handoverDays]);
    await db.query("INSERT INTO application_events(application_id,action) VALUES($1,'application.external_ids_changed')", [app.application_id]);
  }

  /** Records a company whose legal identity a reviewer has confirmed. Its apps
   * share one ID from now on. The app that has given IDs to the most people
   * keeps them; the others move to those IDs, with a handover. */
  async confirmCompany(organizationId: string, legalName: unknown, reviewReference: unknown):
  Promise<{ companyId: string; movedApplicationIds: string[] }> {
    if (!validId(organizationId)) return fail(400, 'invalid_id');
    const name = typeof legalName === 'string' ? legalName.trim() : '';
    if (name.length < 2 || name.length > 200 || /[\x00-\x1f\x7f]/.test(name)) return fail(400, 'invalid_company_name');
    if (typeof reviewReference !== 'string' || !reference.test(reviewReference)) return fail(400, 'review_reference_required');
    return this.transaction(db => this.confirmIn(db, organizationId, name, reviewReference));
  }

  /** The same inside the caller's transaction (CNS-002). A company confirmed
   * before keeps its IDs; only a changed legal name is stored. */
  async confirmCompanyIn(db: PoolClient, organizationId: string, legalName: string, reviewReference: string): Promise<void> {
    const known = await db.query('UPDATE external_companies SET legal_name=$2 WHERE organization_id=$1', [organizationId, legalName]);
    if (!known.rowCount) await this.confirmIn(db, organizationId, legalName, reviewReference);
  }

  private async confirmIn(db: PoolClient, organizationId: string, name: string, reviewReference: string):
  Promise<{ companyId: string; movedApplicationIds: string[] }> {
    const organization = (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR UPDATE', [organizationId])).rows[0];
    if (organization?.status !== 'active') return fail(404, 'organization_not_found');
    if ((await db.query('SELECT 1 FROM external_companies WHERE organization_id=$1', [organizationId])).rowCount) return fail(409, 'company_already_confirmed');
    const companyId = randomUUID();
    await db.query('INSERT INTO external_companies(id,organization_id,legal_name,confirmation_reference) VALUES($1,$2,$3,$4)',
      [companyId, organizationId, name, reviewReference]);
    await db.query('SELECT 1 FROM external_space_applications WHERE organization_id=$1 ORDER BY application_id FOR UPDATE', [organizationId]);
    const apps = (await db.query<ExternalApplicationRow>(`SELECT e.application_id,e.organization_id,e.space_id FROM external_space_applications e
      LEFT JOIN external_subject_uses u ON u.application_id=e.application_id AND u.space_id=e.space_id
      WHERE e.organization_id=$1 GROUP BY e.application_id ORDER BY count(u.person_id) DESC,e.created_at,e.application_id`, [organizationId])).rows;
    const [keeps, ...others] = apps;
    if (keeps) await db.query('UPDATE external_id_spaces SET company_id=$2 WHERE id=$1', [keeps.space_id, companyId]);
    const space = keeps?.space_id ?? await this.createSpace(db, companyId);
    for (const app of others) await this.move(db, app, organizationId, space, reviewReference);
    await db.query(`INSERT INTO operator_audit_events(action,target_type,target_id,reference)
      VALUES('external.company_confirmed','organization',$1,$2)`, [organizationId, reviewReference]);
    return { companyId, movedApplicationIds: others.map(app => app.application_id) };
  }

  /** Gives an organization's outside app its IDs, and new ones when the app
   * has a different owner than before. Safe to repeat. */
  async register(appId: string): Promise<void> {
    if (!validId(appId)) return fail(400, 'invalid_id');
    await this.transaction(db => this.registerIn(db, appId));
  }

  /** The same inside the caller's transaction, when an operator accepts the app (EXT-003). */
  async registerIn(db: PoolClient, appId: string): Promise<void> {
    const owner = await this.lockOwner(db, appId);
    const app = (await db.query<ExternalApplicationRow>(
      'SELECT application_id,organization_id,space_id FROM external_space_applications WHERE application_id=$1 FOR UPDATE', [appId])).rows[0];
    if (app?.organization_id === owner) return;
    const space = await this.spaceFor(db, owner);
    if (app) await this.move(db, app, owner, space, 'application-owner-changed');
    else await db.query('INSERT INTO external_space_applications(application_id,organization_id,space_id) VALUES($1,$2,$3)', [appId, owner, space]);
  }

  /** The app's private ID for this person, created on first use.
   *
   * Call only after the caller has established that the person allowed the app
   * (PRV-001 rule 5). This method does not know about permission. */
  async subjectFor(personId: string, appId: string): Promise<ExternalSubject> {
    if (!validId(personId) || !validId(appId)) return fail(400, 'invalid_id');
    const current = `SELECT e.space_id,e.organization_id IS NOT DISTINCT FROM a.owner_organization_id AS same_owner
      FROM applications a JOIN external_space_applications e ON e.application_id=a.id WHERE a.id=$1 AND a.trust_class='external'`;
    type Current = { space_id: string; same_owner: boolean };
    // The app was sold: separate its IDs before answering. Rechecked under lock below.
    if ((await this.pool.query<Current>(current, [appId])).rows[0]?.same_owner === false) await this.register(appId);
    return this.transaction(async db => {
      const app = (await db.query<Current>(current + ' FOR SHARE OF a,e', [appId])).rows[0];
      if (!app) return fail(404, 'external_application_not_found');
      if (!app.same_owner) return fail(409, 'external_application_owner_changed');
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [personId])).rows[0];
      if (person?.status !== 'active') return fail(403, 'identity_unavailable');
      // Two first sign-ins at once agree on one ID: the loser reads the winner's row.
      await db.query(`INSERT INTO external_subjects(space_id,person_id,subject) VALUES($1,$2,$3)
        ON CONFLICT (space_id,person_id) DO NOTHING`, [app.space_id, personId, 'alx_' + randomBytes(32).toString('base64url')]);
      const subject = (await db.query<{ subject: string }>(
        'SELECT subject FROM external_subjects WHERE space_id=$1 AND person_id=$2', [app.space_id, personId])).rows[0]!.subject;
      await db.query(`INSERT INTO external_subject_uses(application_id,space_id,person_id) VALUES($1,$2,$3)
        ON CONFLICT (application_id,space_id,person_id) DO NOTHING`, [appId, app.space_id, personId]);
      const previous = (await db.query<{ subject: string; handover_until: Date }>(`SELECT s.subject,m.handover_until
        FROM external_space_moves m
        JOIN external_subject_uses u ON u.application_id=m.application_id AND u.space_id=m.from_space_id AND u.person_id=$2
        JOIN external_subjects s ON s.space_id=u.space_id AND s.person_id=u.person_id
        WHERE m.application_id=$1 AND m.from_space_id<>$3 AND m.handover_until>clock_timestamp()
        ORDER BY m.moved_at DESC LIMIT 1`, [appId, personId, app.space_id])).rows[0];
      return { subject, ...(previous ? { previousSubject: previous.subject, handoverUntil: previous.handover_until } : {}) };
    });
  }

  /** The ID an app already holds, for telling it that a sign-in ended. Works
   * for a suspended person too, and never creates an ID. */
  async existingSubject(personId: string, appId: string): Promise<string | undefined> {
    if (!validId(personId) || !validId(appId)) return undefined;
    return (await this.pool.query<{ subject: string }>(`SELECT s.subject FROM external_subject_uses u
      JOIN external_subjects s ON s.space_id=u.space_id AND s.person_id=u.person_id
      WHERE u.application_id=$1 AND u.person_id=$2 ORDER BY u.first_used_at DESC LIMIT 1`, [appId, personId])).rows[0]?.subject;
  }

  /** Other apps that get the same ID, so the permission screen can tell the person. */
  async sharingApplications(appId: string): Promise<{ applicationId: string; name: string }[]> {
    if (!validId(appId)) return fail(400, 'invalid_id');
    return (await this.pool.query<{ applicationId: string; name: string }>(`SELECT a.id AS "applicationId",a.name
      FROM external_space_applications mine JOIN external_space_applications other ON other.space_id=mine.space_id AND other.application_id<>mine.application_id
      JOIN applications a ON a.id=other.application_id WHERE mine.application_id=$1 ORDER BY a.name,a.id`, [appId])).rows;
  }
}
