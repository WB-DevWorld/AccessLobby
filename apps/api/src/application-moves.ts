import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { managersInTime } from './organization-managers.js';
import { validId } from './organizations.js';

/**
 * OWN-005. An organization's app moves to another organization or to a person.
 *
 * - An owner of the organization starts it. Where the organization has another
 *   owner, a second owner agrees too. The receiving side accepts: an owner or
 *   administrator of the receiving organization, or the receiving person, who
 *   must be a member of the organization the app leaves.
 * - Everyone who starts, agrees or accepts has signed in within 10 minutes.
 * - Once everyone has agreed, the move waits 7 days. Until then any owner of the
 *   old organization, or the person who started it, can cancel it.
 * - Only the owner changes. The client, its secret, addresses, members and
 *   sign-ins stay; the directory listing switches off (033) and services,
 *   agents and groups of the old owner stop counting for the app.
 *
 * Lock order everywhere: calling client, application, move, organizations,
 * memberships, person.
 */
export const applicationMovesContract = 'accesslobby.application-moves.v0.1' as const;
export const applicationMovePolicy = Object.freeze({
  agreementDays: 7, waitingDays: 7, recentSignInSeconds: 600, openPerDestination: 25, choices: 100,
});
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

type Status = 'agreeing' | 'waiting' | 'completed' | 'cancelled' | 'declined' | 'expired' | 'stopped';
interface MoveRow {
  id: string; application_id: string; application_name: string; client_id: string; from_organization_id: string; from_name: string;
  to_organization_id: string | null; to_name: string | null; to_person_id: string | null; requested_by: string;
  second_owner_needed: boolean; second_owner_by: string | null; accepted_by: string | null; status: Status;
  created_at: Date; expires_at: Date; completes_at: Date | null; closed_at: Date | null; to_person_name: string | null; requested_by_name: string | null;
}
const moveSelect = `SELECT m.id,m.application_id,a.name AS application_name,a.client_id,m.from_organization_id,f.name AS from_name,
  m.to_organization_id,t.name AS to_name,m.to_person_id,m.requested_by,m.second_owner_needed,m.second_owner_by,m.accepted_by,m.status,
  m.created_at,m.expires_at,m.completes_at,m.closed_at,pn.name AS to_person_name,rn.name AS requested_by_name
  FROM application_moves m JOIN applications a ON a.id=m.application_id JOIN organizations f ON f.id=m.from_organization_id
  LEFT JOIN organizations t ON t.id=m.to_organization_id
  -- NAM-001: only the name a person chose to show in that organization, never the sign-in name. The receiving
  -- person is a member of the organization the app leaves; the starter is named as they are in the receiving one.
  LEFT JOIN organization_member_names pn ON pn.organization_id=m.from_organization_id AND pn.person_id=m.to_person_id
  LEFT JOIN organization_member_names rn ON rn.organization_id=COALESCE(m.to_organization_id,m.from_organization_id) AND rn.person_id=m.requested_by`;

type Decision = 'agree' | 'accept' | 'decline' | 'cancel';
type Viewer = { owner: boolean; receiver: boolean };

function present(row: MoveRow, viewer: Viewer, actor: string) {
  const open = row.status === 'agreeing' || row.status === 'waiting';
  const secondOwnerWaiting = row.second_owner_needed && !row.second_owner_by;
  const can: Decision[] = [];
  if (open && row.status === 'agreeing' && viewer.owner && secondOwnerWaiting && row.requested_by !== actor) can.push('agree');
  if (open && row.status === 'agreeing' && viewer.receiver && !row.accepted_by) can.push('accept', 'decline');
  if (open && (viewer.owner || row.requested_by === actor)) can.push('cancel');
  return {
    id: row.id, application: { id: row.application_id, name: row.application_name, clientId: row.client_id },
    from: { organizationId: row.from_organization_id, name: row.from_name },
    to: row.to_organization_id ? { kind: 'organization' as const, organizationId: row.to_organization_id, name: row.to_name! }
      : { kind: 'person' as const, personId: row.to_person_id!, name: row.to_person_name },
    requestedBy: row.requested_by, requestedByName: row.requested_by_name, secondOwner: row.second_owner_needed ? { agreedBy: row.second_owner_by } : null,
    acceptedBy: row.accepted_by, status: row.status, createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(),
    completesAt: row.completes_at?.toISOString() ?? null, closedAt: row.closed_at?.toISOString() ?? null, youCan: can,
  };
}

function startInput(value: unknown): { organizationId: string } | { personId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(400, 'invalid_application_move');
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length !== 1) return fail(400, 'invalid_application_move');
  if (keys[0] === 'organizationId' && validId(body.organizationId)) return { organizationId: (body.organizationId as string).toLowerCase() };
  if (keys[0] === 'personId' && validId(body.personId)) return { personId: (body.personId as string).toLowerCase() };
  return fail(400, 'invalid_application_move');
}
function decisionInput(value: unknown): Decision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(400, 'invalid_move_decision');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 1 || !['agree', 'accept', 'decline', 'cancel'].includes(body.decision as string)) return fail(400, 'invalid_move_decision');
  return body.decision as Decision;
}

export class ApplicationMoveStore {
  private readonly agreementSeconds: number; private readonly waitingSeconds: number;
  /** APPLICATION_MOVES_ENABLED: off, nothing starts and nobody agrees or accepts; cancelling and declining still work. */
  readonly enabled: boolean;
  constructor(private readonly pool: Pool, options: { now?: () => number; agreementSeconds?: number; waitingSeconds?: number; enabled?: boolean } = {}) {
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? (() => Date.now());
    this.agreementSeconds = options.agreementSeconds ?? applicationMovePolicy.agreementDays * 86400;
    this.waitingSeconds = options.waitingSeconds ?? applicationMovePolicy.waitingDays * 86400;
  }
  private readonly now: () => number;

  private recent(auth?: AuthenticatedSubject) {
    if (auth === undefined) return true; // Trusted internal callers only; every route passes the browser's authentication.
    const age = Math.floor(this.now() / 1000) - (auth.authTime ?? 0);
    return Number.isSafeInteger(auth.authTime) && age >= -5 && age <= applicationMovePolicy.recentSignInSeconds;
  }

  private async transaction<T>(actor: string, auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!validId(actor)) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      const result = await work(db);
      const person = (await db.query<{ status: string; session_not_before: string }>(
        'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      if (!person) return fail(403, 'application_owner_unavailable');
      await currentGrantOwnerAuthentication(db, actor, person, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async role(db: PoolClient, organizationId: string, person: string): Promise<'owner' | 'administrator' | 'member' | null> {
    const row = (await db.query<{ role: string }>(`SELECT m.role FROM organizations o JOIN organization_memberships m ON m.organization_id=o.id
      WHERE o.id=$1 AND o.status='active' AND m.person_id=$2 AND m.status='active' FOR SHARE OF m`, [organizationId, person])).rows[0];
    return (row?.role as 'owner' | 'administrator' | 'member' | undefined) ?? null;
  }

  /** Suspended or frozen (two-owner rule) organizations take part in no move step. */
  private async active(db: PoolClient, organizationId: string) {
    return (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR SHARE', [organizationId])).rows[0]?.status === 'active';
  }

  private async ownerCount(db: PoolClient, organizationId: string) {
    return (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM organization_memberships m JOIN persons p ON p.id=m.person_id
      WHERE m.organization_id=$1 AND m.status='active' AND m.role='owner' AND p.status='active'
        -- Guests and suppliers do not count, as in the two-owner rule.
        AND NOT EXISTS (SELECT 1 FROM organization_external_participants x JOIN organization_membership_periods t ON t.id=x.term_id
          WHERE x.organization_id=m.organization_id AND t.person_id=m.person_id AND x.ended_at IS NULL)`, [organizationId])).rows[0]!.count;
  }

  /** Agreements past their deadline close as expired before anything reads or adds a move. */
  private async expire(db: PoolClient, appId: string) {
    await db.query(`UPDATE application_moves SET status='expired',closed_at=clock_timestamp()
      WHERE application_id=$1 AND status='agreeing' AND expires_at<=clock_timestamp()`, [appId]);
  }

  private async viewer(db: PoolClient, row: MoveRow, actor: string): Promise<Viewer> {
    const owner = await this.role(db, row.from_organization_id, actor) === 'owner';
    const receiver = row.to_organization_id ? ['owner', 'administrator'].includes(await this.role(db, row.to_organization_id, actor) ?? '')
      : row.to_person_id === actor;
    return { owner, receiver };
  }

  private async read(db: PoolClient, where: string, values: unknown[]) {
    return (await db.query<MoveRow>(`${moveSelect} WHERE ${where} ORDER BY m.created_at DESC,m.id`, values)).rows;
  }

  /** The app's open move and what the person may do, for anyone who manages the app or receives it. */
  async forApplication(actor: string, appId: string, auth?: AuthenticatedSubject) {
    if (!validId(appId)) return fail(404, 'application_not_found');
    const person = actor.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const app = (await db.query<{ id: string; owner_person_id: string; owner_organization_id: string | null; trust_class: string; status: string }>(
        'SELECT id,owner_person_id,owner_organization_id,trust_class,status FROM applications WHERE id=$1 FOR SHARE', [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, person)) return fail(404, 'application_not_found');
      await this.expire(db, app.id);
      const open = (await this.read(db, "m.application_id=$1 AND m.status IN ('agreeing','waiting')", [app.id]))[0];
      const last = open ? null : (await this.read(db, "m.application_id=$1 AND m.status NOT IN ('agreeing','waiting')", [app.id]))[0] ?? null;
      const role = app.owner_organization_id ? await this.role(db, app.owner_organization_id, person) : null;
      const canStart = this.enabled && !open && role === 'owner' && app.trust_class !== 'external' && app.status !== 'cancelled';
      const organizations = canStart ? (await db.query<{ id: string; name: string }>(`SELECT o.id,o.name FROM organization_memberships m
        JOIN organizations o ON o.id=m.organization_id WHERE m.person_id=$1 AND m.status='active' AND o.status='active' AND o.id<>$2
        ORDER BY lower(o.name),o.id LIMIT $3`, [person, app.owner_organization_id, applicationMovePolicy.choices])).rows : [];
      const people = canStart ? (await db.query<{ id: string; name: string | null }>(`SELECT m.person_id AS id,n.name FROM organization_memberships m
        JOIN persons p ON p.id=m.person_id AND p.status='active'
        LEFT JOIN organization_member_names n ON n.organization_id=m.organization_id AND n.person_id=m.person_id
        WHERE m.organization_id=$1 AND m.status='active' ORDER BY n.name IS NULL,lower(n.name),m.person_id LIMIT $2`,
      [app.owner_organization_id, applicationMovePolicy.choices])).rows : [];
      return {
        contract: applicationMovesContract, applicationId: app.id,
        owner: app.owner_organization_id ? { kind: 'organization' as const, organizationId: app.owner_organization_id } : { kind: 'person' as const },
        move: open ? present(open, await this.viewer(db, open, person), person) : null,
        lastMove: last ? present(last, { owner: false, receiver: false }, person) : null,
        canStart, whyNot: canStart || open ? null : !app.owner_organization_id ? 'personal_app' : app.trust_class === 'external' ? 'outside_app'
          : role !== 'owner' ? 'owners_only' : !this.enabled ? 'switched_off' : 'application_cancelled',
        recentSignIn: this.recent(auth), policy: { waitingDays: applicationMovePolicy.waitingDays, agreementDays: applicationMovePolicy.agreementDays },
        choices: { organizations, people: people.map(p => ({ personId: p.id, name: p.name })) },
      };
    });
  }

  /** An owner of the app's organization starts a move. Body: { organizationId } or { personId }. */
  async start(actor: string, appId: string, value: unknown, auth?: AuthenticatedSubject) {
    const to = startInput(value);
    if (!validId(appId)) return fail(404, 'application_not_found');
    const person = actor.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const app = (await db.query<{ id: string; owner_person_id: string; owner_organization_id: string | null; trust_class: string; status: string }>(
        'SELECT id,owner_person_id,owner_organization_id,trust_class,status FROM applications WHERE id=$1 FOR UPDATE', [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, person)) return fail(404, 'application_not_found');
      const from = app.owner_organization_id;
      if (!from) return fail(409, 'application_not_organization_owned');
      if (!await this.active(db, from)) return fail(409, 'organization_inactive');
      if (await this.role(db, from, person) !== 'owner') return fail(403, 'owners_only');
      if (!this.enabled) return fail(409, 'application_moves_off');
      // An outside app needs an organization and its sharing records name this one (077, 042).
      if (app.trust_class === 'external') return fail(409, 'outside_app_cannot_move');
      if (app.status === 'cancelled') return fail(409, 'application_move_unavailable');
      if (!this.recent(auth)) return fail(403, 'recent_sign_in_required');
      if ('organizationId' in to) {
        if (to.organizationId === from) return fail(409, 'same_owner');
        // Like OWN-002: only an organization the person belongs to, so no other one is disclosed.
        if (!await this.role(db, to.organizationId, person)) return fail(404, 'organization_not_found');
        const queued = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM application_moves
          WHERE to_organization_id=$1 AND status IN ('agreeing','waiting')`, [to.organizationId]);
        if ((queued.rows[0]?.count ?? 0) >= applicationMovePolicy.openPerDestination) return fail(429, 'too_many_open_moves');
      } else {
        // The receiving person must be an active member of the organization the app leaves.
        const member = await db.query(`SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
          WHERE m.organization_id=$1 AND m.person_id=$2 AND m.status='active' FOR SHARE OF m`, [from, to.personId]);
        if (!member.rowCount) return fail(404, 'person_not_found');
      }
      await this.expire(db, app.id);
      if ((await db.query("SELECT 1 FROM application_moves WHERE application_id=$1 AND status IN ('agreeing','waiting')", [app.id])).rowCount) {
        return fail(409, 'application_move_open');
      }
      const id = randomUUID();
      const secondOwnerNeeded = await this.ownerCount(db, from) > 1;
      try {
        await db.query(`INSERT INTO application_moves(id,application_id,from_organization_id,to_organization_id,to_person_id,requested_by,
            second_owner_needed,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,'agreeing',clock_timestamp()+make_interval(secs=>$8))`,
        [id, app.id, from, 'organizationId' in to ? to.organizationId : null, 'personId' in to ? to.personId : null, person,
          secondOwnerNeeded, this.agreementSeconds]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'application_move_open');
        throw error;
      }
      await this.event(db, app.id, person, 'application.move_started');
      const row = (await this.read(db, 'm.id=$1', [id]))[0]!;
      return { contract: applicationMovesContract, move: present(row, await this.viewer(db, row, person), person) };
    });
  }

  /** agree (a second owner), accept or decline (the receiving side), cancel (an owner of the old organization, or the starter). */
  async decide(actor: string, moveId: string, value: unknown, auth?: AuthenticatedSubject) {
    if (!validId(moveId)) return fail(404, 'application_move_not_found');
    const decision = decisionInput(value);
    const person = actor.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ application_id: string }>('SELECT application_id FROM application_moves WHERE id=$1', [moveId])).rows[0];
      if (!found) return fail(404, 'application_move_not_found');
      const app = (await db.query<{ owner_organization_id: string | null }>('SELECT owner_organization_id FROM applications WHERE id=$1 FOR UPDATE',
        [found.application_id])).rows[0]!;
      await this.expire(db, found.application_id);
      const locked = (await db.query<{ id: string }>('SELECT id FROM application_moves WHERE id=$1 FOR UPDATE', [moveId])).rows[0];
      if (!locked) return fail(404, 'application_move_not_found');
      const row = (await this.read(db, 'm.id=$1', [moveId]))[0]!;
      const viewer = await this.viewer(db, row, person);
      // Only people on either side learn that the move exists.
      if (!viewer.owner && !viewer.receiver && row.requested_by !== person) return fail(404, 'application_move_not_found');
      if (row.status !== 'agreeing' && row.status !== 'waiting') return fail(409, 'application_move_closed');
      if (app.owner_organization_id !== row.from_organization_id) return fail(409, 'application_move_closed');
      // A suspended or frozen organization on either side: no step at all, cancelling included.
      if (!await this.active(db, row.from_organization_id) || (row.to_organization_id && !await this.active(db, row.to_organization_id))) {
        return fail(409, 'organization_inactive');
      }
      if (!present(row, viewer, person).youCan.includes(decision)) return fail(403, 'move_decision_not_yours');
      if ((decision === 'agree' || decision === 'accept') && !this.enabled) return fail(409, 'application_moves_off');
      // Cancelling and declining need no new sign-in: stopping a move must be easy.
      if ((decision === 'agree' || decision === 'accept') && !this.recent(auth)) return fail(403, 'recent_sign_in_required');
      if (decision === 'cancel' || decision === 'decline') {
        await db.query(`UPDATE application_moves SET status=$2,closed_by=$3,closed_at=clock_timestamp() WHERE id=$1`,
          [moveId, decision === 'cancel' ? 'cancelled' : 'declined', person]);
        await this.event(db, row.application_id, person, decision === 'cancel' ? 'application.move_cancelled' : 'application.move_declined');
      } else {
        if (decision === 'accept' && row.to_organization_id && !await managersInTime(db, row.to_organization_id)) return fail(409, 'managers_required');
        await db.query(decision === 'agree' ? 'UPDATE application_moves SET second_owner_by=$2,second_owner_at=clock_timestamp() WHERE id=$1'
          : 'UPDATE application_moves SET accepted_by=$2,accepted_at=clock_timestamp() WHERE id=$1', [moveId, person]);
        // Everyone has agreed: the waiting time starts now.
        await db.query(`UPDATE application_moves SET status='waiting',completes_at=clock_timestamp()+make_interval(secs=>$2)
          WHERE id=$1 AND status='agreeing' AND accepted_by IS NOT NULL AND (second_owner_by IS NOT NULL OR NOT second_owner_needed)`,
        [moveId, this.waitingSeconds]);
        await this.event(db, row.application_id, person, decision === 'agree' ? 'application.move_agreed' : 'application.move_accepted');
      }
      const after = (await this.read(db, 'm.id=$1', [moveId]))[0]!;
      return { contract: applicationMovesContract, move: present(after, await this.viewer(db, after, person), person) };
    });
  }

  /** Moves that concern an organization: leaving it (owners and administrators see them) and coming to it. */
  async forOrganization(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    const org = organizationId.toLowerCase(), person = actor.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const role = await this.role(db, org, person);
      if (role !== 'owner' && role !== 'administrator') return fail(404, 'organization_not_found');
      const rows = await this.read(db, `(m.from_organization_id=$1 OR m.to_organization_id=$1) AND m.status IN ('agreeing','waiting')
        AND (m.status='waiting' OR m.expires_at>clock_timestamp())`, [org]);
      const moves = [];
      for (const row of rows.slice(0, applicationMovePolicy.openPerDestination * 2)) moves.push(present(row, await this.viewer(db, row, person), person));
      return { contract: applicationMovesContract, organizationId: org, recentSignIn: this.recent(auth),
        leaving: moves.filter(m => m.from.organizationId === org), arriving: moves.filter(m => m.to.kind === 'organization' && m.to.organizationId === org) };
    });
  }

  /** Apps offered to the signed-in person. */
  async forPerson(actor: string, auth?: AuthenticatedSubject) {
    const person = actor.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const rows = await this.read(db, `m.to_person_id=$1 AND m.status IN ('agreeing','waiting') AND (m.status='waiting' OR m.expires_at>clock_timestamp())`, [person]);
      const moves = [];
      for (const row of rows.slice(0, applicationMovePolicy.choices)) moves.push(present(row, await this.viewer(db, row, person), person));
      return { contract: applicationMovesContract, recentSignIn: this.recent(auth), moves };
    });
  }

  private async event(db: PoolClient, appId: string, actor: string | null, action: string) {
    await db.query('INSERT INTO application_events (application_id, actor_person_id, action) VALUES ($1,$2,$3)', [appId, actor, action]);
  }

  /** Finishes one due move, if any. Returns its ID, or null when none was due. */
  async completeOne(): Promise<string | null> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const due = (await db.query<{ id: string; application_id: string }>(`SELECT id,application_id FROM application_moves
        WHERE status='waiting' AND completes_at<=clock_timestamp() ORDER BY completes_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
      if (!due) { await db.query('COMMIT'); return null; }
      // The application is locked after the move here; writers that lock the application first never wait on a waiting move.
      const app = (await db.query<{ owner_organization_id: string | null; status: string }>(
        'SELECT owner_organization_id,status FROM applications WHERE id=$1 FOR UPDATE NOWAIT', [due.application_id])).rows[0]!;
      const row = (await this.read(db, 'm.id=$1', [due.id]))[0]!;
      const reason = await this.stillPossible(db, row, app);
      if (reason) {
        await db.query("UPDATE application_moves SET status='stopped',closed_at=clock_timestamp() WHERE id=$1", [due.id]);
        await this.event(db, row.application_id, null, 'application.move_stopped');
      } else {
        if (row.to_organization_id) await db.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [row.application_id, row.to_organization_id]);
        else await db.query('UPDATE applications SET owner_organization_id=NULL,owner_person_id=$2 WHERE id=$1', [row.application_id, row.to_person_id]);
        await db.query("UPDATE application_moves SET status='completed',closed_at=clock_timestamp() WHERE id=$1", [due.id]);
        await this.event(db, row.application_id, null, 'application.move_completed');
      }
      await db.query('COMMIT');
      return due.id;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      // Busy application: try again on the next run.
      if ((error as { code?: string }).code === '55P03') return null;
      throw error;
    } finally { db.release(); }
  }

  /** Why a due move can no longer finish, or null. */
  private async stillPossible(db: PoolClient, row: MoveRow, app: { owner_organization_id: string | null; status: string }) {
    if (app.owner_organization_id !== row.from_organization_id || app.status === 'cancelled') return 'owner_changed';
    // Either side suspended or frozen: the move ends and never completes; an owner can start again later.
    if (!await this.active(db, row.from_organization_id)) return 'organization_inactive';
    if (row.to_organization_id) return await this.active(db, row.to_organization_id) ? null : 'organization_inactive';
    const member = await db.query(`SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
      WHERE m.organization_id=$1 AND m.person_id=$2 AND m.status='active' FOR SHARE OF m`, [row.from_organization_id, row.to_person_id]);
    return member.rowCount ? null : 'person_left';
  }
}

/** Finishes due moves every minute. Several API instances may run it together. */
export class ApplicationMoveScheduler {
  private timer: NodeJS.Timeout | null = null;
  constructor(private readonly store: ApplicationMoveStore) {}
  async runOnce(limit = 20): Promise<number> {
    let done = 0;
    while (done < limit && await this.store.completeOne()) done++;
    return done;
  }
  start() {
    const tick = () => { this.runOnce().catch(() => {}); };
    setTimeout(tick, 50_000).unref();
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
  }
}
