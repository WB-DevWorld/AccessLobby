import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { invitationEmail } from './email-invitations.js';
import { limitToOrganization } from './company-scope.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';
import type { RequestBudgets } from './request-budget.js';
import { budgetRejection, failedCredential } from './request-budget-gate.js';
import { emailInDomains, inviteStaff, staffEvent, staffImportKeyHash, staffImportLimits, validStaffKey, type StaffImportSettings } from './staff-import.js';

/**
 * SCIM-001: the part of SCIM 2.0 (RFC 7643, RFC 7644) that a company's staff
 * directory needs to add, change, stop and delete people. Users only: groups,
 * bulk and sorting are declared unsupported. Answers never say whether an
 * address has an AccessLobby account or whether its owner has joined.
 */
const urn = { user: 'urn:ietf:params:scim:schemas:core:2.0:User', list: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error', patch: 'urn:ietf:params:scim:api:messages:2.0:PatchOp' } as const;
const maxPage = 100;
export class ScimError extends Error {
  constructor(readonly status: number, readonly detail: string, readonly scimType?: string) { super(detail); }
}
const refuse = (status: number, detail: string, scimType?: string): never => { throw new ScimError(status, detail, scimType); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

interface StaffRow { id: string; user_name: string; external_id: string | null; email: string; active: boolean; invitation_id: string | null; created_at: Date; updated_at: Date }
type Change = { userName?: string; externalId?: string | null; email?: string; active?: boolean };
interface Caller { organizationId: string; keyId: string; createdBy: string; domains: string[] }

const text = (value: unknown, name: string, max: number): string => typeof value === 'string' && value.trim() && value.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(value)
  ? value.trim() : refuse(400, `${name} must be text of 1 to ${max} characters.`, 'invalidValue');
/** Some directories send "True" and "False" as text. */
function active(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  const word = typeof value === 'string' ? value.toLowerCase() : '';
  return word === 'true' ? true : word === 'false' ? false : refuse(400, 'active must be true or false.', 'invalidValue');
}
const address = (value: unknown): string => invitationEmail(value) ?? refuse(400, 'The email address is not valid.', 'invalidValue');
function emails(value: unknown): string {
  const list = (Array.isArray(value) ? value : [value]).filter(object);
  const chosen = list.find(item => item.primary === true || String(item.primary).toLowerCase() === 'true') ?? list.find(item => item.type === 'work') ?? list[0];
  return address(chosen?.value);
}

/** Attribute names are case-insensitive in SCIM. Anything not listed here is ignored and never stored. */
function readAttributes(source: Record<string, unknown>): Change {
  const change: Change = {};
  for (const [name, value] of Object.entries(source)) {
    switch (name.toLowerCase()) {
      case 'username': change.userName = text(value, 'userName', 254); break;
      case 'externalid': change.externalId = value === null || value === '' ? null : text(value, 'externalId', 255); break;
      case 'emails': if (value !== null && !(Array.isArray(value) && !value.length)) change.email = emails(value); break;
      case 'active': change.active = active(value); break;
    }
  }
  return change;
}

export function parseScimUser(body: unknown): { userName: string; externalId: string | null; email: string; active: boolean } {
  if (!object(body)) return refuse(400, 'Send one user as a JSON object.', 'invalidSyntax');
  const change = readAttributes(body);
  if (!change.userName) return refuse(400, 'userName is required.', 'invalidValue');
  const email = change.email ?? invitationEmail(change.userName);
  if (!email) return refuse(400, 'An email address is required, in emails or as userName.', 'invalidValue');
  return { userName: change.userName, externalId: change.externalId ?? null, email, active: change.active ?? true };
}

export function parseScimPatch(body: unknown): Change {
  const entry = object(body) ? Object.entries(body).find(([name]) => name.toLowerCase() === 'operations') : undefined;
  const operations = entry?.[1];
  if (!Array.isArray(operations) || !operations.length || operations.length > 50) return refuse(400, 'Operations must list 1 to 50 changes.', 'invalidSyntax');
  const change: Change = {};
  for (const operation of operations) {
    if (!object(operation) || typeof operation.op !== 'string') return refuse(400, 'Each operation needs an op.', 'invalidSyntax');
    const op = operation.op.toLowerCase(), { path, value } = operation;
    if (!['add', 'replace', 'remove'].includes(op)) return refuse(400, 'op must be add, replace or remove.', 'invalidSyntax');
    if (path === undefined || path === null || path === '') {
      if (op === 'remove') return refuse(400, 'remove needs a path.', 'noTarget');
      if (!object(value)) return refuse(400, 'Without a path, value must be an object.', 'invalidValue');
      // Some directories put paths in the keys of the object.
      for (const [name, item] of Object.entries(value)) Object.assign(change, readPath(op, name, item));
    } else if (typeof path === 'string' && path.length <= 200) Object.assign(change, readPath(op, path, value));
    else return refuse(400, 'path is not valid.', 'invalidPath');
  }
  return change;
}

function readPath(op: string, path: string, value: unknown): Change {
  const name = path.trim().toLowerCase().replace(/^urn:ietf:params:scim:schemas:core:2\.0:user:/, '');
  const isEmail = name === 'emails' || name === 'emails.value' || /^emails\[[^\]]*\](\.value)?$/.test(name);
  if (op === 'remove') {
    if (name === 'externalid') return { externalId: null };
    if (name === 'username' || name === 'active' || isEmail) return refuse(400, 'This value can be changed but not removed.', 'mutability');
    return {};
  }
  if (isEmail && name !== 'emails') return { email: address(object(value) ? value.value : value) };
  return readAttributes({ [name]: value });
}

export function parseScimFilter(value: unknown): { column: 'userName' | 'externalId' | 'id' | 'email'; value: string } | null {
  if (value === undefined || value === '') return null;
  const match = typeof value === 'string' && value.length <= 600
    ? /^\s*(userName|externalId|id|emails(?:\.value|\[[^\]]*\]\.value)?)\s+eq\s+("(?:[^"\\]|\\.)*")\s*$/i.exec(value) : null;
  let wanted: unknown;
  try { wanted = match && JSON.parse(match[2]!); } catch { /* Refused below. */ }
  if (!match || typeof wanted !== 'string') return refuse(400, 'Only one eq comparison on userName, externalId, id or emails is supported.', 'invalidFilter');
  const name = match[1]!.toLowerCase();
  return { column: name === 'username' ? 'userName' : name === 'externalid' ? 'externalId' : name === 'id' ? 'id' : 'email', value: wanted };
}

const whole = (value: unknown, fallback: number): number => {
  if (value === undefined) return fallback;
  return typeof value === 'string' && /^-?[0-9]{1,9}$/.test(value) ? Number(value) : refuse(400, 'startIndex and count must be whole numbers.', 'invalidValue');
};

export class StaffDirectory {
  constructor(private readonly pool: Pool, private readonly organizations: OrganizationStore, private readonly settings: StaffImportSettings) {}

  /** The organization a key belongs to, or null. Grants nothing by itself: each operation checks the key again under its lock. */
  async organizationOf(key: string): Promise<string | null> {
    return (await this.pool.query<{ organization_id: string }>(`SELECT k.organization_id FROM staff_import_keys k
      JOIN staff_import_settings s ON s.organization_id=k.organization_id JOIN organizations o ON o.id=k.organization_id
      WHERE k.key_hash=$1 AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp() AND s.status='on' AND o.status='active'`,
    [staffImportKeyHash(key)])).rows[0]?.organization_id ?? null;
  }

  private async run<T>(key: string, organizationId: string, write: boolean, work: (db: PoolClient, caller: Caller) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // The organization row first, like every membership writer. Ending a key or
      // turning the import off holds the same row, so neither can be overtaken.
      await db.query(`SELECT id FROM organizations WHERE id=$1 FOR ${write ? 'UPDATE' : 'SHARE'}`, [organizationId]);
      const row = (await db.query<{ id: string; created_by: string; domains: string[] }>(`SELECT k.id,k.created_by,s.domains FROM staff_import_keys k
        JOIN staff_import_settings s ON s.organization_id=k.organization_id JOIN organizations o ON o.id=k.organization_id
        WHERE k.key_hash=$1 AND k.organization_id=$2 AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp() AND s.status='on' AND o.status='active'`,
      [staffImportKeyHash(key), organizationId])).rows[0];
      if (!row) return refuse(401, 'The key is not valid.');
      await limitToOrganization(db, organizationId);
      const result = await work(db, { organizationId, keyId: row.id, createdBy: row.created_by, domains: row.domains });
      await db.query('COMMIT');
      // Once a minute is enough to show that the connection is alive.
      await this.pool.query(`UPDATE staff_import_keys SET last_used_at=clock_timestamp()
        WHERE id=$1 AND (last_used_at IS NULL OR last_used_at<clock_timestamp()-interval '1 minute')`, [row.id]).catch(() => {});
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private resource(row: StaffRow) {
    return { schemas: [urn.user], id: row.id, ...(row.external_id === null ? {} : { externalId: row.external_id }), userName: row.user_name, active: row.active,
      emails: [{ value: row.email, type: 'work', primary: true }],
      meta: { resourceType: 'User', created: row.created_at.toISOString(), lastModified: row.updated_at.toISOString(), location: `${this.settings.address}/Users/${row.id}` } };
  }

  private async find(db: PoolClient, caller: Caller, id: string): Promise<StaffRow> {
    const row = validId(id) ? (await db.query<StaffRow>('SELECT * FROM staff_import_people WHERE id=$1 AND organization_id=$2', [id, caller.organizationId])).rows[0] : undefined;
    return row ?? refuse(404, 'User not found.');
  }

  private async unusedName(db: PoolClient, caller: Caller, userName: string, except: string | null) {
    const taken = await db.query('SELECT 1 FROM staff_import_people WHERE organization_id=$1 AND lower(user_name)=lower($2) AND id IS DISTINCT FROM $3::uuid', [caller.organizationId, userName, except]);
    if (taken.rowCount) return refuse(409, 'A user with this userName already exists.', 'uniqueness');
  }

  private allowed(caller: Caller, email: string) {
    if (!emailInDomains(email, caller.domains)) return refuse(400, `The email address must use one of the company's own domains: ${caller.domains.join(', ')}.`, 'invalidValue');
  }

  /** Withdraws a waiting invitation, or ends the membership that came from it. */
  private async end(db: PoolClient, caller: Caller, row: StaffRow) {
    if (!row.invitation_id) return;
    // Another record of the same company still stands for this invitation.
    const shared = await db.query('SELECT 1 FROM staff_import_people WHERE organization_id=$1 AND invitation_id=$2 AND id<>$3 AND active', [caller.organizationId, row.invitation_id, row.id]);
    if (shared.rowCount) return;
    const invitation = (await db.query<{ status: string; answered_by: string | null }>(`SELECT status,answered_by FROM organization_email_invitations WHERE id=$1 FOR UPDATE`,
      [row.invitation_id])).rows[0]!;
    if (invitation.status === 'pending') {
      await db.query("UPDATE organization_email_invitations SET status='revoked',decided_at=clock_timestamp() WHERE id=$1", [row.invitation_id]);
      await staffEvent(db, caller.organizationId, caller.createdBy, 'invitation.revoked');
    } else if (invitation.status === 'accepted' && invitation.answered_by) {
      const other = await db.query(`SELECT 1 FROM staff_import_people s JOIN organization_email_invitations i ON i.id=s.invitation_id
        WHERE s.organization_id=$1 AND s.id<>$2 AND s.active AND i.status='accepted' AND i.answered_by=$3`, [caller.organizationId, row.id, invitation.answered_by]);
      if (!other.rowCount && await this.organizations.removeByDirectory(db, caller.organizationId, caller.createdBy, invitation.answered_by) === 'owner') {
        return refuse(409, 'This person is an owner of the organization in AccessLobby. Another owner must change their role or remove them there first.', 'mutability');
      }
    }
  }

  private async apply(db: PoolClient, caller: Caller, row: StaffRow, change: Change): Promise<StaffRow> {
    const next = { userName: change.userName ?? row.user_name, externalId: change.externalId === undefined ? row.external_id : change.externalId,
      email: change.email ?? row.email, active: change.active ?? row.active };
    if (next.userName === row.user_name && next.externalId === row.external_id && next.email === row.email && next.active === row.active) return row;
    if (next.userName !== row.user_name) await this.unusedName(db, caller, next.userName, row.id);
    if (next.email !== row.email) this.allowed(caller, next.email);
    let invitationId = row.invitation_id;
    if (row.active && !next.active) await this.end(db, caller, row);
    else if (next.active) {
      const waiting = row.active && next.email !== row.email && row.invitation_id !== null && (await db.query(
        `SELECT 1 FROM organization_email_invitations WHERE id=$1 AND status<>'accepted'`, [row.invitation_id])).rowCount === 1;
      // The address changed before the person joined: the old address must not be able to join.
      if (waiting) await this.end(db, caller, row);
      if (!row.active || waiting) { this.allowed(caller, next.email); invitationId = await inviteStaff(db, caller.organizationId, caller.createdBy, next.email); }
    }
    return (await db.query<StaffRow>(`UPDATE staff_import_people SET user_name=$2,external_id=$3,email=$4,active=$5,invitation_id=$6,updated_at=clock_timestamp(),
      stopped_at=CASE WHEN $5 THEN NULL ELSE COALESCE(stopped_at,clock_timestamp()) END WHERE id=$1 RETURNING *`,
    [row.id, next.userName, next.externalId, next.email, next.active, invitationId])).rows[0]!;
  }

  list(key: string, organizationId: string, query: Record<string, unknown>) {
    const filter = parseScimFilter(query.filter), start = Math.max(1, whole(query.startIndex, 1)), count = Math.min(maxPage, Math.max(0, whole(query.count, maxPage)));
    return this.run(key, organizationId, false, async (db, caller) => {
      const where = !filter ? 'true' : filter.column === 'userName' ? 'lower(user_name)=lower($2)' : filter.column === 'externalId' ? 'external_id=$2' :
        filter.column === 'id' ? 'id::text=lower($2)' : 'email=lower($2)';
      const values = [caller.organizationId, ...(filter ? [filter.value] : [])];
      const total = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM staff_import_people WHERE organization_id=$1 AND ${where}`, values)).rows[0]!.count;
      const rows = count && total ? (await db.query<StaffRow>(`SELECT * FROM staff_import_people WHERE organization_id=$1 AND ${where}
        ORDER BY created_at,id LIMIT ${count} OFFSET ${start - 1}`, values)).rows : [];
      return { schemas: [urn.list], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map(row => this.resource(row)) };
    });
  }

  get(key: string, organizationId: string, id: string) {
    return this.run(key, organizationId, false, async (db, caller) => this.resource(await this.find(db, caller, id)));
  }

  create(key: string, organizationId: string, body: unknown) {
    const user = parseScimUser(body);
    return this.run(key, organizationId, true, async (db, caller) => {
      await this.unusedName(db, caller, user.userName, null);
      this.allowed(caller, user.email);
      const people = (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM staff_import_people WHERE organization_id=$1', [caller.organizationId])).rows[0]!.count;
      if (people >= staffImportLimits.people) return refuse(403, `This import can hold ${staffImportLimits.people} people. Contact AccessLobby to raise the limit.`);
      const invitationId = user.active ? await inviteStaff(db, caller.organizationId, caller.createdBy, user.email) : null;
      return this.resource((await db.query<StaffRow>(`INSERT INTO staff_import_people(id,organization_id,user_name,external_id,email,active,invitation_id,stopped_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $6 THEN NULL ELSE clock_timestamp() END) RETURNING *`,
      [randomUUID(), caller.organizationId, user.userName, user.externalId, user.email, user.active, invitationId])).rows[0]!);
    });
  }

  replace(key: string, organizationId: string, id: string, body: unknown) {
    const user = parseScimUser(body);
    return this.run(key, organizationId, true, async (db, caller) => this.resource(await this.apply(db, caller, await this.find(db, caller, id), user)));
  }

  patch(key: string, organizationId: string, id: string, body: unknown) {
    const change = parseScimPatch(body);
    return this.run(key, organizationId, true, async (db, caller) => this.resource(await this.apply(db, caller, await this.find(db, caller, id), change)));
  }

  remove(key: string, organizationId: string, id: string) {
    return this.run(key, organizationId, true, async (db, caller) => {
      const row = await this.find(db, caller, id);
      if (row.active) await this.end(db, caller, row);
      await db.query('DELETE FROM staff_import_people WHERE id=$1', [row.id]);
    });
  }
}

const attribute = (name: string, extra: object = {}) => ({ name, type: 'string', multiValued: false, required: false, caseExact: false,
  mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...extra });
function discovery(resource: string, id: string | undefined, base: string): object | null {
  const list = (items: object[]) => ({ schemas: [urn.list], totalResults: items.length, startIndex: 1, itemsPerPage: items.length, Resources: items });
  const type = { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: urn.user,
    meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/User` } };
  const schema = { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'], id: urn.user, name: 'User', description: 'A member of staff',
    attributes: [attribute('userName', { required: true, uniqueness: 'server' }), attribute('externalId', { caseExact: true }), attribute('active', { type: 'boolean' }),
      attribute('emails', { type: 'complex', multiValued: true, subAttributes: [attribute('value'), attribute('type'), attribute('primary', { type: 'boolean' })] })],
    meta: { resourceType: 'Schema', location: `${base}/Schemas/${urn.user}` } };
  const off = { supported: false };
  if (resource === 'ServiceProviderConfig' && !id) return { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'], patch: { supported: true },
    bulk: { ...off, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: maxPage }, changePassword: off, sort: off, etag: off,
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Staff import key', description: 'The key an organization owner created in AccessLobby, sent as a bearer token.' }],
    meta: { resourceType: 'ServiceProviderConfig', location: `${base}/ServiceProviderConfig` } };
  if (resource === 'ResourceTypes') return !id ? list([type]) : id === 'User' ? type : null;
  if (resource === 'Schemas') return !id ? list([schema]) : id === urn.user ? schema : null;
  return null;
}

/** The parts of the HTTP request and answer used here. */
type StaffRequest = { method: string; path: string; query?: Record<string, unknown>; body?: unknown; headers: { authorization?: string }; socket?: { remoteAddress?: string } };
type StaffResponse = { setHeader(name: string, value: string): unknown; status(code: number): StaffResponse; send(body: string): unknown; end(): unknown };

/** One entry point for /scim/v2/*, so that every answer, including a refusal, has the SCIM shape. */
export function staffImportHandler(directory: StaffDirectory | null, settings: StaffImportSettings | null, budgets: RequestBudgets) {
  return async (req: StaffRequest, res: StaffResponse): Promise<unknown> => {
    res.setHeader('cache-control', 'no-store');
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);
    const send = (status: number, body?: object) => {
      if (body === undefined) return res.status(status).end();
      res.setHeader('content-type', 'application/scim+json; charset=utf-8');
      return res.status(status).send(JSON.stringify(body));
    };
    const problem = (status: number, detail: string, scimType?: string, retryAfter?: number) => {
      if (status === 401) res.setHeader('www-authenticate', 'Bearer');
      if (retryAfter !== undefined) res.setHeader('retry-after', String(retryAfter));
      return send(status, { schemas: [urn.error], status: String(status), ...(scimType ? { scimType } : {}), detail });
    };
    if (!directory || !settings) return problem(404, 'Not found.');
    const denied = () => {
      const rejection = failedCredential(budgets, 'capability', req.socket?.remoteAddress, 401, 'The key is not valid.');
      return problem(rejection.status, rejection.status === 429 ? 'Too many requests.' : 'The key is not valid.', undefined, rejection.retryAfterSeconds);
    };
    try {
      const key = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const organizationId = validStaffKey(key) ? await directory.organizationOf(key) : null;
      if (!organizationId || !key) return denied();
      const decision = budgets.decideVerified('capability', { personId: organizationId, clientId: 'staff-import' });
      if (!decision.allowed) return problem(429, 'Too many requests.', undefined, budgetRejection(decision).retryAfterSeconds);
      const [resource, id, ...rest] = String(req.path).replace(/^\/scim\/v2\/?/, '').split('/').filter(Boolean).map(part => decodeURIComponent(part));
      if (rest.length || !resource) return problem(404, 'Not found.');
      if (resource !== 'Users') {
        const found = req.method === 'GET' ? discovery(resource, id, settings.address) : null;
        return found ? send(200, found) : problem(404, 'Not found.');
      }
      if (!id) {
        if (req.method === 'GET') return send(200, await directory.list(key, organizationId, req.query ?? {}));
        if (req.method !== 'POST') return problem(405, 'Method not allowed.');
        const created = await directory.create(key, organizationId, req.body);
        res.setHeader('location', created.meta.location);
        return send(201, created);
      }
      switch (req.method) {
        case 'GET': return send(200, await directory.get(key, organizationId, id));
        case 'PUT': return send(200, await directory.replace(key, organizationId, id, req.body));
        case 'PATCH': return send(200, await directory.patch(key, organizationId, id, req.body));
        case 'DELETE': await directory.remove(key, organizationId, id); return send(204);
        default: return problem(405, 'Method not allowed.');
      }
    } catch (error) {
      if (error instanceof ScimError) return error.status === 401 ? denied() : problem(error.status, error.detail, error.scimType);
      if (error instanceof OrganizationError && error.code === 'daily_invitation_limit') return problem(429, 'The daily invitation limit was reached. Try again later.', undefined, 3600);
      if (error instanceof OrganizationError && error.code === 'staff_key_owner_left') {
        return problem(403, 'The person who created this key can no longer invite people. An owner must create a new key. People can still be stopped with this one.');
      }
      if (error instanceof URIError) return problem(404, 'Not found.');
      console.error(JSON.stringify({ event: 'staff_import.unavailable', requestId }));
      return problem(503, 'Staff import is unavailable. Try again.', undefined, 60);
    }
  };
}
