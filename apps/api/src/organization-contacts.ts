import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { invitationEmail } from './email-invitations.js';
import { parseInviterName } from './inviter-name.js';
import { OrganizationError, type OrganizationStore } from './organizations.js';

/** ORG-002: an organization's billing, technical and security contacts. */
export const organizationContactsContract = 'accesslobby.organization-contacts.v0.1' as const;
export const organizationContactKinds = ['billing', 'technical', 'security'] as const;
export type OrganizationContactKind = typeof organizationContactKinds[number];
type ContactValue = { name: string | null; email: string };
export type OrganizationContact = ContactValue & { kind: OrganizationContactKind; updatedAt: string };

const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isKind = (value: unknown): value is OrganizationContactKind => (organizationContactKinds as readonly unknown[]).includes(value);

function contact(value: unknown): ContactValue | null {
  if (value === null) return null;
  if (!plain(value) || Object.keys(value).some(key => key !== 'name' && key !== 'email')) return fail(400, 'invalid_organization_contact');
  const email = invitationEmail(value.email);
  if (!email) return fail(400, 'invalid_organization_contact');
  // The same plain-text rule as an inviter's name: no link, address or phone number.
  try { return { name: parseInviterName(value.name), email }; } catch { return fail(400, 'invalid_organization_contact'); }
}

/** The kinds that are set, in a fixed order. Callers decide who may read them. */
export async function readOrganizationContacts(db: PoolClient, organizationId: string): Promise<OrganizationContact[]> {
  const rows = (await db.query<ContactValue & { kind: OrganizationContactKind; updated_at: Date }>(
    'SELECT kind,name,email,updated_at FROM organization_contacts WHERE organization_id=$1 ORDER BY kind', [organizationId])).rows;
  return rows.map(row => ({ kind: row.kind, name: row.name, email: row.email, updatedAt: row.updated_at.toISOString() }));
}

export class OrganizationContactsStore {
  constructor(private readonly organizations: OrganizationStore) {}

  /** Body `{ "contact": {name, email} | null, "expected": {name, email} | null }`:
   * null removes it, and `expected` is what the page showed. A change made
   * from an older view is refused unless the record already holds the answer. */
  async set(actor: string, orgId: string, kind: unknown, input: unknown, auth?: AuthenticatedSubject) {
    if (!isKind(kind)) return fail(404, 'organization_contact_not_found');
    if (!plain(input) || Object.keys(input).length !== 2 || input.contact === undefined || input.expected === undefined) return fail(400, 'invalid_organization_contact');
    const next = contact(input.contact), expected = contact(input.expected);
    const same = (a: ContactValue | null, b: ContactValue | null) => a?.email === b?.email && (a?.name ?? null) === (b?.name ?? null);
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, _role, event) => {
      const current = (await db.query<ContactValue>('SELECT name,email FROM organization_contacts WHERE organization_id=$1 AND kind=$2', [orgId, kind])).rows[0] ?? null;
      const changed = !same(current, next);
      if (changed && !same(current, expected)) return fail(409, 'stale_organization_contact');
      if (changed && next) {
        await db.query(`INSERT INTO organization_contacts(organization_id,kind,name,email,updated_by) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(organization_id,kind) DO UPDATE SET name=EXCLUDED.name,email=EXCLUDED.email,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
        [orgId, kind, next.name, next.email, actor]);
      } else if (changed) await db.query('DELETE FROM organization_contacts WHERE organization_id=$1 AND kind=$2', [orgId, kind]);
      if (changed) await event('organization.contact_changed');
      return { contract: organizationContactsContract, organizationId: orgId.toLowerCase(), kind, contact: next, changed };
    });
  }
}
