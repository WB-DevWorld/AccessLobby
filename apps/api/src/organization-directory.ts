import type { Pool, PoolClient } from 'pg';
import { applicationDirectoryPageSize, protectedApplicationClients, publicApplicationColumns, publicApplicationCondition, publicApplicationTables, publicFields, publicOwner,
  type PublicRow } from './application-directory.js';
import { applicationCategories, isApplicationCategory } from './application-categories.js';
import { ApplicationError, applicationDescription, wellFormed } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { readDirectoryVisibility, type DirectoryVisibility } from './directory-visibility.js';
import { hasContactDetails } from './inviter-name.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, operatorContract, signupRoles, validOperatorReference } from './operators.js';
import { listedOwnerJoin, publicOrganizationCondition } from './organization-directory-sql.js';
import type { OrganizationType } from './organization-profile.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';
import { directoryOpenToEveryone } from './platform-directory.js';
import { requirePrivilegedStepUp } from './platform-roles.js';

/** DIR-004: organizations in the public directory, and one search across
 * listed apps and organizations. An organization is public only while its
 * owner has chosen it and no operator has taken it down. */
export const organizationListingContract = 'accesslobby.organization-listing.v0.1' as const;
export const directoryContract = 'accesslobby.directory.v0.1' as const;
/** Without a kind, both groups start short, so that one never hides the other. */
export const directoryPreviewSize = 10;
const organizationAppsLimit = 50;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> => plain(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;

interface EntryRow { public_id: string; description: string | null; listed: boolean; blocked: boolean; version: string; changed_at: Date; changed_by: string }
const entryColumns = 'public_id,description,listed,blocked,version::text AS version,changed_at,changed_by';
async function readEntry(db: PoolClient, orgId: string) {
  return (await db.query<EntryRow>(`SELECT ${entryColumns} FROM organization_directory_entries WHERE organization_id=$1`, [orgId])).rows[0];
}

/** What an operator sees with the organization record. */
export async function readOrganizationDirectoryState(db: PoolClient, orgId: string) {
  const entry = await readEntry(db, orgId);
  return { publicId: entry?.public_id ?? null, description: entry?.description ?? null, listed: entry?.listed ?? false,
    blocked: entry?.blocked ?? false, version: entry?.version ?? '0' };
}

/** The same plain text rule as an app, without links, addresses or phone
 * numbers: nobody has checked who an organization is. */
function organizationDescription(value: unknown): string | null {
  const invalid = () => fail(400, 'invalid_organization_description');
  let text: string | null;
  try { text = applicationDescription(value); }
  catch (error) { if (error instanceof ApplicationError) return invalid(); throw error; }
  return text !== null && hasContactDetails(text) ? invalid() : text;
}

type Kind = 'apps' | 'organizations';
interface Cursor { rank: 0 | 1; key: string; id: string }
export function parseCombinedDirectoryQuery(value: unknown): { q: string; kind: Kind | null; category: string | null; after: Cursor | null } {
  const invalid = () => fail(400, 'invalid_directory_query');
  if (!plain(value) || Object.keys(value).some(key => !['q', 'kind', 'category', 'after'].includes(key))) return invalid();
  const { q = '', kind = '', category = '', after = '' } = value;
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) || !wellFormed(q) ||
      (kind !== '' && kind !== 'apps' && kind !== 'organizations') ||
      // Only apps have one of these categories.
      (category !== '' && (kind !== 'apps' || !isApplicationCategory(category))) ||
      typeof after !== 'string' || after.length > 1024 || (after && !kind)) return invalid();
  const query = { q: q.trim(), kind: kind === '' ? null : kind as Kind, category: category === '' ? null : category as string };
  if (!after) return { ...query, after: null };
  // The last row's own sort key, as in DIR-001: it is never looked up.
  try {
    const parsed: unknown = JSON.parse(Buffer.from(after, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 3 && (parsed[0] === 0 || parsed[0] === 1) && typeof parsed[1] === 'string' &&
        parsed[1].length <= 240 && !parsed[1].includes('\0') && wellFormed(parsed[1]) && validId(parsed[2])) {
      return { ...query, after: { rank: parsed[0], key: parsed[1], id: parsed[2] } };
    }
  } catch { /* Same answer as any other malformed cursor. */ }
  return invalid();
}

/** Every word must appear in the public text. $1 holds the words as LIKE patterns; a name with all of them comes first. */
const hasWords = (text: string) => `NOT EXISTS (SELECT 1 FROM unnest($1::text[]) w WHERE ${text} NOT ILIKE w ESCAPE '\\')`;
/** The searched rows as `found`, after the cursor in $2 to $4, at most $5 of them. */
const ranked = (columns: string, from: string, name: string, text: string, id: string) => `SELECT * FROM (
    SELECT ${columns},${id} AS sort_id,lower(${name}) AS sort_key,CASE WHEN ${hasWords(name)} THEN 0 ELSE 1 END AS sort_rank
    FROM ${from} AND ${hasWords(text)}) found
  WHERE $2::int IS NULL OR (sort_rank,sort_key COLLATE "C",sort_id) > ($2::int,$3::text COLLATE "C",$4::uuid)
  ORDER BY sort_rank,sort_key COLLATE "C",sort_id LIMIT $5`;
interface SortRow { sort_id: string; sort_key: string; sort_rank: number }
function group<Row extends SortRow, Item>(rows: Row[], size: number, item: (row: Row) => Item) {
  const page = rows.slice(0, size), last = page.at(-1);
  return { items: page.map(item), nextCursor: rows.length > size && last
    ? Buffer.from(JSON.stringify([last.sort_rank, last.sort_key, last.sort_id])).toString('base64url') : null };
}

interface OrganizationRow { public_id: string; name: string; description: string; organization_type: OrganizationType | null; business_category: string | null }
/** No internal ID, person, role, contact or size. The type and category are the organization's own words. */
const publicOrganization = (row: OrganizationRow) => ({ id: row.public_id, name: row.name, description: row.description,
  organizationType: row.organization_type, businessCategory: row.business_category });
const organizationColumns = 'd.public_id,o.name,d.description,o.organization_type,o.business_category';
const organizationTables = 'organization_directory_entries d JOIN organizations o ON o.id=d.organization_id';
/** The same answer for organizations from the words kept beside each listing
 * (DIR-006): names with every word first, then the rest, each part read in
 * order from an index and stopped at the page size. $1 to $4 are the size and
 * the cursor; the words follow from $5. */
export function organizationSearch(words: number): string {
  const has = (column: string) => Array.from({ length: words }, (_, index) => `d.${column} LIKE lower($${index + 5}::text)`).join(' AND ') || 'true';
  const part = (rank: 0 | 1, condition: string) => `(SELECT ${organizationColumns},d.public_id AS sort_id,d.search_name AS sort_key,${rank} AS sort_rank
    FROM ${organizationTables} WHERE ${publicOrganizationCondition} AND ${condition} AND ($2::int IS NULL OR ${rank}>$2::int
      OR ${rank}=$2::int AND (d.search_name COLLATE "C",d.public_id)>($3::text COLLATE "C",$4::uuid))
    ORDER BY d.search_name COLLATE "C",d.public_id LIMIT $1)`;
  // Without words every name matches, so there is only the first part.
  return words === 0 ? part(0, 'true') : `SELECT * FROM (${part(0, has('search_name'))} UNION ALL
    ${part(1, `${has('search_text')} AND NOT (${has('search_name')})`)}) found
    ORDER BY sort_rank,sort_key COLLATE "C",sort_id LIMIT $1`;
}
type ApplicationRow = PublicRow & { owner_public_id: string | null; owner_name: string | null };
/** A category is found by the words people read, not by its code. */
const categoryLabel = '(SELECT c.label FROM unnest($8::text[],$9::text[]) c(code,label) WHERE c.code=e.category)';

export class OrganizationDirectoryStore {
  constructor(private readonly pool: Pool, private readonly organizations: OrganizationStore) {}

  /** One call for a page of results. Unlisted apps and organizations answer as if they did not exist.
   * `views` counts what the page shows (INS-003), only for a person's page view. */
  async search(value: unknown, signedIn = false, views?: DirectoryVisibility) {
    const { q, kind, category, after } = parseCombinedDirectoryQuery(value);
    if (!signedIn && !await directoryOpenToEveryone(this.pool)) return fail(403, 'directory_sign_in_required');
    const size = kind ? applicationDirectoryPageSize : directoryPreviewSize;
    const words = q.split(/\s+/).filter(Boolean).map(word => `%${word.replace(/[\\%_]/g, '\\$&')}%`);
    const values = [words, after?.rank ?? null, after?.key ?? null, after?.id ?? null, size + 1];
    const [applications, organizations] = await Promise.all([
      kind === 'organizations' ? null : this.pool.query<ApplicationRow & SortRow>(ranked(
        `${publicApplicationColumns},listed_owner.owner_public_id,listed_owner.owner_name`,
        `${publicApplicationTables} ${listedOwnerJoin} WHERE ${publicApplicationCondition('$6')} AND ($7::text IS NULL OR e.category=$7)`,
        'a.name', `concat_ws(' ',a.name,e.description,${categoryLabel})`, 'a.id'),
      [...values, protectedApplicationClients, category, Object.keys(applicationCategories), Object.values(applicationCategories)]),
      kind === 'apps' ? null : this.pool.query<OrganizationRow & SortRow>(organizationSearch(words.length),
        [size + 1, after?.rank ?? null, after?.key ?? null, after?.id ?? null, ...words]),
    ]);
    const measure = q ? 'found' : 'browsed';
    views?.count('app', measure, applications?.rows.slice(0, size).map(row => row.sort_id) ?? []);
    views?.count('organization', measure, organizations?.rows.slice(0, size).map(row => row.sort_id) ?? []);
    return { contract: directoryContract, query: q, kind, category,
      applications: applications && group(applications.rows, size, row => ({ ...publicFields(row), organization: publicOwner(row) })),
      organizations: organizations && group(organizations.rows, size, publicOrganization) };
  }

  /** One listed organization and its listed apps. Every other ID, real or not, is the same 404. */
  async published(publicId: unknown, signedIn = false, views?: DirectoryVisibility) {
    // First, so that a closed directory answers the same whether or not the organization exists.
    if (!signedIn && !await directoryOpenToEveryone(this.pool)) return fail(403, 'directory_sign_in_required');
    if (!validId(publicId)) return fail(404, 'organization_not_found');
    const [organization, applications] = await Promise.all([
      this.pool.query<OrganizationRow>(`SELECT ${organizationColumns} FROM ${organizationTables}
        WHERE d.public_id=$1 AND ${publicOrganizationCondition}`, [publicId]),
      this.pool.query<PublicRow & { id: string }>(`SELECT a.id,${publicApplicationColumns} FROM ${publicApplicationTables}
        WHERE a.owner_organization_id=(SELECT organization_id FROM organization_directory_entries WHERE public_id=$2)
          AND ${publicApplicationCondition('$1')} ORDER BY lower(a.name) COLLATE "C",a.id LIMIT $3`,
      [protectedApplicationClients, publicId, organizationAppsLimit + 1]),
    ]);
    const row = organization.rows[0];
    if (!row) return fail(404, 'organization_not_found');
    views?.count('organization', 'opened', [row.public_id]);
    views?.count('app', 'browsed', applications.rows.slice(0, organizationAppsLimit).map(app => app.id));
    return { contract: directoryContract, organization: { ...publicOrganization(row),
      applications: applications.rows.slice(0, organizationAppsLimit).map(publicFields), moreApplications: applications.rows.length > organizationAppsLimit } };
  }

  private async view(db: PoolClient, orgId: string, role: 'owner' | 'administrator', entry: EntryRow | undefined) {
    return { contract: organizationListingContract, organizationId: orgId.toLowerCase(), canChange: role === 'owner',
      listing: { publicId: entry?.public_id ?? null, description: entry?.description ?? null, listed: entry?.listed ?? false,
        blocked: entry?.blocked ?? false, openToEveryone: await directoryOpenToEveryone(db), version: entry?.version ?? '0',
        changedAt: entry?.changed_at.toISOString() ?? null },
      // INS-003. Null while there has never been a listing to look at.
      visibility: entry ? await readDirectoryVisibility(db, 'organization', entry.public_id) : null };
  }

  /** Owners and administrators read it; only an owner decides. */
  async detail(actor: string, orgId: string, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(actor, orgId, true, auth, async (db, role) =>
      this.view(db, orgId, role as 'owner' | 'administrator', await readEntry(db, orgId)));
  }

  async change(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    if (!exact(input, ['description', 'listed', 'expectedVersion']) || typeof input.listed !== 'boolean' || !validVersion(input.expectedVersion)) {
      return fail(400, 'invalid_organization_listing');
    }
    const description = organizationDescription(input.description), listed = input.listed, expected = input.expectedVersion;
    if (listed && description === null) return fail(400, 'organization_description_required');
    // The organization row is locked, so its entry cannot change underneath.
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role, event) => {
      if (role !== 'owner') return fail(403, 'organization_owner_required');
      const entry = await readEntry(db, orgId), version = entry?.version ?? '0';
      const before = { description: entry?.description ?? null, listed: entry?.listed ?? false };
      const same = before.description === description && before.listed === listed;
      // The same change sent twice is confirmed, not repeated.
      const retry = same && entry?.changed_by === actor.toLowerCase() && BigInt(version) === BigInt(expected) + 1n;
      if (version !== expected && !retry) return fail(409, 'stale_organization_listing');
      if (listed && entry?.blocked) return fail(409, 'organization_listing_blocked');
      if (same) return { ...await this.view(db, orgId, role, entry), changed: false };
      const saved = (await db.query<EntryRow>(`INSERT INTO organization_directory_entries(organization_id,description,listed,changed_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(organization_id) DO UPDATE SET description=EXCLUDED.description,listed=EXCLUDED.listed,
          version=organization_directory_entries.version+1,changed_at=clock_timestamp(),changed_by=EXCLUDED.changed_by
        RETURNING ${entryColumns}`, [orgId, description, listed, actor])).rows[0]!;
      if (before.description !== description) await event('organization.description_changed');
      if (before.listed !== listed) await event(listed ? 'organization.listed_publicly' : 'organization.unlisted');
      return { ...await this.view(db, orgId, role, saved), changed: true };
    });
  }

  /** An operator takes a listing down and keeps it down, or lets the owner choose again. It never lists an organization. */
  async moderate(actor: string, orgId: unknown, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    const refuse = (status: number, code: string): never => { throw new OperatorError(status, code); };
    if (!validId(actor)) return refuse(403, 'operator_access_denied');
    if (!validId(orgId)) return refuse(404, 'organization_not_found');
    if (!exact(input, ['blocked', 'reference', 'expectedVersion']) || typeof input.blocked !== 'boolean' ||
        !validOperatorReference(input.reference) || !validVersion(input.expectedVersion)) return refuse(400, 'invalid_organization_listing');
    const { blocked, reference, expectedVersion } = input as { blocked: boolean; reference: string; expectedVersion: string };
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Calling client, organization, then person: the order other organization writers use.
      await lockOperatorClientAuthentication(db, auth);
      const organization = await db.query('SELECT 1 FROM organizations WHERE id=$1 FOR UPDATE', [orgId]);
      const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()}
        AND role=ANY($2::text[]) FOR SHARE`, [actor, signupRoles]);
      if (person.rows[0]?.status !== 'active' || !grant.rowCount) return refuse(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const entry = await readEntry(db, orgId);
      if (!organization.rowCount || !entry) return refuse(404, 'organization_listing_not_found');
      const retry = entry.blocked === blocked && entry.changed_by === actor.toLowerCase() && BigInt(entry.version) === BigInt(expectedVersion) + 1n;
      if (entry.version !== expectedVersion && !retry) return refuse(409, 'stale_organization_listing');
      const changed = entry.blocked !== blocked;
      if (changed) {
        await db.query(`UPDATE organization_directory_entries SET blocked=$2,listed=false,version=version+1,changed_at=clock_timestamp(),changed_by=$3
          WHERE organization_id=$1`, [orgId, blocked, actor]);
        await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'organization',$3,$4)`,
          [actor, blocked ? 'operator.organization_listing.blocked' : 'operator.organization_listing.allowed', orgId.toLowerCase(), reference]);
      }
      await currentOperatorAuthentication(db, actor, auth);
      const directory = await readOrganizationDirectoryState(db, orgId);
      await db.query('COMMIT');
      return { contract: operatorContract, organizationId: orgId.toLowerCase(), directory, changed };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
