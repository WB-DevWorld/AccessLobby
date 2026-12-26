import type { Pool, PoolClient } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import type { AuthenticatedSubject } from './auth.js';
import { legalLinkDefaults, legalTextIsDraft, ownLegalPage, storedLegalLinks, resolvedLegalLinks } from './legal-links.js';
import { currentOperatorRole } from './operator-role-status.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';

/**
 * LEG-003. Which version of the terms each person accepted. Nobody is asked
 * until an operator publishes a version, which needs both legal pages to be
 * hosted: the drafts in the repository can never be accepted.
 */
export const termsAcceptanceContract = 'accesslobby.terms-acceptance.v0.1' as const;
export const adminTermsVersionsContract = 'accesslobby.admin-terms-versions.v0.1' as const;
const historyLimit = 50;

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
export const termsVersionName = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$/.test(value);
const changesText = (value: unknown) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= 10 && text.length <= 500 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text) ? text : null;
};

interface VersionRow { version: string; terms_url: string; privacy_url: string; changes: string; published_by: string; published_at: Date; reference: string }
const newest = async (db: PoolClient) => (await db.query<VersionRow>(`SELECT version,terms_url,privacy_url,changes,published_by,published_at,reference
  FROM terms_versions ORDER BY published_at DESC LIMIT 1`)).rows[0];
const shown = (row: VersionRow) => ({ version: row.version, termsUrl: row.terms_url, privacyUrl: row.privacy_url, changes: row.changes,
  publishedAt: row.published_at.toISOString() });

/** A person's own answer. Only they can give it, from their own browser session. */
export class TermsAcceptanceStore extends AccountSessionsStore {
  constructor(private readonly termsPool: Pool) { super(termsPool); }

  private async transaction<T>(actor: AuthenticatedSubject, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.termsPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const result = await work(db);
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async view(db: PoolClient, personId: string, current: VersionRow | undefined) {
    const rows = (await db.query<{ version: string; accepted_at: Date; terms_url: string }>(`SELECT a.version,a.accepted_at,v.terms_url FROM person_terms_acceptances a
      JOIN terms_versions v ON v.version=a.version WHERE a.person_id=$1 ORDER BY v.published_at DESC LIMIT $2`, [personId, historyLimit])).rows;
    return { contract: termsAcceptanceContract, current: current ? shown(current) : null,
      acceptedAt: rows.find(row => row.version === current?.version)?.accepted_at.toISOString() ?? null,
      accepted: rows.map(row => ({ version: row.version, termsUrl: row.terms_url, acceptedAt: row.accepted_at.toISOString() })) };
  }

  async status(personId: string, actor: AuthenticatedSubject) {
    return this.transaction(actor, async db => {
      await this.person(db, personId, actor, 'share');
      return this.view(db, personId, await newest(db));
    });
  }

  /** Body `{ "version": "<the version shown>", "accept": true }`. An older version is refused, never recorded as the new one. */
  async accept(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!exactly(input, ['version', 'accept']) || input.accept !== true || !termsVersionName(input.version)) return fail(400, 'invalid_terms_acceptance');
    const version = input.version;
    return this.transaction(actor, async db => {
      // Publishing waits for this lock, so the version cannot change between the check and the record.
      await db.query('LOCK TABLE terms_versions IN ROW SHARE MODE');
      await this.person(db, personId, actor, 'update');
      const current = await newest(db);
      if (!current) return fail(404, 'terms_version_not_found');
      if (current.version !== version) return fail(409, 'terms_version_changed');
      const added = await db.query('INSERT INTO person_terms_acceptances(person_id,version) VALUES($1,$2) ON CONFLICT DO NOTHING', [personId, version]);
      return { ...await this.view(db, personId, current), changed: added.rowCount === 1 };
    });
  }
}

/** The operator's side: publish a version, and see how many people accepted each. */
export class TermsVersionsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  private async envelope(db: PoolClient, canManage: boolean) {
    const rows = (await db.query<VersionRow & { people: number }>(`SELECT v.version,v.terms_url,v.privacy_url,v.changes,v.published_by,v.published_at,v.reference,
        (SELECT count(*)::int FROM person_terms_acceptances a WHERE a.version=v.version) AS people
      FROM terms_versions v ORDER BY v.published_at DESC LIMIT $1`, [historyLimit])).rows;
    return { contract: adminTermsVersionsContract, canManage, pagesReady: await hostedPages(db) !== null,
      versions: rows.map(row => ({ ...shown(row), publishedBy: row.published_by, reference: row.reference, people: row.people })) };
  }

  async list(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const role = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='application_operator' AND ${currentOperatorRole()}`, [actor]);
      return this.envelope(db, role.rowCount === 1);
    }, auth);
  }

  /** Body `{ "version", "changes", "previous", "reference" }`; `previous` is the newest version the operator saw, or null. */
  async publish(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'activate');
    if (!exactly(input, ['version', 'changes', 'previous', 'reference']) || !termsVersionName(input.version) ||
        !(input.previous === null || termsVersionName(input.previous)) || !validOperatorReference(input.reference)) return fail(400, 'invalid_terms_version');
    const changes = changesText(input.changes);
    if (!changes) return fail(400, 'invalid_terms_version');
    const { version, previous, reference } = input;
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Holds off both a second publication and any acceptance until this one is saved. Links cannot change meanwhile.
      await db.query('LOCK TABLE platform_legal_links IN SHARE MODE');
      await db.query('LOCK TABLE terms_versions IN EXCLUSIVE MODE');
      const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
      const role = await db.query(`SELECT person_id FROM platform_operator_roles WHERE person_id=$1 AND role='application_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (person.rows[0]?.status !== 'active' || !role.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const current = await newest(db);
      const repeated = current?.version === version && current.changes === changes && current.reference === reference && current.published_by === actor.toLowerCase();
      if (!repeated) {
        if ((current?.version ?? null) !== previous) return fail(409, 'stale_terms_version');
        if ((await db.query('SELECT 1 FROM terms_versions WHERE version=$1', [version])).rowCount) return fail(409, 'terms_version_exists');
        const pages = await hostedPages(db);
        if (!pages) return fail(409, 'legal_pages_not_hosted');
        await db.query('INSERT INTO terms_versions(version,terms_url,privacy_url,changes,published_by,reference) VALUES($1,$2,$3,$4,$5,$6)',
          [version, pages.terms, pages.privacy, changes, actor, reference]);
        await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
          VALUES($1,'platform.terms_version_published','terms_version',$2,$3)`, [actor, version, reference]);
      }
      const result = await this.envelope(db, true);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { ...result, changed: !repeated };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}

/** Both pages, when neither is a draft. A page on our own website counts once its text is no longer a draft (LEG-004). */
async function hostedPages(db: PoolClient): Promise<{ terms: string; privacy: string } | null> {
  const links = resolvedLegalLinks(await storedLegalLinks(db));
  const hosted = (['terms', 'privacy'] as const).every(name => {
    const own = ownLegalPage(name), url = links[name].url;
    if (own && url.split(/[?#]/)[0]!.replace(/\/$/, '').toLowerCase() === own.toLowerCase()) return !legalTextIsDraft[name];
    return links[name].source === 'configured' && !url.toLowerCase().startsWith(new URL('.', legalLinkDefaults[name].url).href.toLowerCase());
  });
  return hosted ? { terms: links.terms.url, privacy: links.privacy.url } : null;
}
