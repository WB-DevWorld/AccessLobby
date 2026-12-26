import { createHash } from 'node:crypto';
import { currentOperatorRole } from './operator-role-status.js';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';

export const legalLinksContract = 'accesslobby.legal-links.v0.1' as const;
export const adminLegalLinksContract = 'accesslobby.admin-legal-links.v0.1' as const;
export const legalDocuments = ['privacy', 'terms'] as const;
export type LegalDocument = typeof legalDocuments[number];

/** Whether the text in docs/legal is still a draft. A test compares this with
 * the files, so it changes in the same pull request as the reviewed text. */
export const legalTextIsDraft: Record<LegalDocument, boolean> = { privacy: true, terms: true };

/** The website shows the text of docs/legal at these addresses (LEG-004). */
export function ownLegalPage(document: LegalDocument, webBaseUrl = process.env.WEB_BASE_URL): string | null {
  try { return legalLinkUrl(new URL(`/legal/${document}`, webBaseUrl).href); } catch { return null; }
}

/** Without a public website address, readers use the same text in the repository. */
export const legalLinkDefaults: Record<LegalDocument, { url: string; anchorText: string }> = {
  privacy: { url: 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/legal/privacy-notice.md', anchorText: 'Privacy notice' },
  terms: { url: 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/legal/terms-of-service.md', anchorText: 'Terms of service' },
};

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Public HTTPS pages only: no credentials, private names, IP literals or
 * whitespace/control characters, and the value must already be canonical. */
export function legalLinkUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 12 || value.length > 2048 || /[\x00-\x20\x7f-\x9f<>"'`\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.href !== value || /^https:\/\/[^/?#]*@/.test(value) || url.port ||
        !host.includes('.') || host.endsWith('.') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[') ||
        /(?:^|\.)(?:localhost|local|internal|lan|home|test|example|invalid)$/.test(host)) return null;
    return url.href;
  } catch { return null; }
}

export const supportContactDefaultText = 'Contact support';

/** The support contact: a public HTTPS page, or a mailto: link to one plain
 * address (no query, so nothing can prefill a message or add recipients). */
export function supportContactUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('mailto:')) return legalLinkUrl(value);
  return value.length >= 12 && value.length <= 254 &&
    /^mailto:[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/.test(value) &&
    !/@(?:[^@]*\.)?(?:localhost|local|internal|lan|home|test|example|invalid)$/i.test(value) ? value : null;
}

/** Short visible link text; never markup. */
export function legalAnchorText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 2 || value.length > 80 || value !== value.trim() ||
      /[\x00-\x1f\x7f-\x9f<>]/.test(value) || /\s{2,}/.test(value)) return null;
  return value;
}

type StoredDocument = LegalDocument | 'support';
const storedDocuments: readonly StoredDocument[] = [...legalDocuments, 'support'];
interface LinkRow { document: StoredDocument; url: string | null; anchor_text: string | null; revision: string;
  updated_by: string; updated_at: Date; reference: string }
type Stored = Partial<Record<StoredDocument, LinkRow>>;

export async function storedLegalLinks(db: Pool | PoolClient): Promise<Stored> {
  const rows = (await db.query<LinkRow>(`SELECT document,url,anchor_text,revision::text AS revision,updated_by,updated_at,reference
    FROM platform_legal_links ORDER BY document`)).rows;
  return Object.fromEntries(rows.filter(row => storedDocuments.includes(row.document)).map(row => [row.document, row]));
}

function version(rows: Stored): string {
  return createHash('sha256').update(JSON.stringify(storedDocuments.map(document => {
    const row = rows[document];
    return [document, row?.revision ?? '0', row?.url ?? null, row?.anchor_text ?? null];
  }))).digest('hex');
}

/** Corrupt stored values never become links; the default is used instead. */
export function resolvedLegalLinks(rows: Stored) {
  const resolve = (document: LegalDocument) => {
    const url = legalLinkUrl(rows[document]?.url), anchorText = legalAnchorText(rows[document]?.anchor_text);
    return { url: url ?? ownLegalPage(document) ?? legalLinkDefaults[document].url, anchorText: anchorText ?? legalLinkDefaults[document].anchorText,
      source: url ? 'configured' as const : 'default' as const };
  };
  // No default: until an operator sets one, pages say where else to get help.
  const supportUrl = supportContactUrl(rows.support?.url);
  const support = supportUrl ? { url: supportUrl, anchorText: legalAnchorText(rows.support?.anchor_text) ?? supportContactDefaultText,
    source: 'configured' as const } : null;
  return { contract: legalLinksContract, privacy: resolve('privacy'), terms: resolve('terms'), support };
}

function adminEnvelope(rows: Stored, canManage: boolean) {
  const document = (name: StoredDocument) => {
    const row = rows[name];
    const validUrl = name === 'support' ? supportContactUrl : legalLinkUrl;
    return { url: row?.url ?? null, anchorText: row?.anchor_text ?? null,
      needsReview: Boolean(row && ((row.url !== null && !validUrl(row.url)) || (row.anchor_text !== null && !legalAnchorText(row.anchor_text)))),
      updatedAt: row?.updated_at.toISOString() ?? null, updatedBy: row?.updated_by ?? null, reference: row?.reference ?? null };
  };
  return { contract: adminLegalLinksContract, documents: { privacy: document('privacy'), terms: document('terms'), support: document('support') },
    defaults: legalLinkDefaults, effective: resolvedLegalLinks(rows), version: version(rows), canManage };
}

type Requested = Partial<Record<StoredDocument, { url: string | null; anchorText: string | null }>>;
function parseUpdate(input: unknown): { requested: Requested; expectedVersion: string; reference: string } {
  const invalid = () => fail(400, 'invalid_legal_links');
  if (!record(input)) return invalid();
  // `support` is optional so an earlier web release that sends only the two
  // legal documents keeps working and leaves the support contact unchanged.
  const keys = ['privacy', 'terms', 'expectedVersion', 'reference'];
  const present = Object.keys(input);
  if (present.length !== keys.length + ('support' in input ? 1 : 0) ||
      present.some(key => !keys.includes(key) && key !== 'support')) return invalid();
  if (typeof input.expectedVersion !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedVersion) || !validOperatorReference(input.reference)) return invalid();
  const requested = {} as Requested;
  for (const document of storedDocuments) {
    if (document === 'support' && !('support' in input)) continue;
    const value = input[document];
    if (!record(value) || Object.keys(value).length !== 2 || !('url' in value) || !('anchorText' in value)) return invalid();
    const url = value.url === null ? null : document === 'support' ? supportContactUrl(value.url) : legalLinkUrl(value.url);
    if (value.url !== null && url === null) return fail(400, document === 'support' ? 'invalid_support_contact' : 'invalid_legal_link_url');
    const anchorText = value.anchorText === null ? null : legalAnchorText(value.anchorText);
    if (value.anchorText !== null && anchorText === null) return fail(400, 'invalid_legal_link_text');
    requested[document] = { url, anchorText };
  }
  return { requested, expectedVersion: input.expectedVersion, reference: input.reference as string };
}

/** Platform-wide legal page links. Reading is public; changing requires a
 * current application operator and is audited in operator history. */
export class LegalLinksStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async public() { return resolvedLegalLinks(await storedLegalLinks(this.pool)); }

  async detail(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const roles = (await db.query<{ role: string }>(`SELECT role FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()}`, [actor])).rows.map(row => row.role);
      return adminEnvelope(await storedLegalLinks(db), roles.includes('application_operator'));
    }, auth);
  }

  async update(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'activate');
    const { requested, expectedVersion, reference } = parseUpdate(input);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Rows may not exist yet, so serialize writers on the table itself before
      // the actor and grant locks; readers are not blocked.
      await db.query('LOCK TABLE platform_legal_links IN SHARE ROW EXCLUSIVE MODE');
      await this.lockAuthority(db, actor);
      await currentOperatorAuthentication(db, actor, auth);
      const current = await storedLegalLinks(db);
      const same = (document: StoredDocument) => !requested[document] || ((current[document]?.url ?? null) === requested[document].url &&
        (current[document]?.anchor_text ?? null) === requested[document].anchorText);
      if (storedDocuments.every(same)) {
        // An exact retry, or a request matching the current values, changes nothing.
        await currentOperatorAuthentication(db, actor, auth);
        await db.query('COMMIT');
        return { ...adminEnvelope(current, true), changed: false };
      }
      if (version(current) !== expectedVersion) return fail(409, 'stale_legal_links');
      for (const document of storedDocuments) {
        if (same(document)) continue;
        const { url, anchorText } = requested[document]!;
        await db.query(`INSERT INTO platform_legal_links(document,url,anchor_text,revision,updated_by,reference)
          VALUES($1,$2,$3,1,$4,$5) ON CONFLICT(document) DO UPDATE SET url=EXCLUDED.url,anchor_text=EXCLUDED.anchor_text,
          revision=platform_legal_links.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp(),reference=EXCLUDED.reference`,
        [document, url, anchorText, actor, reference]);
        const action = url === null && anchorText === null ? 'platform.legal_link_reset' : 'platform.legal_link_set';
        await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
          VALUES($1,$2,'legal_link',$3,$4)`, [actor, action, document, reference]);
      }
      const updated = await storedLegalLinks(db);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { ...adminEnvelope(updated, true), changed: true };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  private async lockAuthority(db: PoolClient, actor: string) {
    const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
    if (person.rows[0]?.status !== 'active') return fail(403, 'operator_access_denied');
    const role = await db.query(`SELECT person_id FROM platform_operator_roles
      WHERE person_id=$1 AND role='application_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
    if (!role.rowCount) return fail(403, 'operator_access_denied');
  }
}
