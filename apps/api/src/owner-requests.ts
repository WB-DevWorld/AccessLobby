import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { mergeUnderWay } from './account-merge.js';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { organizationContactKinds, type OrganizationContactKind } from './organization-contacts.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';
import { originProofPresent, proofValue } from './origin-proof.js';
import { requirePrivilegedStepUp } from './platform-roles.js';

export const ownerRequestContract = 'accesslobby.owner-request.v0.1' as const;
export const adminOwnerRequestsContract = 'accesslobby.admin-owner-requests.v0.1' as const;

/** OWN-003. The whole policy in one place, as the owner approved it on 28 December 2026. */
export const ownerRequestPolicy = Object.freeze({
  /** How long the person must have been an administrator of the company. */
  administratorDays: 30,
  /** How long the website or contact must have been in place, unchanged, before the request. */
  proofDays: 30,
  /** How long the owner and the other administrators have to object, counted from the message to the owner. */
  waitDays: 30,
  /** Different identity operators who must each approve. */
  approvals: 2,
  /** How long an earlier owner can undo it afterwards. */
  undoDays: 30,
  /** How long an unfinished step stays open. */
  openDays: 30,
  finishDays: 14,
  wrongCodes: 5,
  /** Requests one company can have in `limitDays`. */
  requestLimit: 3,
  limitDays: 90,
});
const policyView = () => ({ administratorDays: ownerRequestPolicy.administratorDays, proofDays: ownerRequestPolicy.proofDays, waitDays: ownerRequestPolicy.waitDays,
  approvals: ownerRequestPolicy.approvals, undoDays: ownerRequestPolicy.undoDays });

const pageSize = 25;
/** An owner who came back keeps seeing that a request ended for this long. */
const endedNoticeDays = 7;
const refuse = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const iso = (value: Date | null) => value?.toISOString() ?? null;
const isContact = (value: unknown): value is OrganizationContactKind => (organizationContactKinds as readonly unknown[]).includes(value);

/** A name of its own, so that a record left over from adding an app proves nothing here. */
export const ownerProofHost = (host: string) => `_accesslobby-owner.${host}`;
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const contactCode = () => Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join('');
const shownCode = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;
/** Forgives case, spaces, dashes and the letters people misread. */
const typedCode = (value: unknown) => typeof value === 'string' && value.length <= 40
  ? value.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1') : '';

export type OwnerRequestStatus = 'proof' | 'proven' | 'waiting' | 'completed' | 'undone' | 'withdrawn' | 'objected' | 'owner_active' |
  'code_refused' | 'declined' | 'expired';
interface Row { id: string; organization_id: string; asked_by: string; status: OwnerRequestStatus; proof_kind: 'website' | 'contact'; proof_target: string;
  application_id: string | null; code: string | null; wrong_codes: number; earlier_owners: string[]; requested_at: Date; expires_at: Date;
  code_sent_at: Date | null; proven_at: Date | null; notified_at: Date | null; wait_ends_at: Date | null; completed_at: Date | null; undo_until: Date | null;
  closed_at: Date | null; closed_by: string | null; reference: string | null }
const columns = ['id', 'organization_id', 'asked_by', 'status', 'proof_kind', 'proof_target', 'application_id', 'code', 'wrong_codes', 'earlier_owners',
  'requested_at', 'expires_at', 'code_sent_at', 'proven_at', 'notified_at', 'wait_ends_at', 'completed_at', 'undo_until', 'closed_at', 'closed_by', 'reference'];
const facts = (row: Row) => ({ id: row.id, status: row.status, proof: { kind: row.proof_kind, target: row.proof_target }, askedBy: row.asked_by,
  requestedAt: row.requested_at.toISOString(), expiresAt: row.expires_at.toISOString(), codeSentAt: iso(row.code_sent_at), provenAt: iso(row.proven_at),
  notifiedAt: iso(row.notified_at), waitEndsAt: iso(row.wait_ends_at), completedAt: iso(row.completed_at), undoUntil: iso(row.undo_until), closedAt: iso(row.closed_at) });

const organizationEvent = (db: PoolClient, organizationId: string, actor: string, action: string, target: string | null = null) =>
  db.query('INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action) VALUES($1,$2,$3,$4)', [organizationId, actor, target, action]);

/** Closes open requests whose time ran out, or whose owner has signed in to any connected app since. AccessLobby's own
 * website is covered by `signedIn`. Pass an organization to look at that one only. */
export async function settle(db: PoolClient | Pool, organizationId: string | null) {
  await db.query(`UPDATE organization_owner_requests r SET code=NULL,closed_at=clock_timestamp(),status=CASE WHEN s.seen THEN 'owner_active' ELSE 'expired' END
    FROM (SELECT o.id,EXISTS(SELECT 1 FROM person_application_connections c WHERE c.person_id=ANY(o.earlier_owners) AND c.last_signed_in_at>o.requested_at) AS seen
      FROM organization_owner_requests o WHERE o.closed_at IS NULL AND ($1::uuid IS NULL OR o.organization_id=$1)) s
    WHERE r.id=s.id AND r.closed_at IS NULL AND (s.seen OR r.expires_at<=clock_timestamp())`, [organizationId]);
}
const latest = async (db: PoolClient, organizationId: string, lock = '') => (await db.query<Row>(`SELECT ${columns.join(',')} FROM organization_owner_requests
  WHERE organization_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 1 ${lock}`, [organizationId])).rows[0];

/** Since when this person has been an administrator without a break: joining, or the last change of their role. */
async function administratorSince(db: PoolClient, organizationId: string, personId: string): Promise<Date | null> {
  return (await db.query<{ since: Date }>(`SELECT GREATEST(m.joined_at,(SELECT max(e.occurred_at) FROM organization_events e
      WHERE e.organization_id=m.organization_id AND e.target_person_id=m.person_id AND e.action LIKE 'membership.role.%')) AS since
    FROM organization_memberships m WHERE m.organization_id=$1 AND m.person_id=$2 AND m.status='active' AND m.role='administrator'`,
  [organizationId, personId])).rows[0]?.since ?? null;
}
const daysAgo = (days: number) => Date.now() - days * 86_400_000;

/** Addresses of the company's active apps that it proved, and has owned, long enough before now. */
async function websites(db: PoolClient, organizationId: string) {
  return (await db.query<{ id: string; name: string; host: string }>(`SELECT a.id,a.name,lower(a.origin_verified_host) AS host FROM applications a
    WHERE a.owner_organization_id=$1 AND a.status='active' AND a.origin_verified_host IS NOT NULL
      AND a.origin_verified_at<=clock_timestamp()-make_interval(days=>$2)
      AND NOT EXISTS (SELECT 1 FROM test_applications t WHERE t.application_id=a.id)
      AND NOT EXISTS (SELECT 1 FROM application_events e WHERE e.application_id=a.id AND e.action='application.transfer_accepted'
        AND e.occurred_at>clock_timestamp()-make_interval(days=>$2))
    ORDER BY lower(a.name),a.id LIMIT 50`, [organizationId, ownerRequestPolicy.proofDays])).rows;
}
/** Contacts nobody touched for long enough before `at`, and that the asker did not enter themselves. */
async function contacts(db: PoolClient, organizationId: string, asker: string, at: Date | null = null) {
  return (await db.query<{ kind: OrganizationContactKind; email: string }>(`SELECT kind,email FROM organization_contacts WHERE organization_id=$1 AND updated_by<>$2
      AND updated_at<=COALESCE($4::timestamptz,clock_timestamp())-make_interval(days=>$3) ORDER BY kind`, [organizationId, asker, ownerRequestPolicy.proofDays, at])).rows;
}

type CompanyAction = 'check_website' | 'enter_code' | 'withdraw' | 'object' | 'undo';
const companyActions: Record<CompanyAction, readonly string[]> = { check_website: ['action', 'requestId'], enter_code: ['action', 'requestId', 'code'],
  withdraw: ['action', 'requestId'], object: ['action', 'requestId'], undo: ['action', 'requestId'] };

/** The company's side: an administrator asks and proves, the others object, and an owner who comes back undoes it. */
export class OwnerRequestStore {
  constructor(private readonly pool: Pool, private readonly organizations: OrganizationStore,
    private readonly lookup?: (host: string) => Promise<string[][]>) {}

  /** What this viewer can do now. The website shows exactly these. */
  private actions(row: Row, me: string, role: 'owner' | 'administrator'): CompanyAction[] {
    if (row.status === 'completed' && row.undo_until!.getTime() > Date.now()) return role === 'owner' && row.earlier_owners.includes(me) ? ['undo'] : [];
    if (row.closed_at) return [];
    if (row.asked_by !== me) return ['object'];
    return [...(row.status !== 'proof' ? [] : row.proof_kind === 'website' ? ['check_website' as const] : ['enter_code' as const]), 'withdraw'];
  }

  private async state(db: PoolClient, organizationId: string, actor: string, role: 'owner' | 'administrator', auth?: AuthenticatedSubject) {
    const me = actor.toLowerCase(), row = await latest(db, organizationId);
    const since = role === 'administrator' ? await administratorSince(db, organizationId, me) : null;
    const early = !!since && since.getTime() > daysAgo(ownerRequestPolicy.administratorDays);
    const busy = !!row && (!row.closed_at || row.status === 'completed' && row.undo_until!.getTime() > Date.now());
    const mayAsk = !!since && !early && !busy;
    return { contract: ownerRequestContract, organizationId: organizationId.toLowerCase(), viewerRole: role, policy: policyView(), twoStepConfirmed: auth?.acr === '2',
      // Null for an owner, who has no reason to ask.
      canAskFrom: since ? new Date(since.getTime() + ownerRequestPolicy.administratorDays * 86_400_000).toISOString() : null,
      proofs: mayAsk ? { websites: (await websites(db, organizationId)).map(item => ({ applicationId: item.id, name: item.name, host: item.host })),
        contacts: (await contacts(db, organizationId, me)).map(item => item.kind) } : null,
      request: row ? { ...facts(row), askedByYou: row.asked_by === me, attemptsLeft: ownerRequestPolicy.wrongCodes - row.wrong_codes,
        // The DNS record is not a secret, but only the person who asked has a use for it.
        dns: row.status === 'proof' && row.proof_kind === 'website' && row.asked_by === me ? { host: ownerProofHost(row.proof_target), value: proofValue(row.code!) } : null,
        actions: this.actions(row, me, role) } : null };
  }

  async status(actor: string, orgId: string, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(actor, orgId, true, auth, async (db, role) => {
      await settle(db, orgId);
      return this.state(db, orgId, actor, role as 'owner' | 'administrator', auth);
    }, { whenFrozen: true });
  }

  /** Body `{ "website": applicationId }` or `{ "contact": "billing" | "technical" | "security" }`. */
  async ask(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const website = only(input, ['website']) && validId(input.website) ? input.website.toLowerCase() : null;
    const contact = only(input, ['contact']) && isContact(input.contact) ? input.contact : null;
    if (!website && !contact) return refuse(400, 'invalid_owner_request');
    if (auth?.acr !== '2') return refuse(403, 'second_step_required');
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role, event) => {
      const me = actor.toLowerCase();
      if (role === 'owner') return refuse(409, 'already_an_owner');
      const since = await administratorSince(db, orgId, me);
      if (!since || since.getTime() > daysAgo(ownerRequestPolicy.administratorDays)) return refuse(409, 'administrator_too_new');
      // MRG-001: the role may move to another account, or back, so the request waits until that is settled.
      if (await mergeUnderWay(db, me)) return refuse(409, 'account_merge_open');
      await settle(db, orgId);
      const row = await latest(db, orgId);
      if (row && (!row.closed_at || row.status === 'completed' && row.undo_until!.getTime() > Date.now())) return refuse(409, 'owner_request_open');
      const recent = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM organization_owner_requests
        WHERE organization_id=$1 AND requested_at>clock_timestamp()-make_interval(days=>$2)`, [orgId, ownerRequestPolicy.limitDays])).rows[0]!.count;
      if (recent >= ownerRequestPolicy.requestLimit) return refuse(409, 'owner_request_limit');
      const target = website ? (await websites(db, orgId)).find(item => item.id === website)?.host
        : (await contacts(db, orgId, me)).find(item => item.kind === contact)?.kind;
      if (!target) return refuse(409, 'proof_not_available');
      const owners = (await db.query<{ person_id: string }>(`SELECT person_id FROM organization_memberships
        WHERE organization_id=$1 AND role='owner' AND status='active' ORDER BY person_id`, [orgId])).rows.map(item => item.person_id);
      await db.query(`INSERT INTO organization_owner_requests(id,organization_id,asked_by,status,proof_kind,proof_target,application_id,code,earlier_owners,expires_at)
        VALUES($1,$2,$3,'proof',$4,$5,$6,$7,$8,clock_timestamp()+make_interval(days=>$9))`,
      [randomUUID(), orgId, me, website ? 'website' : 'contact', target, website, website ? randomBytes(32).toString('base64url') : contactCode(), owners, ownerRequestPolicy.openDays]);
      await event('organization.owner_requested');
      return this.state(db, orgId, actor, role, auth);
    }, { whenFrozen: true });
  }

  /** Body `{ action, requestId }`, and `code` for the code from the contact. */
  async act(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    if (!record(input) || typeof input.action !== 'string' || !Object.hasOwn(companyActions, input.action) ||
        !only(input, companyActions[input.action as CompanyAction]) || !validId(input.requestId)) return refuse(400, 'invalid_owner_request');
    const action = input.action as CompanyAction, requestId = (input.requestId as string).toLowerCase(), typed = typedCode(input.code);
    if (action === 'enter_code' && !typed) return refuse(400, 'invalid_owner_request');
    // The address answers in its own time, so nothing is locked while it does.
    const found = action === 'check_website' ? await this.lookUp(actor, orgId, requestId, auth) : false;
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role, event) => {
      const me = actor.toLowerCase();
      await settle(db, orgId);
      const row = await latest(db, orgId, 'FOR UPDATE');
      if (!row || row.id !== requestId) return refuse(404, 'owner_request_not_found');
      if (!this.actions(row, me, role).includes(action)) return refuse(409, 'owner_request_changed');
      const close = (status: OwnerRequestStatus) => db.query(`UPDATE organization_owner_requests SET status=$2,code=NULL,closed_at=clock_timestamp(),closed_by=$3 WHERE id=$1`, [row.id, status, me]);
      let accepted = true;
      if (action === 'withdraw') { await close('withdrawn'); await event('organization.owner_request_withdrawn'); }
      if (action === 'object') { await close('objected'); await event('organization.owner_request_objected'); }
      if (action === 'undo') {
        await db.query("UPDATE organization_owner_requests SET status='undone' WHERE id=$1", [row.id]);
        await event('organization.owner_change_undone');
        const back = await db.query(`UPDATE organization_memberships SET role='administrator' WHERE organization_id=$1 AND person_id=$2 AND status='active' AND role='owner'`, [orgId, row.asked_by]);
        if (back.rowCount) {
          await organizationEvent(db, orgId, me, 'membership.role.administrator', row.asked_by);
          await this.organizations.revokeIssuedInvitations(db, orgId, me, row.asked_by, ['administrator']);
        }
      }
      if (action === 'check_website') {
        // The same rules as when asking: the app may have moved or changed its address meanwhile.
        accepted = found && (await websites(db, orgId)).some(item => item.id === row.application_id && item.host === row.proof_target);
      }
      if (action === 'enter_code') {
        if (!(await contacts(db, orgId, me, row.requested_at)).some(item => item.kind === row.proof_target)) return refuse(409, 'proof_not_available');
        accepted = typed === row.code;
        if (!accepted) {
          await db.query('UPDATE organization_owner_requests SET wrong_codes=wrong_codes+1 WHERE id=$1', [row.id]);
          if (row.wrong_codes + 1 >= ownerRequestPolicy.wrongCodes) await close('code_refused');
        }
      }
      if (accepted && (action === 'check_website' || action === 'enter_code')) {
        await db.query(`UPDATE organization_owner_requests SET status='proven',code=NULL,proven_at=t.now,expires_at=t.now+make_interval(days=>$2)
          FROM (SELECT clock_timestamp() AS now) t WHERE id=$1`, [row.id, ownerRequestPolicy.openDays]);
        await event('organization.owner_request_proven');
      }
      return { ...await this.state(db, orgId, actor, action === 'undo' ? 'owner' : role, auth), action, accepted };
    }, { whenFrozen: true });
  }

  private async lookUp(actor: string, orgId: string, requestId: string, auth?: AuthenticatedSubject): Promise<boolean> {
    const asked = await this.organizations.readWorkspace(actor, orgId, true, auth, async db => {
      const row = await latest(db, orgId);
      return row?.id === requestId && row.status === 'proof' && row.proof_kind === 'website' && row.asked_by === actor.toLowerCase() ? row : null;
    }, { whenFrozen: true });
    if (!asked) return false;
    try { return await originProofPresent(ownerProofHost(asked.proof_target), asked.code!, this.lookup); }
    catch { return refuse(503, 'dns_unavailable'); }
  }

  /**
   * Called for every `/v1/me`, from AccessLobby's website and every connected app: a person who is an owner in an open
   * request has come back, so the request ends. Returns what the website should tell them, and tells the other
   * administrators of the company that somebody asked, so that they can object. One short read for everybody else.
   */
  async signedIn(personId: string): Promise<{ organizationId: string; organizationName: string; state: 'asked' | 'ended' | 'new_owner' } | null> {
    if (!validId(personId)) return null;
    const mine = await this.notice(personId);
    if (mine.some(row => row.owner && !row.closed_at)) {
      const ended = await this.pool.query<{ organization_id: string }>(`WITH ended AS (UPDATE organization_owner_requests
          SET status='owner_active',code=NULL,closed_at=clock_timestamp(),closed_by=$1 WHERE closed_at IS NULL AND earlier_owners @> ARRAY[$1::uuid] RETURNING organization_id)
        INSERT INTO organization_events(organization_id,actor_person_id,action) SELECT organization_id,$1,'organization.owner_request_ended' FROM ended RETURNING organization_id`, [personId]);
      if (ended.rowCount) return this.told(await this.notice(personId));
    }
    return this.told(mine);
  }
  private async notice(personId: string) {
    return (await this.pool.query<{ organization_id: string; name: string; status: string; closed_at: Date | null; owner: boolean }>(
      `SELECT r.organization_id,o.name,r.status,r.closed_at,r.earlier_owners @> ARRAY[$1::uuid] AS owner FROM organization_owner_requests r JOIN organizations o ON o.id=r.organization_id
        WHERE r.earlier_owners @> ARRAY[$1::uuid] AND (r.closed_at IS NULL OR r.status='completed' AND r.undo_until>clock_timestamp()
            OR r.status='owner_active' AND r.closed_at>clock_timestamp()-make_interval(days=>$2))
          OR r.closed_at IS NULL AND r.expires_at>clock_timestamp() AND r.asked_by<>$1 AND organization_takes_people(o.id) AND EXISTS (SELECT 1 FROM organization_memberships m
            WHERE m.organization_id=r.organization_id AND m.person_id=$1 AND m.status='active' AND m.role='administrator')
        ORDER BY r.status='completed' DESC,r.closed_at DESC NULLS LAST,r.requested_at DESC LIMIT 20`, [personId, endedNoticeDays])).rows;
  }
  private told(rows: Awaited<ReturnType<OwnerRequestStore['notice']>>) {
    const row = rows.find(item => item.closed_at) ?? rows.find(item => !item.owner);
    return row ? { organizationId: row.organization_id, organizationName: row.name,
      state: !row.closed_at ? 'asked' as const : row.status === 'completed' ? 'new_owner' as const : 'ended' as const } : null;
  }
}

interface QueueRow extends Row { organization_name: string; organization_status: string; asker_status: string; application_name: string | null;
  website_from_asker: boolean | null; own_company: boolean; people: number; owners: { personId: string; status: string; signInIds: string[] }[];
  approvals: { by: string; at: string; reference: string }[] }
type OperatorAction = 'code_sent' | 'notice_sent' | 'approve' | 'decline';
const operatorActions: readonly OperatorAction[] = ['code_sent', 'notice_sent', 'approve', 'decline'];

/**
 * The operators' side. The console keeps the order: proof, message to the
 * owner, wait, then two approvals. The messages are written by hand
 * (docs/runbooks/company-owner-rescue.md); nobody can shorten the wait.
 */
export class AdminOwnerRequestsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actor: string, query: unknown, auth?: AuthenticatedSubject) {
    const q = record(query) ? query : {};
    if (Object.keys(q).some(key => key !== 'status' && key !== 'after')) return fail(400, 'invalid_owner_request_query');
    const status = q.status === undefined ? 'open' : q.status;
    if ((status !== 'open' && status !== 'closed') || (q.after !== undefined && !validId(q.after))) return fail(400, 'invalid_owner_request_query');
    const open = status === 'open', after = q.after === undefined ? null : (q.after as string).toLowerCase(), me = actor.toLowerCase();
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      await settle(db, null);
      const canManage = (await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()}`, [actor])).rowCount === 1;
      const rows = (await db.query<QueueRow>(`SELECT ${columns.map(name => `r.${name}`).join(',')},o.name AS organization_name,CASE WHEN organization_takes_people(o.id) THEN 'active' ELSE o.status END AS organization_status,
          p.status AS asker_status,a.name AS application_name,
          CASE WHEN r.application_id IS NOT NULL THEN a.owner_person_id=r.asked_by OR EXISTS(SELECT 1 FROM application_change_requests c
            WHERE c.application_id=a.id AND c.requested_by=r.asked_by) END AS website_from_asker,
          EXISTS(SELECT 1 FROM organization_memberships m WHERE m.organization_id=r.organization_id AND m.person_id=$3 AND m.status='active') AS own_company,
          (SELECT count(*)::int FROM organization_memberships m WHERE m.organization_id=r.organization_id AND m.status='active') AS people,
          COALESCE((SELECT json_agg(json_build_object('personId',w.id,'status',w.status,'signInIds',ARRAY(SELECT l.subject FROM iam_subject_links l
            WHERE l.person_id=w.id ORDER BY l.created_at,l.subject)) ORDER BY w.id) FROM persons w WHERE w.id=ANY(r.earlier_owners)),'[]'::json) AS owners,
          COALESCE((SELECT json_agg(json_build_object('by',v.approved_by,'at',v.approved_at,'reference',v.reference) ORDER BY v.approved_at,v.approved_by)
            FROM organization_owner_request_approvals v WHERE v.request_id=r.id),'[]'::json) AS approvals
        FROM organization_owner_requests r JOIN organizations o ON o.id=r.organization_id JOIN persons p ON p.id=r.asked_by LEFT JOIN applications a ON a.id=r.application_id
        WHERE (r.closed_at IS NULL)=$4 AND ($1::uuid IS NULL OR (r.requested_at,r.id) ${open ? '>' : '<'} (SELECT c.requested_at,c.id FROM organization_owner_requests c WHERE c.id=$1))
        ORDER BY r.requested_at ${open ? 'ASC' : 'DESC'},r.id ${open ? 'ASC' : 'DESC'} LIMIT $2`, [after, pageSize + 1, me, open])).rows;
      const page = rows.slice(0, pageSize), requests = [];
      for (const row of page) {
        // The code and the address are for the operator who writes to the contact, and only while a code is wanted.
        const contact = open && canManage && !row.own_company && row.status === 'proof' && row.proof_kind === 'contact'
          ? (await contacts(db, row.organization_id, row.asked_by, row.requested_at)).find(item => item.kind === row.proof_target) : undefined;
        requests.push({ ...facts(row), organizationId: row.organization_id, organizationName: row.organization_name, organizationStatus: row.organization_status,
          people: row.people, askerStatus: row.asker_status, administratorSince: iso(await administratorSince(db, row.organization_id, row.asked_by)),
          website: row.application_id ? { applicationId: row.application_id, name: row.application_name!, addedByAsker: row.website_from_asker! } : null,
          contact: contact ? { email: contact.email, code: shownCode(row.code!) } : null,
          owners: row.owners.map(owner => ({ personId: owner.personId, status: owner.status, signInIds: open && canManage && !row.own_company ? owner.signInIds : [] })),
          approvals: row.approvals.map(item => ({ by: item.by, at: new Date(item.at).toISOString(), reference: item.reference })),
          approvedByYou: row.approvals.some(item => item.by === me), ownCompany: row.own_company, closedBy: row.closed_by, reference: row.reference });
      }
      return { contract: adminOwnerRequestsContract, status, canManage, policy: policyView(), requests, nextCursor: rows.length > pageSize ? page.at(-1)!.id : null };
    }, auth);
  }

  /** Body `{ action, reference }`. Everything except declining needs a second sign-in step. */
  async decide(actor: string, requestId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'people');
    if (!validId(requestId)) return fail(404, 'owner_request_not_found');
    if (!only(input, ['action', 'reference']) || !operatorActions.includes(input.action as OperatorAction) || !validOperatorReference(input.reference)) return fail(400, 'invalid_owner_decision');
    const action = input.action as OperatorAction, reference = input.reference, me = actor.toLowerCase(), id = requestId.toLowerCase();
    if (action !== 'decline') requirePrivilegedStepUp(auth);
    const organizationId = (await this.pool.query<{ organization_id: string }>('SELECT organization_id FROM organization_owner_requests WHERE id=$1', [id])).rows[0]?.organization_id;
    if (!organizationId) return fail(404, 'owner_request_not_found');
    // Kept although this decision is refused below.
    await settle(this.pool, organizationId);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Organization, then people in a fixed order, then the request: the order every organization writer uses.
      const organization = (await db.query<{ open: boolean }>('SELECT organization_takes_people(id) AS open FROM organizations WHERE id=$1 FOR UPDATE', [organizationId])).rows[0]!;
      const asker = (await db.query<{ asked_by: string }>('SELECT asked_by FROM organization_owner_requests WHERE id=$1', [id])).rows[0]!.asked_by;
      const people = (await db.query<{ id: string; status: string }>('SELECT id,status FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE', [[me, asker]])).rows;
      if (people.find(person => person.id === me)?.status !== 'active') return fail(403, 'operator_access_denied');
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [me]);
      if (!grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, me, auth);
      // Nobody decides for a company they belong to; that includes the person who asks and the owners.
      if ((await db.query("SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'", [organizationId, me])).rowCount) {
        return fail(403, 'own_company_forbidden');
      }
      const row = (await db.query<Row>(`SELECT ${columns.join(',')} FROM organization_owner_requests WHERE id=$1 FOR UPDATE`, [id])).rows[0]!;
      if (row.closed_at || row.expires_at.getTime() <= Date.now()) return fail(409, 'owner_request_closed');
      const audit = (name: string) => db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'owner_request',$3,$4)`, [me, `organization.owner_request_${name}`, row.id, reference]);
      const changed = await this.step(db, action, row, { me, reference, organizationActive: organization.open,
        askerActive: people.find(person => person.id === asker)?.status === 'active' }, audit);
      const now = (await db.query<Row>(`SELECT ${columns.join(',')} FROM organization_owner_requests WHERE id=$1`, [row.id])).rows[0]!;
      const approvals = (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM organization_owner_request_approvals WHERE request_id=$1', [row.id])).rows[0]!.count;
      await currentOperatorAuthentication(db, me, auth);
      await db.query('COMMIT');
      return { contract: adminOwnerRequestsContract, policy: policyView(), request: { ...facts(now), organizationId, approvalCount: approvals }, action, changed };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async step(db: PoolClient, action: OperatorAction, row: Row, by: { me: string; reference: string; organizationActive: boolean; askerActive: boolean },
    audit: (name: string) => Promise<unknown>): Promise<boolean> {
    if (action === 'decline') {
      await db.query(`UPDATE organization_owner_requests SET status='declined',code=NULL,closed_at=clock_timestamp(),closed_by=$2,reference=$3 WHERE id=$1`, [row.id, by.me, by.reference]);
      await audit('declined');
      return true;
    }
    if (!by.organizationActive) return fail(409, 'organization_suspended');
    if (!by.askerActive || !await administratorSince(db, row.organization_id, row.asked_by)) return fail(409, 'asker_not_administrator');
    if (action === 'code_sent') {
      if (row.status !== 'proof' || row.proof_kind !== 'contact') return fail(409, 'owner_request_step');
      if (row.code_sent_at) return false;
      if (!(await contacts(db, row.organization_id, row.asked_by, row.requested_at)).some(item => item.kind === row.proof_target)) return fail(409, 'owner_contact_changed');
      await db.query('UPDATE organization_owner_requests SET code_sent_at=clock_timestamp() WHERE id=$1', [row.id]);
      await audit('code_sent');
      return true;
    }
    if (row.status === 'proof') return fail(409, 'owner_proof_required');
    if (action === 'notice_sent') {
      if (row.status !== 'proven') return false;
      await db.query(`UPDATE organization_owner_requests SET status='waiting',notified_at=t.now,notified_by=$2,wait_ends_at=t.now+make_interval(days=>$3),
        expires_at=t.now+make_interval(days=>$4) FROM (SELECT clock_timestamp() AS now) t WHERE id=$1`,
      [row.id, by.me, ownerRequestPolicy.waitDays, ownerRequestPolicy.waitDays + ownerRequestPolicy.finishDays]);
      await audit('notice_sent');
      return true;
    }
    if (row.status === 'proven') return fail(409, 'owner_notice_required');
    if (row.wait_ends_at!.getTime() > Date.now()) return fail(409, 'owner_wait_not_over');
    const added = await db.query(`INSERT INTO organization_owner_request_approvals(request_id,approved_by,reference) VALUES($1,$2,$3)
      ON CONFLICT (request_id,approved_by) DO NOTHING`, [row.id, by.me, by.reference]);
    if (!added.rowCount) return fail(409, 'owner_second_operator_required');
    await audit('approved');
    const count = (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM organization_owner_request_approvals WHERE request_id=$1', [row.id])).rows[0]!.count;
    if (count < ownerRequestPolicy.approvals) return true;
    await db.query("UPDATE organization_memberships SET role='owner' WHERE organization_id=$1 AND person_id=$2", [row.organization_id, row.asked_by]);
    await organizationEvent(db, row.organization_id, by.me, 'membership.role.owner', row.asked_by);
    await db.query(`UPDATE organization_owner_requests SET status='completed',completed_at=t.now,closed_at=t.now,undo_until=t.now+make_interval(days=>$4),closed_by=$2,reference=$3
      FROM (SELECT clock_timestamp() AS now) t WHERE id=$1`, [row.id, by.me, by.reference, ownerRequestPolicy.undoDays]);
    await audit('completed');
    return true;
  }
}
