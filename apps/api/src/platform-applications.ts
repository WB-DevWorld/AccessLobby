import type { Pool, PoolClient } from 'pg';
import { ApplicationError, type ApplicationStore } from './applications.js';
import { machineIdentityState } from './machine-identities.js';
import type { VerifiedMachine } from './machine-sign-in.js';
import { OperatorError } from './operators.js';
import { applicationProgress, type ApplicationPhase } from './owner-application-progress.js';
import { proofHost, proofValue } from './origin-proof.js';

/**
 * PLT-001. A platform that runs many shops asks for the sign-in of each new
 * one with its own service. This files the same request a person files on the
 * website, for the organization that owns the service. It approves nothing:
 * the address proof and the review by a second person stay as they are.
 */
export const platformApplicationContract = 'accesslobby.platform-application.v0.1' as const;
/** Requests of one platform that still wait for their proof, review or activation. */
export const platformOpenLimit = 20;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const fields = ['clientId', 'name', 'description', 'redirectUri', 'logoutUri', 'backchannelLogoutUri', 'visibility', 'admission'];
const required = ['clientId', 'name', 'redirectUri', 'logoutUri', 'visibility', 'admission'];

export type PlatformApplicationStatus = 'address_proof_needed' | 'in_review' | 'not_approved' | 'activating' | 'active' | 'suspended' | 'cancelled';
/** A platform learns what it can act on. How AccessLobby works inside is not its concern. */
const statuses: Record<ApplicationPhase, PlatformApplicationStatus> = { domain_required: 'address_proof_needed', review_required: 'in_review', operator_required: 'in_review',
  review_rejected: 'not_approved', ready_for_operator: 'activating', activation_queued: 'activating', activation_running: 'activating', activation_attention: 'activating',
  active: 'active', suspended: 'suspended', cancelled: 'cancelled' };

interface Platform { id: string; organizationId: string; responsiblePersonId: string }
interface Registered { id: string; client_id: string; name: string; redirect_uri: string; logout_uri: string; backchannel_logout_uri: string | null;
  visibility: string; admission: string; origin_challenge: string; origin_verified_at: Date | null }

export class PlatformApplicationStore {
  constructor(private readonly pool: Pool, private readonly applications: ApplicationStore) {}

  /** The service, if it may ask now. Read live, so a stop counts at once. The responsible person manages the organization, or the state is not `approved`. */
  private async platform(db: Pool | PoolClient, machine: VerifiedMachine, lock = ''): Promise<Platform> {
    const row = (await db.query<{ id: string; owner_organization_id: string; responsible_person_id: string }>(`SELECT m.id,m.owner_organization_id,m.responsible_person_id
      FROM machine_identities m JOIN machine_identity_sign_in s ON s.machine_identity_id=m.id AND s.status='ready' AND s.ready_at<to_timestamp($2::bigint+1)
      JOIN machine_app_requesters r ON r.machine_identity_id=m.id
      WHERE m.id=$1 AND m.kind='service' AND m.owner_organization_id IS NOT NULL AND ${machineIdentityState}='approved' ${lock}`, [machine.identityId, machine.issuedAt])).rows[0];
    return row ? { id: row.id, organizationId: row.owner_organization_id, responsiblePersonId: row.responsible_person_id } : fail(403, 'machine_access_denied');
  }

  /** Only what a service of this organization asked for, and only while the organization still owns it. */
  private async registered(platform: Platform, clientId: unknown): Promise<Registered> {
    const row = typeof clientId === 'string' ? (await this.pool.query<Registered>(`SELECT a.id,a.client_id,a.name,a.redirect_uri,a.logout_uri,a.backchannel_logout_uri,a.visibility,a.admission,a.origin_challenge,a.origin_verified_at
      FROM applications a JOIN machine_app_registrations g ON g.application_id=a.id WHERE a.client_id=$1 AND a.owner_organization_id=$2`, [clientId, platform.organizationId])).rows[0] : undefined;
    return row ?? fail(404, 'platform_application_not_found');
  }

  private async view(row: Registered) {
    const progress = await applicationProgress(this.pool, row.id);
    return { contract: platformApplicationContract, application: { id: row.id, clientId: row.client_id, name: row.name, status: statuses[progress!.phase],
      visibility: row.visibility, admission: row.admission, redirectUri: row.redirect_uri, logoutUri: row.logout_uri, backchannelLogoutUri: row.backchannel_logout_uri,
      addressProof: { type: 'TXT' as const, host: proofHost(row.redirect_uri), value: proofValue(row.origin_challenge), verifiedAt: row.origin_verified_at?.toISOString() ?? null } } };
  }

  /** The website's own rules decide; their refusals keep their codes. */
  private async filed<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) { if (!(error instanceof ApplicationError)) throw error;
      // The responsible person changed meanwhile. The service learns only that it may not.
      return error.status === 403 ? fail(403, 'machine_access_denied') : fail(error.status, error.code); }
  }

  /** Repeating the same request, after a lost answer for example, returns the first one. */
  async request(machine: VerifiedMachine, input: unknown) {
    const body = input as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields.includes(key)) || !required.every(key => key in body)) return fail(400, 'invalid_platform_application');
    const platform = await this.platform(this.pool, machine);
    let created = true;
    try {
      await this.filed(() => this.applications.request(platform.responsiblePersonId, { ...body, platform: 'web', organizationId: platform.organizationId }, undefined, {
        before: async db => {
          // Requests of one platform wait for each other, so the limit holds; a stop waits too.
          await this.platform(db, machine, 'FOR UPDATE OF m');
          const open = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM machine_app_registrations g JOIN applications a ON a.id=g.application_id
            WHERE a.owner_organization_id=$1 AND a.status='requested'`, [platform.organizationId])).rows[0]!.count;
          if (open >= platformOpenLimit) return fail(429, 'too_many_application_requests');
        },
        after: async (db, id) => { await db.query('INSERT INTO machine_app_registrations(application_id,machine_identity_id) VALUES($1,$2)', [id, platform.id]); },
      }));
    } catch (error) {
      if (!(error instanceof OperatorError) || error.code !== 'client_id_taken') throw error;
      const earlier = await this.registered(platform, body.clientId).catch(() => null);
      if (!earlier || earlier.name !== String(body.name).trim() || earlier.redirect_uri !== body.redirectUri || earlier.logout_uri !== body.logoutUri ||
          earlier.backchannel_logout_uri !== (body.backchannelLogoutUri || null) || earlier.visibility !== body.visibility || earlier.admission !== body.admission) throw error;
      created = false;
    }
    return { ...await this.view(await this.registered(platform, body.clientId)), created };
  }

  async read(machine: VerifiedMachine, clientId: unknown) {
    return this.view(await this.registered(await this.platform(this.pool, machine), clientId));
  }

  /** Looks for the DNS record now, once. */
  async checkAddress(machine: VerifiedMachine, clientId: unknown) {
    const platform = await this.platform(this.pool, machine), row = await this.registered(platform, clientId);
    await this.filed(() => this.applications.verifyOrigin(platform.responsiblePersonId, row.id));
    return this.view(await this.registered(platform, clientId));
  }
}
