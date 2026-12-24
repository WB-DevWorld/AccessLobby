import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { protectedApplicationClients, publicApplicationCondition } from './application-directory.js';
import { allowedPictures, pictureView, picturesBlocked, readPictureFile, readPictures, type PictureFile } from './application-pictures.js';
import { ApplicationError } from './applications.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, signupRoles, validOperatorReference, type OperatorStore } from './operators.js';
import { validId } from './organizations.js';
import { directoryOpenToEveryone } from './platform-directory.js';
import { requirePrivilegedStepUp } from './platform-roles.js';

/** DIR-005: a listed app's pictures for the public, and what an operator decides about them. */
export const applicationPicturesContract = 'accesslobby.application-pictures.v0.1' as const;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

export class ApplicationPictureStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  /** Under the same conditions as the app's page. Every other ID, real or not, is the same 404. */
  async published(pictureId: unknown, signedIn = false): Promise<PictureFile> {
    if (!signedIn && !await directoryOpenToEveryone(this.pool)) return fail(403, 'directory_sign_in_required');
    const file = validId(pictureId) && (await this.pool.query<PictureFile>(`SELECT p.content_type AS type,p.image FROM application_pictures p
      JOIN applications a ON a.id=p.application_id JOIN application_directory_entries e ON e.application_id=a.id
      WHERE p.id=$2 AND ${allowedPictures} AND ${publicApplicationCondition('$1')}`, [protectedApplicationClients, pictureId])).rows[0];
    return file || fail(404, 'application_picture_not_found');
  }

  private async state(db: PoolClient, appId: string, canChange: boolean) {
    const app = (await db.query<{ id: string; name: string }>('SELECT id,name FROM applications WHERE id=$1', [appId])).rows[0];
    if (!app) throw new OperatorError(404, 'application_not_found');
    return { contract: applicationPicturesContract, application: { id: app.id, name: app.name }, blocked: await picturesBlocked(db, appId),
      pictures: (await readPictures(db, appId)).map(pictureView), canChange };
  }
  private async mayDecide(db: PoolClient, actor: string, lock = '') {
    return !!(await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} AND role=ANY($2::text[])${lock}`, [actor, signupRoles])).rowCount;
  }

  async inspect(actor: string, appId: unknown, auth?: AuthenticatedSubject) {
    if (!validId(appId)) throw new OperatorError(404, 'application_not_found');
    return this.operators.read(actor, async db => this.state(db, appId, await this.mayDecide(db, actor)), auth);
  }
  async inspectFile(actor: string, appId: unknown, pictureId: unknown, auth?: AuthenticatedSubject) {
    if (!validId(appId)) throw new OperatorError(404, 'application_not_found');
    return this.operators.read(actor, db => readPictureFile(db, appId, pictureId), auth);
  }

  /** Takes an app's pictures down and refuses new ones, or allows them again. Asking for what is already so changes nothing. */
  async decide(actor: string, appId: unknown, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    const refuse = (status: number, code: string): never => { throw new OperatorError(status, code); };
    if (!validId(actor)) return refuse(403, 'operator_access_denied');
    if (!validId(appId)) return refuse(404, 'application_not_found');
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    if (Object.keys(body).sort().join() !== 'blocked,reference' || typeof body.blocked !== 'boolean' || !validOperatorReference(body.reference)) {
      return refuse(400, 'invalid_application_picture_decision');
    }
    const { blocked, reference } = body as { blocked: boolean; reference: string };
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Calling client, application, then person: the order other application writers use.
      await lockOperatorClientAuthentication(db, auth);
      const app = (await db.query<{ client_id: string }>('SELECT client_id FROM applications WHERE id=$1 FOR UPDATE', [appId])).rows[0];
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      if (person?.status !== 'active' || !await this.mayDecide(db, actor, ' FOR SHARE')) return refuse(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      if (!app) return refuse(404, 'application_not_found');
      if (protectedApplicationClients.includes(app.client_id)) return refuse(403, 'protected_application');
      const changed = await picturesBlocked(db, appId) !== blocked;
      if (changed) {
        await db.query(`INSERT INTO application_picture_decisions(application_id,blocked,reference,changed_by) VALUES($1,$2,$3,$4)
          ON CONFLICT(application_id) DO UPDATE SET blocked=EXCLUDED.blocked,reference=EXCLUDED.reference,changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp()`,
        [appId, blocked, reference, actor]);
        const action = blocked ? 'application.pictures_blocked' : 'application.pictures_allowed';
        await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [appId, actor, action]);
        await db.query("INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'application',$3,$4)",
          [actor, action, appId.toLowerCase(), reference]);
      }
      await currentOperatorAuthentication(db, actor, auth);
      const result = { ...await this.state(db, appId, true), changed };
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
