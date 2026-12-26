import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { validId } from './organizations.js';

export const applicationGroupsContract = 'accesslobby.application-groups.v0.1' as const;
const maximumApps = 200, maximumGroups = 50;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
/** The same owner: one organization, or one person for personal apps. Whoever registered an organization's app does not matter. */
const sameOwner = (a: string, b: string) => `${a}.owner_organization_id IS NOT DISTINCT FROM ${b}.owner_organization_id
  AND (${a}.owner_organization_id IS NOT NULL OR ${a}.owner_person_id=${b}.owner_person_id)`;

interface Owned { id: string; owner_person_id: string; owner_organization_id: string | null }
interface Row { id: string; client_id: string; name: string; status: string; visibility: string; organization_id: string | null; organization_name: string | null;
  group_id: string | null; group_name: string | null; environment: 'live' | 'test' | null }

/** DEV-006. */
export class ApplicationGroupStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(manager: string, actor: AuthenticatedSubject, work: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!validId(manager)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const result = await work(db);
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** Locks the row, then the manager's authority over it. Anything else looks like it does not exist. */
  private async managed(db: PoolClient, table: 'applications' | 'application_groups', id: unknown, manager: string, actor: AuthenticatedSubject): Promise<Owned> {
    const code = table === 'applications' ? 'application_not_found' : 'application_group_not_found';
    if (!validId(id)) return fail(404, code);
    const row = (await db.query<Owned>(`SELECT id,owner_person_id,owner_organization_id FROM ${table}
      WHERE id=$1 AND ${managedApplicationPredicate(table, '$2')} FOR UPDATE`, [id, manager])).rows[0];
    if (!row || !await lockApplicationManager(db, row, manager)) return fail(404, code);
    await authenticateApplicationOwnerRead(db, manager, actor);
    return row;
  }

  private async join(db: PoolClient, app: Owned, groupId: string, environment: unknown, manager: string) {
    if (environment !== 'live' && environment !== 'test') return fail(400, 'invalid_application_group');
    await db.query(`INSERT INTO application_group_members(application_id,group_id,environment,updated_by) VALUES($1,$2,$3,$4)
      ON CONFLICT (application_id) DO UPDATE SET group_id=EXCLUDED.group_id,environment=EXCLUDED.environment,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [app.id, groupId, environment, manager]);
    await this.event(db, app, manager);
  }

  private event = (db: PoolClient, app: Owned, manager: string) =>
    db.query("INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,'application.group_changed')", [app.id, manager]);

  /** The app, and every group its owner has, so changes to one owner's groups happen one after another. */
  private async ownedApp(db: PoolClient, id: unknown, manager: string, actor: AuthenticatedSubject) {
    const app = await this.managed(db, 'applications', id, manager, actor);
    const groups = await db.query(`SELECT 1 FROM application_groups g WHERE ${this.ownerOf(app)} ORDER BY id FOR UPDATE`, [app.owner_organization_id ?? app.owner_person_id]);
    return { app, groups: groups.rowCount! };
  }
  private ownerOf = (app: Owned) => app.owner_organization_id ? 'g.owner_organization_id=$1' : 'g.owner_organization_id IS NULL AND g.owner_person_id=$1';

  /** A group without apps means nothing, so it goes. Covers apps that left by changing owner. */
  private removeEmpty = (db: PoolClient, app: Owned) => db.query(`DELETE FROM application_groups g WHERE ${this.ownerOf(app)}
      AND NOT EXISTS (SELECT 1 FROM application_group_members m JOIN applications a ON a.id=m.application_id WHERE m.group_id=g.id AND ${sameOwner('a', 'g')})`,
  [app.owner_organization_id ?? app.owner_person_id]);

  list(manager: string, actor: AuthenticatedSubject) {
    return this.transaction(manager, actor, async db => {
      await authenticateApplicationOwnerRead(db, manager, actor);
      const { rows } = await db.query<Row>(`SELECT a.id,a.client_id,a.name,a.status,a.visibility,a.owner_organization_id AS organization_id,o.name AS organization_name,
          g.id AS group_id,g.name AS group_name,CASE WHEN g.id IS NOT NULL THEN m.environment END AS environment
        FROM applications a LEFT JOIN organizations o ON o.id=a.owner_organization_id
        LEFT JOIN application_group_members m ON m.application_id=a.id
        LEFT JOIN application_groups g ON g.id=m.group_id AND ${sameOwner('a', 'g')}
        WHERE a.status<>'cancelled' AND NOT a.test_only AND ${managedApplicationPredicate('a', '$1')}
        ORDER BY lower(g.name),g.id,m.environment,lower(a.name),a.id LIMIT ${maximumApps + 1}`, [manager]);
      const view = (row: Row) => ({ id: row.id, clientId: row.client_id, name: row.name, status: row.status, visibility: row.visibility, environment: row.environment });
      const owner = (row: Row) => row.organization_id ? { id: row.organization_id, name: row.organization_name } : null;
      const groups = new Map<string, { id: string; name: string; organization: ReturnType<typeof owner>; applications: ReturnType<typeof view>[] }>();
      const ungrouped: (ReturnType<typeof view> & { organization: ReturnType<typeof owner> })[] = [];
      for (const row of rows.slice(0, maximumApps)) {
        if (!row.group_id) { ungrouped.push({ ...view(row), organization: owner(row) }); continue; }
        const group = groups.get(row.group_id) ?? { id: row.group_id, name: row.group_name!, organization: owner(row), applications: [] };
        group.applications.push(view(row)); groups.set(row.group_id, group);
      }
      return { contract: applicationGroupsContract, groups: [...groups.values()], ungrouped, truncated: rows.length > maximumApps };
    });
  }

  private name(value: unknown): string {
    const name = typeof value === 'string' ? value.trim() : '';
    return name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name) ? fail(400, 'invalid_application_group') : name;
  }
  private body(input: unknown, keys: string): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join() !== keys) return fail(400, 'invalid_application_group');
    return input as Record<string, unknown>;
  }

  /** A group starts with one app and belongs to that app's owner. */
  async create(manager: string, actor: AuthenticatedSubject, input: unknown) {
    const body = this.body(input, 'applicationId,environment,name'), name = this.name(body.name);
    return this.transaction(manager, actor, async db => {
      const { app, groups } = await this.ownedApp(db, body.applicationId, manager, actor), id = randomUUID();
      if (groups >= maximumGroups) return fail(409, 'too_many_application_groups');
      await db.query('INSERT INTO application_groups(id,name,owner_person_id,owner_organization_id) VALUES($1,$2,$3,$4)', [id, name, app.owner_person_id, app.owner_organization_id]);
      await this.join(db, app, id, body.environment, manager);
      await this.removeEmpty(db, app);
      return { contract: applicationGroupsContract, saved: true };
    });
  }

  async rename(manager: string, groupId: string, actor: AuthenticatedSubject, input: unknown) {
    const name = this.name(this.body(input, 'name').name);
    return this.transaction(manager, actor, async db => {
      const group = await this.managed(db, 'application_groups', groupId, manager, actor);
      await db.query('UPDATE application_groups SET name=$2 WHERE id=$1', [group.id, name]);
      return { contract: applicationGroupsContract, saved: true };
    });
  }

  /** Move the app into a group, change its label, or take it out with a null group. */
  async place(manager: string, appId: string, actor: AuthenticatedSubject, input: unknown) {
    const body = this.body(input, 'environment,groupId');
    return this.transaction(manager, actor, async db => {
      const { app } = await this.ownedApp(db, appId, manager, actor);
      if (body.groupId === null) {
        if (body.environment !== null) return fail(400, 'invalid_application_group');
        const removed = await db.query('DELETE FROM application_group_members WHERE application_id=$1', [app.id]);
        if (removed.rowCount) await this.event(db, app, manager);
      } else {
        const group = await this.managed(db, 'application_groups', body.groupId, manager, actor);
        if (group.owner_organization_id !== app.owner_organization_id || (!app.owner_organization_id && group.owner_person_id !== app.owner_person_id)) {
          return fail(409, 'application_group_owner_mismatch');
        }
        await this.join(db, app, group.id, body.environment, manager);
      }
      await this.removeEmpty(db, app);
      return { contract: applicationGroupsContract, saved: true };
    });
  }
}
