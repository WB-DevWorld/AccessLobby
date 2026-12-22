import type { Pool, PoolClient } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { supportContactUrl } from './legal-links.js';
import { validId } from './organizations.js';
import { protectedSuspensionClients } from './suspend-app.js';

export const applicationSupportContract = 'accesslobby.application-support.v0.1' as const;
export const publicApplicationSupportContract = 'accesslobby.public-application-support.v0.1' as const;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

/**
 * An email address, or a page on the app's own site: the host whose domain was
 * proved, or one above it. People follow this link from a sign-in page, so it
 * may not lead to a site nobody checked.
 */
export function applicationSupportUrl(value: unknown, callback: string): string | null {
  const url = supportContactUrl(value);
  if (!url || url.startsWith('mailto:')) return url;
  const host = new URL(url).hostname, app = new URL(callback).hostname;
  return host === app || app.endsWith(`.${host}`) ? url : null;
}

interface AppRow { id: string; client_id: string; name: string; status: string; redirect_uri: string; owner_person_id: string; owner_organization_id: string | null }

/** DEV-004. */
export class ApplicationSupportStore {
  constructor(private readonly pool: Pool) {}

  /** Public: sign-in pages lead here before anyone is authenticated. Null says nothing about why. */
  async published(clientId: string) {
    if (!/^[a-z0-9_-]{1,80}$/.test(clientId) || protectedSuspensionClients.has(clientId)) return null;
    const app = (await this.pool.query<{ name: string; redirect_uri: string; url: string | null }>(`SELECT a.name,a.redirect_uri,s.url FROM applications a
      LEFT JOIN application_support_contacts s ON s.application_id=a.id
      WHERE a.client_id=$1 AND a.status='active' AND a.trust_class='first_party'`, [clientId])).rows[0];
    // Checked again here: the app's address may have changed since the contact was saved.
    return app ? { contract: publicApplicationSupportContract, clientId, name: app.name, contact: applicationSupportUrl(app.url, app.redirect_uri) } : null;
  }

  private async transaction<T>(manager: string, appId: string, actor: AuthenticatedSubject, write: boolean, work: (db: PoolClient, app: AppRow) => Promise<T>): Promise<T> {
    if (!validId(manager) || !validId(appId)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<AppRow>(`SELECT id,client_id,name,status,redirect_uri,owner_person_id,owner_organization_id FROM applications
        WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR ${write ? 'UPDATE' : 'SHARE'}`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) return fail(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      const result = await work(db, app);
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async view(db: PoolClient, app: AppRow) {
    const row = (await db.query<{ url: string | null; version: number; updated_at: Date }>('SELECT url,version,updated_at FROM application_support_contacts WHERE application_id=$1', [app.id])).rows[0];
    return { contract: applicationSupportContract, application: { id: app.id, clientId: app.client_id, name: app.name }, siteHost: new URL(app.redirect_uri).hostname,
      contact: row?.url ?? null, version: row?.version ?? 0, updatedAt: row?.updated_at.toISOString() ?? null,
      // Saved, but no longer on the app's own site, so people do not see it.
      hidden: !!row?.url && applicationSupportUrl(row.url, app.redirect_uri) === null, canChange: app.status !== 'cancelled' && !protectedSuspensionClients.has(app.client_id) };
  }

  detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    return this.transaction(manager, appId, actor, false, (db, app) => this.view(db, app));
  }

  async set(manager: string, appId: string, actor: AuthenticatedSubject, input: unknown) {
    const body = input as { contact?: unknown; expectedVersion?: unknown } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'contact,expectedVersion' ||
        !Number.isSafeInteger(body.expectedVersion)) return fail(400, 'invalid_application_support');
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      const before = await this.view(db, app);
      if (!before.canChange) return fail(409, 'application_support_unavailable');
      const contact = body.contact === null ? null : applicationSupportUrl(body.contact, app.redirect_uri);
      if (body.contact !== null && contact === null) return fail(400, 'invalid_application_support');
      if (before.version !== body.expectedVersion) return fail(409, 'application_support_changed');
      if (before.contact !== contact) {
        await db.query(`INSERT INTO application_support_contacts(application_id,url,updated_by) VALUES($1,$2,$3) ON CONFLICT (application_id) DO UPDATE SET
          url=EXCLUDED.url,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp(),version=application_support_contacts.version+1`, [app.id, contact, manager]);
        await db.query("INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,'application.support_contact_changed')", [app.id, manager]);
      }
      return this.view(db, app);
    });
  }
}
