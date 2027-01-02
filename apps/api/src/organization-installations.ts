import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { validId } from './organizations.js';
import { managersInTime } from './organization-managers.js';

/** INST-001 (audit EX08). An organization that owns an app (the publisher)
 * offers it to a customer organization; the customer's owners or
 * administrators confirm it with their workspace reference in the app, or
 * decline. Either side can end a confirmed installation. Each customer sees
 * only its own installations; nothing is inferred from who has used the app.
 * Lock order: calling client, application, installation, organizations
 * (publisher, then customer), memberships, person. */
export const organizationInstallationsContract = 'accesslobby.organization-installations.v0.1' as const;
export const installationOfferLifetimeMs = 14 * 24 * 60 * 60 * 1000;
const maxOfferLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const revisionPattern = /^(0|[1-9][0-9]{0,18})$/;
const workspacePattern = /^[A-Za-z0-9._/-]{4,100}$/;

interface InstallationRow {
  id: string; application_id: string; client_id: string; application_name: string; organization_id: string; organization_name: string;
  publisher_organization_id: string; publisher_name: string; state: string; revision: string; offered_at: Date; expires_at: Date;
  workspace_binding_ref: string | null; decided_at: Date | null; ended_at: Date | null;
}
const installationSelect = `SELECT i.id,i.application_id,a.client_id,a.name AS application_name,i.organization_id,o.name AS organization_name,
  i.publisher_organization_id,p.name AS publisher_name,i.state,i.revision::text AS revision,i.offered_at,i.expires_at,
  i.workspace_binding_ref,i.decided_at,i.ended_at
  FROM organization_installations i JOIN applications a ON a.id=i.application_id
  JOIN organizations o ON o.id=i.organization_id JOIN organizations p ON p.id=i.publisher_organization_id`;
const present = (row: InstallationRow) => ({ id: row.id, applicationId: row.application_id, clientId: row.client_id,
  applicationName: row.application_name, organizationId: row.organization_id, organizationName: row.organization_name,
  publisherOrganizationId: row.publisher_organization_id, publisherName: row.publisher_name, state: row.state, revision: row.revision,
  offeredAt: row.offered_at.toISOString(), expiresAt: row.expires_at.toISOString(), workspaceBindingRef: row.workspace_binding_ref,
  decidedAt: row.decided_at?.toISOString() ?? null, endedAt: row.ended_at?.toISOString() ?? null });

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
function keysWithin(body: Record<string, unknown>, required: string[], optional: string[] = []) {
  return required.every(key => key in body) && Object.keys(body).every(key => required.includes(key) || optional.includes(key));
}

function offerInput(value: unknown, now: number) {
  const body = object(value);
  if (!body || !keysWithin(body, ['customerOrganizationId'], ['expiresAt']) || !validId(body.customerOrganizationId)) return fail(400, 'invalid_installation_offer');
  let expiresAt = now + installationOfferLifetimeMs;
  if (body.expiresAt !== undefined) {
    const at = typeof body.expiresAt === 'string' && /Z$/.test(body.expiresAt) ? Date.parse(body.expiresAt) : NaN;
    if (!Number.isFinite(at) || at <= now + 60_000 || at > now + maxOfferLifetimeMs) return fail(400, 'invalid_installation_offer');
    expiresAt = at;
  }
  return { customer: (body.customerOrganizationId as string).toLowerCase(), expiresAt: new Date(expiresAt) };
}
function decisionInput(value: unknown) {
  const body = object(value);
  if (!body || typeof body.expectedRevision !== 'string' || !revisionPattern.test(body.expectedRevision)) return fail(400, 'invalid_installation_decision');
  if (body.decision === 'decline' && keysWithin(body, ['decision', 'expectedRevision'])) return { decision: 'decline' as const, expected: body.expectedRevision };
  if (body.decision === 'accept' && keysWithin(body, ['decision', 'expectedRevision', 'workspaceBindingRef']) &&
      typeof body.workspaceBindingRef === 'string' && workspacePattern.test(body.workspaceBindingRef)) {
    return { decision: 'accept' as const, expected: body.expectedRevision, workspace: body.workspaceBindingRef };
  }
  return fail(400, 'invalid_installation_decision');
}
function revisionInput(value: unknown, code: string) {
  const body = object(value);
  if (!body || !keysWithin(body, ['expectedRevision']) || typeof body.expectedRevision !== 'string' || !revisionPattern.test(body.expectedRevision)) return fail(400, code);
  return body.expectedRevision;
}

export class OrganizationInstallationStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(actor: string, auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!validId(actor)) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      const result = await work(db);
      await this.person(db, actor, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  private async person(db: PoolClient, actor: string, auth?: AuthenticatedSubject) {
    const person = (await db.query<{ status: string; session_not_before: string }>(
      'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
    if (!person) return fail(403, 'application_owner_unavailable');
    await currentGrantOwnerAuthentication(db, actor, person, auth);
  }

  /** The actor manages this organization (active owner or administrator of an active organization). */
  private manages(db: PoolClient, organizationId: string, actor: string) {
    return lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor);
  }

  private async read(db: PoolClient, id: string) {
    return (await db.query<InstallationRow>(`${installationSelect} WHERE i.id=$1`, [id])).rows[0]!;
  }

  /** An offer past its lifetime closes as expired before anything reads or adds one. */
  private async expire(db: PoolClient, column: 'application_id' | 'organization_id' | 'id', value: string) {
    await db.query(`UPDATE organization_installations SET state='expired',revision=revision+1
      WHERE ${column}=$1 AND state='offered' AND expires_at<=clock_timestamp()`, [value]);
  }

  /** The publisher's managers offer their organization's app to a customer organization. */
  async offer(actor: string, appId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = offerInput(value, Date.now());
    if (!validId(appId)) return fail(404, 'application_not_found');
    return this.transaction(actor, auth, async db => {
      const app = (await db.query<{ id: string; owner_person_id: string; owner_organization_id: string | null; status: string }>(
        'SELECT id,owner_person_id,owner_organization_id,status FROM applications WHERE id=$1 FOR UPDATE', [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
      if (!app.owner_organization_id) return fail(409, 'application_not_organization_owned');
      if (app.status !== 'active') return fail(409, 'application_not_active');
      const customer = (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR SHARE', [input.customer])).rows[0];
      // Any active organization can be offered the app; a missing or suspended one is not described.
      if (customer?.status !== 'active') return fail(404, 'organization_not_found');
      await this.expire(db, 'application_id', app.id);
      const id = randomUUID();
      try {
        await db.query(`INSERT INTO organization_installations(id,application_id,organization_id,publisher_organization_id,state,offered_by,expires_at)
          VALUES($1,$2,$3,$4,'offered',$5,$6)`, [id, app.id, input.customer, app.owner_organization_id, actor, input.expiresAt]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'installation_exists');
        throw error;
      }
      await this.event(db, app.id, actor, 'application.installation_offered');
      return { contract: organizationInstallationsContract, installation: present(await this.read(db, id)) };
    });
  }

  /** The customer's owners or administrators confirm with their workspace reference, or decline. */
  async decide(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = decisionInput(value);
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ application_id: string }>('SELECT application_id FROM organization_installations WHERE id=$1', [installationId])).rows[0];
      if (!found) return fail(404, 'installation_not_found');
      const app = (await db.query<{ status: string }>('SELECT status FROM applications WHERE id=$1 FOR SHARE', [found.application_id])).rows[0]!;
      await this.expire(db, 'id', installationId);
      const row = (await db.query<{ organization_id: string; publisher_organization_id: string; state: string; revision: string }>(
        `SELECT organization_id,publisher_organization_id,state,revision::text AS revision FROM organization_installations WHERE id=$1 FOR UPDATE`,
        [installationId])).rows[0]!;
      if (!await this.manages(db, row.organization_id, actor)) return fail(404, 'installation_not_found');
      await limitToOrganization(db, row.organization_id);
      if (row.revision !== input.expected) return fail(409, 'stale_installation');
      if (row.state !== 'offered') return fail(409, 'installation_closed');
      if (input.decision === 'accept' && app.status !== 'active') return fail(409, 'application_not_active');
      if (input.decision === 'accept' && !await managersInTime(db, row.organization_id)) return fail(409, 'managers_required');
      try {
        await db.query(`UPDATE organization_installations SET state=$2,revision=revision+1,decided_by=$3,decided_at=clock_timestamp(),
          workspace_binding_ref=$4 WHERE id=$1`,
        [installationId, input.decision === 'accept' ? 'confirmed' : 'declined', actor, input.decision === 'accept' ? input.workspace : null]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'workspace_already_bound');
        throw error;
      }
      return { contract: organizationInstallationsContract, installation: present(await this.read(db, installationId)) };
    });
  }

  /** The publisher withdraws an offer, or either side ends a confirmed installation. */
  async end(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const expected = revisionInput(value, 'invalid_installation_change');
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ application_id: string }>('SELECT application_id FROM organization_installations WHERE id=$1', [installationId])).rows[0];
      if (!found) return fail(404, 'installation_not_found');
      // OWN-005: the publisher's side belongs to whoever owns the app now, which after a move is not the recorded publisher.
      const owner = (await db.query<{ owner_organization_id: string | null }>('SELECT owner_organization_id FROM applications WHERE id=$1 FOR SHARE',
        [found.application_id])).rows[0]!.owner_organization_id;
      await this.expire(db, 'id', installationId);
      const row = (await db.query<{ organization_id: string; publisher_organization_id: string; state: string; revision: string }>(
        `SELECT organization_id,publisher_organization_id,state,revision::text AS revision FROM organization_installations WHERE id=$1 FOR UPDATE`,
        [installationId])).rows[0]!;
      const publisher = !!owner && await this.manages(db, owner, actor);
      const customer = !publisher && row.state === 'confirmed' && await this.manages(db, row.organization_id, actor);
      if (!publisher && !customer) return fail(404, 'installation_not_found');
      // Also when the publisher ends it: the access that ends with it belongs to the customer.
      await limitToOrganization(db, row.organization_id);
      if (row.revision !== expected) return fail(409, 'stale_installation');
      if (row.state !== 'offered' && row.state !== 'confirmed') return fail(409, 'installation_closed');
      await db.query(row.state === 'offered'
        ? "UPDATE organization_installations SET state='withdrawn',revision=revision+1 WHERE id=$1"
        : "UPDATE organization_installations SET state='ended',revision=revision+1,ended_by=$2,ended_at=clock_timestamp() WHERE id=$1",
      row.state === 'offered' ? [installationId] : [installationId, actor]);
      return { contract: organizationInstallationsContract, installation: present(await this.read(db, installationId)) };
    });
  }

  /** The app's installations, for the publisher's managers. */
  async forApplication(actor: string, appId: string, auth?: AuthenticatedSubject) {
    if (!validId(appId)) return fail(404, 'application_not_found');
    return this.transaction(actor, auth, async db => {
      const app = (await db.query<{ id: string; owner_person_id: string; owner_organization_id: string | null }>(
        'SELECT id,owner_person_id,owner_organization_id FROM applications WHERE id=$1 FOR SHARE', [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
      if (app.owner_organization_id) await limitToOrganization(db, app.owner_organization_id);
      const rows = (await db.query<InstallationRow>(`${installationSelect} WHERE i.application_id=$1
        AND (i.state IN ('offered','confirmed') OR i.offered_at > clock_timestamp() - interval '90 days')
        ORDER BY i.offered_at DESC,i.id LIMIT 100`, [app.id])).rows;
      return { contract: organizationInstallationsContract, applicationId: app.id, installations: rows.map(present) };
    });
  }

  /** Installations offered to or confirmed by an organization, for its managers only. */
  async forOrganization(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    const org = organizationId.toLowerCase();
    return this.transaction(actor, auth, async db => {
      if (!await this.manages(db, org, actor)) return fail(404, 'organization_not_found');
      await limitToOrganization(db, org);
      const rows = (await db.query<InstallationRow>(`${installationSelect} WHERE i.organization_id=$1
        AND (i.state='confirmed' OR (i.state='offered' AND i.expires_at>clock_timestamp()))
        ORDER BY i.offered_at DESC,i.id LIMIT 100`, [org])).rows;
      return { contract: organizationInstallationsContract, organizationId: org, installations: rows.map(present) };
    });
  }

  /** A customer member's current membership period, for local administration of a confirmed installation. */
  async currentTerm(actor: string, installationId: string, personId: string, auth?: AuthenticatedSubject) {
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    if (!validId(personId)) return fail(404, 'term_not_found');
    return this.transaction(actor, auth, async db => {
      const row = (await db.query<{ organization_id: string; owner_organization_id: string | null; state: string }>(
        `SELECT i.organization_id,a.owner_organization_id,i.state FROM organization_installations i JOIN applications a ON a.id=i.application_id
          WHERE i.id=$1 FOR SHARE OF i`, [installationId])).rows[0];
      if (!row || row.state !== 'confirmed') return fail(404, 'installation_not_found');
      // OWN-005: the app's current owner, not the recorded publisher, administers from the app's side.
      if (!await this.manages(db, row.organization_id, actor) && !(row.owner_organization_id && await this.manages(db, row.owner_organization_id, actor))) {
        return fail(404, 'installation_not_found');
      }
      await limitToOrganization(db, row.organization_id);
      const term = (await db.query<{ id: string; revision: string; started_at: Date }>(`SELECT id,revision::text AS revision,started_at
        FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2 AND ended_at IS NULL FOR SHARE`,
      [row.organization_id, personId.toLowerCase()])).rows[0];
      if (!term) return fail(404, 'term_not_found');
      return { contract: organizationInstallationsContract, installationId: installationId.toLowerCase(), personId: personId.toLowerCase(),
        termId: term.id, revision: term.revision, startedAt: term.started_at.toISOString() };
    });
  }

  private async event(db: PoolClient, appId: string, actor: string, action: string) {
    await db.query('INSERT INTO application_events (application_id, actor_person_id, action) VALUES ($1,$2,$3)', [appId, actor, action]);
  }
}
