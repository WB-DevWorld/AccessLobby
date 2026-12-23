import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { protectedApplicationClients, publicApplicationCondition } from './application-directory.js';
import { ApplicationError, wellFormed } from './applications.js';

/** DIR-002: the longer text on a listed app's public page, who wrote it, and
 * the queue of apps waiting for the private AI writer. */
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
export const longDescriptionLimits = { min: 40, max: 4000 } as const;

/** Plain text in paragraphs. One empty line separates two paragraphs. */
export function longDescriptionText(value: unknown): string | null {
  const invalid = () => fail(400, 'invalid_long_description');
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 20000) return invalid();
  const text = value.normalize('NFC').split(/(?:\r?\n[^\S\n]*){2,}/)
    .map(paragraph => paragraph.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');
  if (text === '') return null;
  const length = [...text].length;
  if (length < longDescriptionLimits.min || length > longDescriptionLimits.max || !wellFormed(text) ||
      /[\x00-\x09\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text)) return invalid();
  return text;
}

export interface LongDescriptionRow {
  body: string | null; origin: 'ai' | 'accepted' | 'owner' | null; sources: unknown;
  version?: string; changed_at?: Date; job?: string | null;
}
type Source = { url: string; title: string };

/** Undefined while there is neither a text nor a request for one. */
export async function longDescription(db: Pick<PoolClient, 'query'>, appId: string): Promise<LongDescriptionRow | undefined> {
  return (await db.query<LongDescriptionRow>(`SELECT d.body,d.origin,d.sources,d.version::text AS version,d.changed_at,j.status AS job
    FROM (SELECT $1::uuid AS id) a LEFT JOIN application_long_descriptions d ON d.application_id=a.id
      LEFT JOIN application_description_jobs j ON j.application_id=a.id
    WHERE d.application_id IS NOT NULL OR j.application_id IS NOT NULL`, [appId])).rows[0];
}

/** What everyone may read: the text, whether AI wrote it, and the pages it rests on while it is still the AI's text. */
export function publicLongDescription(row: LongDescriptionRow) {
  return row.body === null || row.origin === null ? null
    : { text: row.body, writtenByAi: row.origin === 'ai', sources: row.origin === 'owner' ? [] : row.sources as Source[] };
}

/** What the owner reads as well. */
export function longDescriptionView(row: LongDescriptionRow | undefined, aiAvailable: boolean) {
  return { text: row?.body ?? null, origin: row?.origin ?? null, sources: (row?.sources ?? []) as Source[], version: row?.version ?? '0',
    changedAt: row?.changed_at?.toISOString() ?? null,
    // Whether the AI still has work to do here. Requests also wait while the writer is switched off, but nobody is told to expect one.
    aiAvailable, waiting: aiAvailable && !row?.origin && (row?.job === 'queued' || row?.job === 'running') };
}

export type LongDescriptionChange = { action: 'accept'; expectedVersion: string } | { action: 'save'; text: string | null; expectedVersion: string };
export function parseLongDescriptionChange(input: unknown): LongDescriptionChange {
  const invalid = () => fail(400, 'invalid_long_description_change');
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const body = input as Record<string, unknown>, keys = Object.keys(body).sort().join();
  if (typeof body.expectedVersion !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(body.expectedVersion)) return invalid();
  if (body.action === 'accept' && keys === 'action,expectedVersion') return { action: 'accept', expectedVersion: body.expectedVersion };
  if (body.action === 'save' && keys === 'action,expectedVersion,text') {
    return { action: 'save', text: longDescriptionText(body.text), expectedVersion: body.expectedVersion };
  }
  return invalid();
}

/** The caller holds the application row, and has checked that the actor manages the app. */
export async function saveOwnerLongDescription(db: PoolClient, appId: string, actor: string, change: LongDescriptionChange): Promise<boolean> {
  const row = (await db.query<{ body: string | null; origin: string; version: string; changed_by: string | null }>(
    'SELECT body,origin,version::text AS version,changed_by FROM application_long_descriptions WHERE application_id=$1', [appId])).rows[0];
  const version = row?.version ?? '0';
  const text = change.action === 'accept' ? row?.body ?? null : change.text;
  if (change.action === 'accept' && text === null) return fail(409, 'stale_long_description');
  const same = text === (row?.body ?? null);
  if (version !== change.expectedVersion) {
    // The same change sent twice is confirmed, not repeated.
    if (same && row?.changed_by === actor && BigInt(version) === BigInt(change.expectedVersion) + 1n) return false;
    return fail(409, 'stale_long_description');
  }
  if (same && row?.origin !== 'ai') return false;
  // Saving the AI's words unchanged is accepting them as they are.
  const action = same ? 'accepted' : text === null ? 'removed' : 'edited', origin = same ? 'accepted' : 'owner';
  await db.query(`INSERT INTO application_long_descriptions(application_id,body,origin,changed_by) VALUES($1,$2,$3,$4)
    ON CONFLICT(application_id) DO UPDATE SET body=EXCLUDED.body,origin=EXCLUDED.origin,changed_by=EXCLUDED.changed_by,
      sources=CASE WHEN EXCLUDED.origin='accepted' THEN application_long_descriptions.sources ELSE '[]'::jsonb END,
      version=application_long_descriptions.version+1,changed_at=clock_timestamp()`, [appId, text, origin, actor]);
  await db.query('INSERT INTO application_description_history(application_id,action,actor_person_id,body) VALUES($1,$2,$3,$4)', [appId, action, actor, text]);
  await db.query(`UPDATE application_description_jobs SET status='done',lease=NULL,lease_expires_at=NULL WHERE application_id=$1`, [appId]);
  return true;
}

/** Ask for a text once. A text the owner wrote or removed is never replaced. */
export async function queueLongDescription(db: PoolClient, appId: string): Promise<void> {
  await db.query(`INSERT INTO application_description_jobs(application_id)
    SELECT $1::uuid WHERE NOT EXISTS (SELECT 1 FROM application_long_descriptions WHERE application_id=$1::uuid)
    ON CONFLICT(application_id) DO NOTHING`, [appId]);
}

export interface DescriptionLease { appId: string; lease: string; name: string; description: string; website: string }
export interface WrittenDescription { body: string; model: string; sources: Source[]; evidence: unknown }
const leaseMinutes = 20;

export class DescriptionQueue {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try { await db.query('BEGIN'); const result = await work(db); await db.query('COMMIT'); return result; }
    catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** Attempts in the last day, whatever became of them: this is what costs money. */
  async startedToday(): Promise<number> {
    return Number((await this.pool.query<{ count: string }>(`SELECT count(*) FROM application_description_history
      WHERE action='started' AND occurred_at > now() - interval '1 day'`)).rows[0]!.count);
  }

  /** Takes one app that is public now. Others stay in the queue until they are. */
  async claim(): Promise<DescriptionLease | null> {
    return this.transaction(async db => {
      // A writer that stopped during its last attempt leaves nothing to take over.
      await db.query(`WITH ended AS (UPDATE application_description_jobs SET status='failed',lease=NULL,lease_expires_at=NULL
          WHERE status='running' AND attempts>=3 AND lease_expires_at<=clock_timestamp() RETURNING application_id)
        INSERT INTO application_description_history(application_id,action,detail) SELECT application_id,'failed','interrupted' FROM ended`);
      const row = (await db.query<{ id: string; name: string; description: string; redirect_uri: string }>(`SELECT a.id,a.name,e.description,a.redirect_uri
        FROM application_description_jobs j JOIN application_directory_entries e ON e.application_id=j.application_id
          JOIN applications a ON a.id=j.application_id
        WHERE j.attempts<3 AND ((j.status='queued' AND j.not_before<=clock_timestamp()) OR (j.status='running' AND j.lease_expires_at<=clock_timestamp()))
          AND NOT EXISTS (SELECT 1 FROM application_long_descriptions d WHERE d.application_id=j.application_id)
          AND ${publicApplicationCondition('$1')}
        ORDER BY j.not_before,j.application_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`, [protectedApplicationClients])).rows[0];
      if (!row) return null;
      const lease = randomUUID();
      await db.query(`UPDATE application_description_jobs SET status='running',attempts=attempts+1,lease=$2,
        lease_expires_at=clock_timestamp()+make_interval(mins=>$3) WHERE application_id=$1`, [row.id, lease, leaseMinutes]);
      await db.query("INSERT INTO application_description_history(application_id,action) VALUES($1,'started')", [row.id]);
      return { appId: row.id, lease, name: row.name, description: row.description, website: new URL(row.redirect_uri).origin + '/' };
    });
  }

  /** Keeps the app for this writer while a long answer is on its way, so nobody
   * pays for the same text twice. False once the owner has written their own. */
  async renew(lease: DescriptionLease): Promise<boolean> {
    return (await this.pool.query(`UPDATE application_description_jobs SET lease_expires_at=clock_timestamp()+make_interval(mins=>$3)
      WHERE application_id=$1 AND lease=$2 AND status='running'`, [lease.appId, lease.lease, leaseMinutes])).rowCount === 1;
  }

  /** Publishes the AI's text, unless the app stopped being public or the owner wrote something meanwhile. */
  async finish(lease: DescriptionLease, written: WrittenDescription): Promise<boolean> {
    const body = longDescriptionText(written.body);
    if (body === null) return fail(400, 'invalid_long_description');
    return this.transaction(async db => {
      // Application first, then the rest: the order an owner's change uses.
      const app = (await db.query(`SELECT a.id FROM applications a JOIN application_directory_entries e ON e.application_id=a.id
        WHERE a.id=$2 AND ${publicApplicationCondition('$1')} FOR UPDATE OF a`, [protectedApplicationClients, lease.appId])).rowCount === 1;
      const job = (await db.query("SELECT 1 FROM application_description_jobs WHERE application_id=$1 AND lease=$2 AND status='running' FOR UPDATE",
        [lease.appId, lease.lease])).rowCount === 1;
      if (!job) return false;
      if (!app) {
        // Not public now: wait for the owner to list it again, without spending an attempt.
        await db.query(`UPDATE application_description_jobs SET status='queued',lease=NULL,lease_expires_at=NULL,attempts=attempts-1 WHERE application_id=$1`, [lease.appId]);
        return false;
      }
      const saved = (await db.query(`INSERT INTO application_long_descriptions(application_id,body,origin,sources) VALUES($1,$2,'ai',$3)
        ON CONFLICT(application_id) DO NOTHING`, [lease.appId, body, JSON.stringify(written.sources)])).rowCount === 1;
      if (saved) await db.query(`INSERT INTO application_description_history(application_id,action,model,body,evidence) VALUES($1,'written_by_ai',$2,$3,$4)`,
        [lease.appId, written.model, body, JSON.stringify(written.evidence)]);
      await db.query("UPDATE application_description_jobs SET status='done',lease=NULL,lease_expires_at=NULL WHERE application_id=$1", [lease.appId]);
      return saved;
    });
  }

  /** 'provider' means the AI service, not this app, was the problem: it spends none of the app's three attempts. */
  async fail(lease: DescriptionLease, reason: string, next: 'stop' | 'retry' | 'provider'): Promise<void> {
    await this.transaction(async db => {
      const job = await db.query(`UPDATE application_description_jobs SET status=CASE WHEN $3='provider' OR ($3='retry' AND attempts<3) THEN 'queued' ELSE 'failed' END,
        attempts=CASE WHEN $3='provider' THEN attempts-1 ELSE attempts END,
        lease=NULL,lease_expires_at=NULL,not_before=clock_timestamp()+interval '6 hours' WHERE application_id=$1 AND lease=$2 AND status='running'`,
      [lease.appId, lease.lease, next]);
      if (job.rowCount) await db.query("INSERT INTO application_description_history(application_id,action,detail) VALUES($1,'failed',$2)", [lease.appId, reason]);
    });
  }
}
