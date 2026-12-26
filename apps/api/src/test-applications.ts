import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError, currentGrantOwnerAuthentication, exactApplicationUrl, lockApplicationOwnerClientAuthentication } from './applications.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { validId } from './organizations.js';
import { internalBase, reconcileClient, representation } from './provision-app.js';
import type { ReviewApplicationRow } from './application-reviews.js';
import { disableIamClient } from './suspend-app.js';

/**
 * TST-001: a test app that works within a minute, without a domain proof or a
 * review. It can only return to the computer it is tried on (localhost), is
 * never listed, and lets in only people its managers name. The database keeps
 * those limits (migration 090), and a test app never becomes a live one.
 */
export const testApplicationsContract = 'accesslobby.test-applications.v0.1' as const;
export const openTestLimit = 5;
export const dailyTestLimit = 10;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const loopback = (value: string) => { const url = new URL(value); return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname); };

interface TestRow { id: string; client_id: string; name: string; redirect_uri: string; logout_uri: string; status: string; created_at: Date; attempts: number }
const view = (row: TestRow) => ({ id: row.id, clientId: row.client_id, name: row.name, redirectUri: row.redirect_uri, logoutUri: row.logout_uri, createdAt: row.created_at.toISOString(),
  // "delayed" after three tries: the page then says so instead of promising a minute for ever.
  state: row.status === 'suspended' ? 'paused' as const : row.status === 'active' ? 'ready' as const : row.attempts >= 3 ? 'delayed' as const : 'preparing' as const });
const selection = `SELECT a.id,a.client_id,a.name,a.redirect_uri,a.logout_uri,a.status,t.created_at,t.attempts
  FROM test_applications t JOIN applications a ON a.id=t.application_id`;

export class TestApplicationStore {
  constructor(private readonly pool: Pool) {}

  private async work<T>(person: string, auth: AuthenticatedSubject | undefined, lock: 'SHARE' | 'UPDATE', change: (db: PoolClient) => Promise<T>,
    before?: (db: PoolClient) => Promise<void>): Promise<T> {
    if (!validId(person)) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      // The application is always locked before a person, as everywhere else.
      await before?.(db);
      const row = (await db.query<{ status: string; session_not_before: string }>(
        `SELECT status,session_not_before FROM persons WHERE id=$1 FOR ${lock}`, [person])).rows[0];
      if (!row) return fail(403, 'application_owner_unavailable');
      await currentGrantOwnerAuthentication(db, person, row, auth);
      const result = await change(db);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  list(person: string, auth?: AuthenticatedSubject) {
    return this.work(person, auth, 'SHARE', async db => ({ contract: testApplicationsContract, limit: openTestLimit,
      tests: (await db.query<TestRow>(`${selection} WHERE t.ended_at IS NULL AND ${managedApplicationPredicate('a', '$1')}
        ORDER BY t.created_at DESC,a.id LIMIT 100`, [person])).rows.map(view) }));
  }

  async create(person: string, value: unknown, auth?: AuthenticatedSubject) {
    const body = value as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !['name', 'redirectUri', 'logoutUri'].includes(key))) return fail(400, 'invalid_test_application');
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 100 || /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(name)) return fail(400, 'invalid_application_name');
    const redirectUri = exactApplicationUrl(body.redirectUri, 'web', 'callback');
    if (!loopback(redirectUri)) return fail(400, 'test_address_not_local');
    const logoutUri = exactApplicationUrl(body.logoutUri ?? new URL('/', redirectUri).href, 'web', 'logout');
    if (new URL(logoutUri).origin !== new URL(redirectUri).origin) return fail(400, 'application_origin_mismatch');
    // The person's row lock keeps both limits true when two requests arrive together.
    return this.work(person, auth, 'UPDATE', async db => {
      const count = (await db.query<{ open: number; today: number }>(`SELECT count(*) FILTER (WHERE ended_at IS NULL)::int AS open,
        count(*) FILTER (WHERE created_at>now()-interval '1 day')::int AS today FROM test_applications WHERE created_by=$1`, [person])).rows[0]!;
      if (count.open >= openTestLimit) return fail(429, 'too_many_test_applications');
      if (count.today >= dailyTestLimit) return fail(429, 'test_applications_today');
      const id = randomUUID(), clientId = `test-${randomBytes(8).toString('hex')}`;
      await db.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,platform,test_only)
        VALUES($1,$2,$3,$4,$5,$6,'hidden','grant_required',$7,'web',true)`,
      [id, clientId, `${name} (test)`, person, redirectUri, logoutUri, randomBytes(32).toString('base64url')]);
      await db.query('INSERT INTO test_applications(application_id,created_by) VALUES($1,$2)', [id, person]);
      // The maker can try it straight away; anyone else needs an entry from a manager.
      await db.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$2)", [id, person]);
      for (const action of ['application.requested', 'application.granted']) {
        await db.query('INSERT INTO application_events(application_id,actor_person_id,target_person_id,action) VALUES($1,$2,$3,$4)',
          [id, person, action === 'application.granted' ? person : null, action]);
      }
      return { contract: testApplicationsContract, test: view((await db.query<TestRow>(`${selection} WHERE a.id=$1`, [id])).rows[0]!) };
    });
  }

  /** Ends it here at once; the private worker then switches its client off. Repeating it is harmless. */
  async end(person: string, appId: string, auth?: AuthenticatedSubject) {
    if (!validId(appId)) return fail(404, 'application_not_found');
    let app: { id: string; client_id: string; owner_person_id: string; owner_organization_id: string | null; status: string } | undefined;
    return this.work(person, auth, 'SHARE', async db => {
      if (app!.status !== 'cancelled') {
        await db.query("UPDATE applications SET status='cancelled' WHERE id=$1", [appId]);
        await db.query('DELETE FROM peer_session_receipts WHERE client_id=$1', [app!.client_id]);
        await db.query('UPDATE test_applications SET ended_at=now(),attempts=0,next_attempt_at=now() WHERE application_id=$1 AND ended_at IS NULL', [appId]);
        await db.query("INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,'application.cancelled')", [appId, person]);
      }
      return { contract: testApplicationsContract, applicationId: app!.id, ended: true as const };
    }, async db => {
      app = (await db.query(`SELECT id,client_id,owner_person_id,owner_organization_id,status FROM applications WHERE id=$1 AND test_only FOR UPDATE`, [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, person)) return fail(404, 'application_not_found');
    });
  }
}

export type TestApplicationTick = { test: 'idle' } | { test: 'on' | 'off' | 'waiting'; applicationId: string };

/** The private worker's part: at most one test app per pass, retried from one minute up to an hour apart. */
export async function testApplicationsTick(config: { pool: Pool; base: string; fetcher?: typeof fetch }, token: () => Promise<string>): Promise<TestApplicationTick> {
  const { pool } = config, realm = 'accesslobby-first-party';
  // Claiming moves the next try ahead, so no lock is held while the sign-in service is called.
  const claimed = (await pool.query<{ id: string }>(`WITH due AS (SELECT application_id FROM test_applications
      WHERE in_service IS DISTINCT FROM (ended_at IS NULL) AND next_attempt_at<=clock_timestamp()
      ORDER BY next_attempt_at,application_id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE test_applications t SET attempts=t.attempts+1,next_attempt_at=clock_timestamp()+make_interval(mins => least(60,power(2,least(t.attempts,6))::int))
    FROM due WHERE t.application_id=due.application_id RETURNING t.application_id AS id`)).rows[0];
  if (!claimed) return { test: 'idle' };
  const { id } = claimed;
  const read = async () => (await pool.query<ReviewApplicationRow & { test_only: boolean; owner_active: boolean }>(
    "SELECT a.*,(p.status='active') AS owner_active FROM applications a JOIN persons p ON p.id=a.owner_person_id WHERE a.id=$1", [id])).rows[0]!;
  const off = async (access: string, clientId: string) => {
    await disableIamClient(internalBase(config.base), realm, access, clientId, config.fetcher);
    await pool.query('UPDATE test_applications SET in_service=false WHERE application_id=$1 AND ended_at IS NOT NULL', [id]);
  };
  try {
    const app = await read(), access = await token();
    if (!app.test_only || !loopback(app.redirect_uri) || !loopback(app.logout_uri)) return { test: 'waiting', applicationId: id };
    if (app.status === 'cancelled') { await off(access, app.client_id); return { test: 'off', applicationId: id }; }
    if (app.status !== 'requested' || !app.owner_active) return { test: 'waiting', applicationId: id };
    await reconcileClient(internalBase(config.base), realm, access, representation(app), config.fetcher);
    const db = await pool.connect();
    let on = false;
    try {
      await db.query('BEGIN');
      // It may have been ended meanwhile: then nothing here switches it on.
      // An active app needs a check time. The host stays empty, so nothing takes it for proof of a domain.
      on = !!(await db.query(`UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),review_reference='test-app'
        WHERE id=$1 AND test_only AND status='requested'`, [id])).rowCount;
      if (on) {
        await db.query('UPDATE test_applications SET in_service=true WHERE application_id=$1', [id]);
        await db.query("INSERT INTO application_events(application_id,action) VALUES($1,'application.activated')", [id]);
      }
      await db.query('COMMIT');
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
    if (!on) await off(access, app.client_id);
    return { test: on ? 'on' : 'off', applicationId: id };
  } catch { return { test: 'waiting', applicationId: id }; }
}
