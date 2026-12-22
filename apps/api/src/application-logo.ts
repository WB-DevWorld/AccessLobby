import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import type { AuthenticatedSubject } from './auth.js';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { validId } from './organizations.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';

export const applicationLogoContract = 'accesslobby.application-logo.v0.1' as const;
export const maximumLogoBytes = 262_144;
const protectedClients = new Set(['accesslobby-web', 'accesslobby-api']);
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
interface AppRow { id: string; client_id: string; name: string; status: string; trust_class: string; administration_version: string }
interface LogoRow { png: Buffer | null; revision: string; updated_at: Date; reference: string }
const appColumns = 'id,client_id,name,status,trust_class,administration_version';
const logoColumns = 'png,revision,updated_at,reference';
const eligible = (app: AppRow) => app.status === 'active' && app.trust_class === 'first_party' && !protectedClients.has(app.client_id);

/** PNG only: no scripts, no external references. Dimensions come from the fixed first chunk. */
export function applicationLogo(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > Math.ceil(maximumLogoBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return fail(400, 'invalid_application_logo');
  }
  const png = Buffer.from(value, 'base64');
  if (png.length < 57 || png.length > maximumLogoBytes || png.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452') {
    return fail(400, 'invalid_application_logo');
  }
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (Math.min(width, height) < 64 || Math.max(width, height) > 2048 || Math.max(width, height) > 4 * Math.min(width, height)) {
    return fail(400, 'invalid_application_logo_size');
  }
  return png;
}

function version(app: AppRow, logo: LogoRow | undefined): string {
  return createHash('sha256').update(JSON.stringify([app.id, app.administration_version, logo?.revision ?? '0'])).digest('hex');
}
function envelope(app: AppRow, logo: LogoRow | undefined, canManage: boolean) {
  return { contract: applicationLogoContract, application: { id: app.id, clientId: app.client_id, name: app.name },
    logo: { png: logo?.png?.toString('base64') ?? null, version: version(app, logo),
      updatedAt: logo?.updated_at.toISOString() ?? null, reference: logo?.reference ?? null },
    canManage: canManage && eligible(app) };
}

/** Branding only. Never changes IAM clients, admission, grants or reviewed OIDC settings. */
export class ApplicationLogoStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  /** Public: sign-in pages load this before anyone is authenticated. */
  async published(clientId: string): Promise<Buffer | null> {
    if (!/^[a-z0-9_-]{1,80}$/.test(clientId) || protectedClients.has(clientId)) return null;
    const found = await this.pool.query<{ png: Buffer | null }>(`SELECT l.png FROM applications a
      JOIN application_logos l ON l.application_id=a.id
      WHERE a.client_id=$1 AND a.status='active' AND a.trust_class='first_party'`, [clientId]);
    return found.rows[0]?.png ?? null;
  }

  async get(actor: string, appId: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      if (!validId(appId)) return fail(404, 'application_not_found');
      const app = (await db.query<AppRow>(`SELECT ${appColumns} FROM applications WHERE id=$1`, [appId])).rows[0];
      if (!app) return fail(404, 'application_not_found');
      const logo = (await db.query<LogoRow>(`SELECT ${logoColumns} FROM application_logos WHERE application_id=$1`, [appId])).rows[0];
      const role = await db.query(`SELECT 1 FROM platform_operator_roles
        WHERE person_id=$1 AND role='application_operator' AND ${currentOperatorRole()}`, [actor]);
      return envelope(app, logo, !!role.rowCount);
    }, auth);
  }

  async set(actor: string, appId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'activate');
    if (!validId(appId)) return fail(404, 'application_not_found');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_application_logo');
    const body = input as Record<string, unknown>, keys = ['png', 'expectedVersion', 'reference'];
    if (Object.keys(body).length !== keys.length || Object.keys(body).some(key => !keys.includes(key)) ||
        typeof body.expectedVersion !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedVersion) ||
        !validOperatorReference(body.reference)) return fail(400, 'invalid_application_logo');
    const png = body.png === null ? null : applicationLogo(body.png);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Application first, then person and role: the order launch links use.
      const app = (await db.query<AppRow>(`SELECT ${appColumns} FROM applications WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
      const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
      const role = await db.query(`SELECT person_id FROM platform_operator_roles
        WHERE person_id=$1 AND role='application_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (person.rows[0]?.status !== 'active' || !role.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      if (!app) return fail(404, 'application_not_found');
      if (protectedClients.has(app.client_id)) return fail(403, 'protected_application');
      if (!eligible(app)) return fail(409, 'application_logo_unavailable');
      const logo = (await db.query<LogoRow>(`SELECT ${logoColumns} FROM application_logos WHERE application_id=$1`, [appId])).rows[0];
      if (version(app, logo) !== body.expectedVersion) return fail(409, 'stale_application_logo');
      const updated = (await db.query<LogoRow>(`INSERT INTO application_logos(application_id,png,revision,updated_by,reference)
        VALUES($1,$2,1,$3,$4) ON CONFLICT(application_id) DO UPDATE SET png=EXCLUDED.png,
        revision=application_logos.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp(),reference=EXCLUDED.reference
        RETURNING ${logoColumns}`, [appId, png, actor, body.reference])).rows[0]!;
      const action = png === null ? 'application.logo_removed' : 'application.logo_set';
      await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [appId, actor, action]);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'application',$3,$4)`, [actor, action, appId, body.reference]);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return envelope(app, updated, true);
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
