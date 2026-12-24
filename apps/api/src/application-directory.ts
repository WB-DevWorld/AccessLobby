import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { applicationLaunchUrl } from './application-launch.js';
import { lockApplicationManager } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { aiSetting } from './ai-spending.js';
import { ApplicationError, applicationDescription, wellFormed } from './applications.js';
import { longDescription, longDescriptionView, parseLongDescriptionChange, publicLongDescription, queueLongDescription,
  saveOwnerLongDescription, type LongDescriptionRow } from './long-descriptions.js';
import { listedOwnerJoin } from './organization-directory-sql.js';
import type { DirectoryVisibility } from './directory-visibility.js';
import { validId } from './organizations.js';
import { directoryOpenToEveryone } from './platform-directory.js';

/** DIR-001: app descriptions and the public app directory. An app is public
 * only while its owner has chosen it AND the app itself is open to be found
 * and entered. Hidden and restricted apps can never be published. */
export const applicationListingContract = 'accesslobby.application-listing.v0.1' as const;
export const applicationDirectoryContract = 'accesslobby.application-directory.v0.1' as const;
export const applicationDirectoryPageSize = 25;
export const protectedApplicationClients = ['accesslobby-web', 'accesslobby-api'];
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;

interface ListingRow {
  id: string; client_id: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled'; trust_class: string;
  visibility: 'discoverable' | 'hidden'; admission: 'authenticated_open' | 'grant_required';
  owner_person_id: string; owner_organization_id: string | null;
}
interface EntryRow { description: string | null; listed: boolean; version: string; changed_at: Date; changed_by: string | null }

/** Why the app cannot be public now, or null when only the owner's choice is left. */
export type ListingBlock = 'protected' | 'hidden' | 'restricted' | 'inactive';
export function listingBlock(app: Pick<ListingRow, 'client_id' | 'status' | 'trust_class' | 'visibility' | 'admission'>): ListingBlock | null {
  if (protectedApplicationClients.includes(app.client_id)) return 'protected';
  if (app.visibility !== 'discoverable') return 'hidden';
  if (app.admission !== 'authenticated_open') return 'restricted';
  return app.status === 'active' && app.trust_class === 'first_party' ? null : 'inactive';
}

function view(app: ListingRow, entry: EntryRow | undefined, openToEveryone: boolean, long: LongDescriptionRow | undefined, aiWriter: boolean) {
  const block = listingBlock(app), listed = entry?.listed ?? false;
  return { contract: applicationListingContract, application: { id: app.id, name: app.name, status: app.status },
    listing: { description: entry?.description ?? null, listed, shown: listed && block === null, openToEveryone, block,
      version: entry?.version ?? '0', changedAt: entry?.changed_at.toISOString() ?? null,
      changedAutomatically: entry !== undefined && entry.changed_by === null },
    longDescription: longDescriptionView(long, aiWriter),
    canChange: app.status !== 'cancelled' && block !== 'protected' };
}

/** SQL for "the public may see this app", for applications a joined with
 * application_directory_entries e. $param holds protectedApplicationClients. */
export const publicApplicationCondition = (param: string) => `e.listed AND a.status='active' AND a.trust_class='first_party'
        AND a.visibility='discoverable' AND a.admission='authenticated_open' AND a.client_id <> ALL(${param}::text[])
        AND CASE WHEN a.owner_organization_id IS NULL
          THEN EXISTS (SELECT 1 FROM persons p WHERE p.id=a.owner_person_id AND p.status='active')
          ELSE EXISTS (SELECT 1 FROM organizations o WHERE o.id=a.owner_organization_id AND o.status='active') END`;

const entryColumns = 'description,listed,version::text AS version,changed_at,changed_by';

export function parseDirectoryQuery(value: unknown): { q: string; after: { key: string; id: string } | null } {
  const invalid = () => fail(400, 'invalid_directory_query');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const query = value as Record<string, unknown>;
  if (Object.keys(query).some(key => key !== 'q' && key !== 'after')) return invalid();
  const { q = '', after = '' } = query;
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) || !wellFormed(q) ||
      typeof after !== 'string' || after.length > 1024) return invalid();
  if (!after) return { q: q.trim(), after: null };
  // The cursor is the last row's own sort key. It is never looked up, so a
  // made-up cursor cannot reveal whether some unlisted app exists.
  try {
    const parsed: unknown = JSON.parse(Buffer.from(after, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && parsed[0].length <= 240 &&
        !parsed[0].includes('\0') && wellFormed(parsed[0]) && validId(parsed[1])) return { q: q.trim(), after: { key: parsed[0], id: parsed[1] } };
  } catch { /* Same answer as any other malformed cursor. */ }
  return invalid();
}

export interface PublicRow { client_id: string; name: string; description: string; signup_open: boolean; redirect_uri: string; launch_url: string | null; logo: boolean }
export function publicFields(row: PublicRow) {
  let launchUrl: string | null = null;
  try { if (row.launch_url) launchUrl = applicationLaunchUrl(row.launch_url, row.redirect_uri); } catch { /* Obsolete metadata supplies no link. */ }
  return { clientId: row.client_id, name: row.name, description: row.description, signupOpen: row.signup_open, logo: row.logo, launchUrl };
}

/** The app's owner, only when it is an organization that is itself listed (DIR-004). */
export const publicOwner = (row: { owner_public_id: string | null; owner_name: string | null }) =>
  row.owner_public_id && row.owner_name ? { id: row.owner_public_id, name: row.owner_name } : null;

export class ApplicationDirectoryStore {
  /** aiWriter: whether this deployment runs the private description writer (DIR-002). */
  constructor(private readonly pool: Pool, private readonly aiWriter = false) {}

  /** Nobody is told to expect an AI text while operators have AI switched off (AIC-001). */
  private async aiAvailable(db: PoolClient) { return this.aiWriter && (await aiSetting(db)).enabled; }

  /** Without signing in, unless operators keep the directory for signed-in
   * people. Either way nobody is told more. Every condition is in the one statement that selects rows, so
   * an unlisted, hidden, restricted or inactive app gives the same answer as
   * one that does not exist. Apps whose owner can no longer act are left out,
   * because nobody could take them down. */
  async published(value: unknown, signedIn = false) {
    const { q, after } = parseDirectoryQuery(value);
    if (!signedIn && !await directoryOpenToEveryone(this.pool)) return fail(403, 'directory_sign_in_required');
    const search = q.replace(/[\\%_]/g, '\\$&');
    const rows = (await this.pool.query<{ id: string; client_id: string; name: string; description: string; signup_open: boolean;
      redirect_uri: string; launch_url: string | null; logo: boolean; sort_key: string }>(`SELECT a.id,a.client_id,a.name,e.description,a.signup_open,
        a.redirect_uri,l.launch_url,lower(a.name) AS sort_key,
        EXISTS (SELECT 1 FROM application_logos g WHERE g.application_id=a.id AND g.png IS NOT NULL) AS logo
      FROM application_directory_entries e JOIN applications a ON a.id=e.application_id
        LEFT JOIN application_launches l ON l.application_id=a.id
      WHERE ${publicApplicationCondition('$1')}
        AND ($2::text='' OR a.name ILIKE '%' || $2 || '%' ESCAPE '\\')
        AND ($3::text IS NULL OR (lower(a.name) COLLATE "C", a.id) > ($3::text COLLATE "C", $4::uuid))
      ORDER BY lower(a.name) COLLATE "C", a.id LIMIT $5`,
    [protectedApplicationClients, search, after?.key ?? null, after?.id ?? null, applicationDirectoryPageSize + 1])).rows;
    const page = rows.slice(0, applicationDirectoryPageSize), last = page.at(-1);
    return { contract: applicationDirectoryContract, query: q,
      applications: page.map(publicFields),
      nextCursor: rows.length > applicationDirectoryPageSize && last
        ? Buffer.from(JSON.stringify([last.sort_key, last.id])).toString('base64url') : null };
  }

  /** Anonymous. One listed app with its longer text. Every other client ID, real or not, is the same 404. */
  async publishedApplication(clientId: unknown, signedIn = false, views?: DirectoryVisibility) {
    // First, so that a closed directory answers the same whether or not the app exists.
    if (!signedIn && !await directoryOpenToEveryone(this.pool)) return fail(403, 'directory_sign_in_required');
    if (typeof clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(clientId)) return fail(404, 'application_not_found');
    const row = (await this.pool.query<{ id: string; client_id: string; name: string; description: string; signup_open: boolean;
      redirect_uri: string; launch_url: string | null; logo: boolean; owner_public_id: string | null; owner_name: string | null } & LongDescriptionRow>(`SELECT a.id,a.client_id,a.name,e.description,a.signup_open,
        a.redirect_uri,l.launch_url,EXISTS (SELECT 1 FROM application_logos g WHERE g.application_id=a.id AND g.png IS NOT NULL) AS logo,
        d.body,d.origin,d.sources,listed_owner.owner_public_id,listed_owner.owner_name
      FROM application_directory_entries e JOIN applications a ON a.id=e.application_id
        LEFT JOIN application_launches l ON l.application_id=a.id
        LEFT JOIN application_long_descriptions d ON d.application_id=a.id
        ${listedOwnerJoin}
      WHERE a.client_id=$2 AND ${publicApplicationCondition('$1')}`, [protectedApplicationClients, clientId])).rows[0];
    if (!row) return fail(404, 'application_not_found');
    views?.count('app', 'opened', [row.id]);
    return { contract: applicationDirectoryContract, application: { ...publicFields(row), organization: publicOwner(row),
      longDescription: publicLongDescription(row) } };
  }

  /** Calling client, application, then owner: the order other app writers use. */
  private async transaction<T>(actor: string, appId: string, auth: AuthenticatedSubject, lock: 'SHARE' | 'UPDATE',
    work: (db: PoolClient, app: ListingRow) => Promise<T>): Promise<T> {
    if (!validId(actor) || !validId(appId)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, auth);
      const app = (await db.query<ListingRow>(`SELECT id,client_id,name,status,trust_class,visibility,admission,owner_person_id,owner_organization_id
        FROM applications WHERE id=$1 FOR ${lock}`, [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, actor, auth);
      const result = await work(db, app);
      await authenticateApplicationOwnerRead(db, actor, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** The owner's own text, or their acceptance of the AI's. Either ends the "Written by AI" label. */
  async changeLongDescription(actor: string, appId: string, input: unknown, auth: AuthenticatedSubject) {
    const change = parseLongDescriptionChange(input);
    return this.transaction(actor, appId, auth, 'UPDATE', async (db, app) => {
      if (protectedApplicationClients.includes(app.client_id)) return fail(403, 'protected_application');
      if (app.status === 'cancelled') return fail(409, 'application_listing_unavailable');
      const changed = await saveOwnerLongDescription(db, app.id, actor.toLowerCase(), change);
      return { ...view(app, await this.entry(db, app.id), await directoryOpenToEveryone(db), await longDescription(db, app.id), await this.aiAvailable(db)), changed };
    });
  }

  private async entry(db: PoolClient, appId: string) {
    return (await db.query<EntryRow>(`SELECT ${entryColumns} FROM application_directory_entries WHERE application_id=$1`, [appId])).rows[0];
  }

  async detail(actor: string, appId: string, auth: AuthenticatedSubject) {
    return this.transaction(actor, appId, auth, 'SHARE', async (db, app) =>
      view(app, await this.entry(db, app.id), await directoryOpenToEveryone(db), await longDescription(db, app.id), await this.aiAvailable(db)));
  }

  async change(actor: string, appId: string, input: unknown, auth: AuthenticatedSubject) {
    const invalid = () => fail(400, 'invalid_application_listing');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
    const body = input as Record<string, unknown>, keys = ['description', 'listed', 'expectedVersion'];
    if (Object.keys(body).length !== keys.length || Object.keys(body).some(key => !keys.includes(key)) ||
        typeof body.listed !== 'boolean' || !validVersion(body.expectedVersion)) return invalid();
    const description = applicationDescription(body.description), { listed, expectedVersion } = body as { listed: boolean; expectedVersion: string };
    if (listed && description === null) return fail(400, 'application_description_required');
    return this.transaction(actor, appId, auth, 'UPDATE', async (db, app) => {
      if (protectedApplicationClients.includes(app.client_id)) return fail(403, 'protected_application');
      if (app.status === 'cancelled') return fail(409, 'application_listing_unavailable');
      // The application row is locked, so its entry cannot change underneath.
      const entry = await this.entry(db, app.id), version = entry?.version ?? '0';
      const same = (entry?.description ?? null) === description && (entry?.listed ?? false) === listed;
      // The same change sent twice is confirmed, not repeated.
      const retry = same && entry?.changed_by === actor.toLowerCase() && BigInt(version) === BigInt(expectedVersion) + 1n;
      if (version !== expectedVersion && !retry) return fail(409, 'stale_application_listing');
      const openToEveryone = await directoryOpenToEveryone(db), long = await longDescription(db, app.id);
      if (same) return { ...view(app, entry, openToEveryone, long, await this.aiAvailable(db)), changed: false };
      const block = listingBlock(app);
      // Turning a listing off, or editing the text of one already chosen, always stays possible.
      if (listed && !entry?.listed && block !== null) return fail(409, `application_listing_${block}`);
      const saved = (await db.query<EntryRow>(`INSERT INTO application_directory_entries(application_id,description,listed,changed_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(application_id) DO UPDATE SET description=EXCLUDED.description,listed=EXCLUDED.listed,
          version=application_directory_entries.version+1,changed_at=clock_timestamp(),changed_by=EXCLUDED.changed_by
        RETURNING ${entryColumns}`, [app.id, description, listed, actor])).rows[0]!;
      const actions = [...((entry?.description ?? null) !== description ? ['application.description_changed'] : []),
        ...((entry?.listed ?? false) !== listed ? [listed ? 'application.listed_publicly' : 'application.unlisted'] : [])];
      for (const action of actions) await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [app.id, actor, action]);
      // Only a listed app is researched, and only while it has no longer text.
      if (listed) await queueLongDescription(db, app.id);
      return { ...view(app, saved, openToEveryone, await longDescription(db, app.id), await this.aiAvailable(db)), changed: true };
    });
  }
}
