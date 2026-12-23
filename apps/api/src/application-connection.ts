import type { Pool } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { validId } from './organizations.js';
import { proofHost } from './origin-proof.js';

export const applicationConnectionContract = 'accesslobby.application-connection.v0.1' as const;
export type ConnectionSignal = 'identity' | 'entry' | 'receipt' | 'session_check' | 'sign_out';

const recordEveryMs = 60_000;

/**
 * DEV-002. Remembers when an app last used each part of the connection. Only a
 * client proved by a verified token or a matching receipt may be recorded: a
 * client ID in a header proves nothing. Recording never delays or fails the
 * request that caused it.
 */
export class ConnectionSignals {
  private readonly recorded = new Map<string, number>();
  private readonly pending = new Set<Promise<void>>();
  constructor(private readonly pool: Pool, private readonly now: () => number = Date.now) {}

  accepted(clientId: string, signal: ConnectionSignal) { this.note(clientId, signal, null); }
  refused(clientId: string, signal: ConnectionSignal, code: string) { if (/^[a-z_]{3,64}$/.test(code)) this.note(clientId, signal, code); }

  /** Tests wait here; requests never do. */
  async settled() { await Promise.all(this.pending); }

  private note(clientId: string, signal: ConnectionSignal, code: string | null) {
    // AccessLobby's own website is not a connected app.
    if (clientId === 'accesslobby-web') return;
    const key = `${clientId} ${signal} ${code ?? ''}`, now = this.now();
    if (now - (this.recorded.get(key) ?? -Infinity) < recordEveryMs) return;
    this.recorded.set(key, now);
    const write = this.pool.query(`INSERT INTO application_connection_signals AS s(application_id,signal,last_accepted_at,last_refused_at,last_refused_code)
      SELECT id,$2,CASE WHEN $3::text IS NULL THEN now() END,CASE WHEN $3::text IS NOT NULL THEN now() END,$3::text FROM applications WHERE client_id=$1
      ON CONFLICT (application_id,signal) DO UPDATE SET last_accepted_at=COALESCE(EXCLUDED.last_accepted_at,s.last_accepted_at),
        last_refused_at=COALESCE(EXCLUDED.last_refused_at,s.last_refused_at),
        last_refused_code=COALESCE(EXCLUDED.last_refused_code,s.last_refused_code)`, [clientId, signal, code])
      .then(() => undefined, () => {
        this.recorded.delete(key);
        console.warn(JSON.stringify({ event: 'application.connection_signal_failed', signal }));
      });
    this.pending.add(write);
    void write.finally(() => this.pending.delete(write));
  }
}

/**
 * working: seen, or recorded and current. attention: the app's own requests show
 * a gap. not_seen: nothing recorded, which is not proof of a fault. registered
 * and not_registered: an address AccessLobby holds but does not test.
 */
export type ConnectionCheckState = 'working' | 'attention' | 'not_seen' | 'registered' | 'not_registered';
export type ConnectionCheckId = 'active' | 'domain' | 'identity' | 'entry' | 'receipt' | 'session_check' | 'sign_out' | 'sign_out_notice';
export interface ConnectionCheck {
  id: ConnectionCheckId; state: ConnectionCheckState;
  lastAcceptedAt: string | null; lastRefusal: { at: string; code: string } | null;
}
export interface SignalTimes { accepted: Date | null; refused: Date | null; code: string | null }
export type SignalRecord = Partial<Record<ConnectionSignal, SignalTimes>>;

const hour = 3_600_000, day = 24 * hour;
const time = (value: Date | null | undefined) => value?.getTime() ?? 0;

/** The rules alone, from recorded facts. Nothing here contacts the app. */
export function connectionChecks(app: { active: boolean; domainProvedAt: Date | null; signOutNotice: boolean },
  signals: SignalRecord, now: number): ConnectionCheck[] {
  const last = (signal: ConnectionSignal) => Math.max(time(signals[signal]?.accepted), time(signals[signal]?.refused));
  const check = (id: ConnectionCheckId, state: ConnectionCheckState, times?: SignalTimes): ConnectionCheck => ({ id, state,
    lastAcceptedAt: times?.accepted?.toISOString() ?? null,
    lastRefusal: times?.refused && times.code ? { at: times.refused.toISOString(), code: times.code } : null });
  const signedIn = time(signals.identity?.accepted), receipted = time(signals.receipt?.accepted);
  // An app may do its steps minutes apart, so only a day's gap is called a gap.
  const entry: ConnectionCheckState = !last('entry') ? (signedIn ? 'attention' : 'not_seen') : signedIn - last('entry') > day ? 'attention' : 'working';
  // A person who may not enter is refused a receipt too; that is the rule working.
  const receiptFault = signals.receipt?.code !== 'invalid_peer_session' && time(signals.receipt?.refused) > receipted;
  const receipt: ConnectionCheckState = !last('receipt') ? (signedIn ? 'attention' : 'not_seen')
    : receiptFault || signedIn - last('receipt') > day ? 'attention' : 'working';
  const checked = last('session_check');
  const session: ConnectionCheckState = checked ? (receipted - checked > day ? 'attention' : 'working')
    : receipted && now - receipted > hour ? 'attention' : 'not_seen';
  return [
    check('active', app.active ? 'working' : 'attention'),
    { ...check('domain', app.domainProvedAt ? 'working' : 'not_seen'), lastAcceptedAt: app.domainProvedAt?.toISOString() ?? null },
    check('identity', signedIn ? 'working' : 'not_seen', signals.identity),
    check('entry', entry, signals.entry),
    check('receipt', receipt, signals.receipt),
    check('session_check', session, signals.session_check),
    check('sign_out', last('sign_out') ? 'working' : 'not_seen', signals.sign_out),
    check('sign_out_notice', app.signOutNotice ? 'registered' : 'not_registered'),
  ];
}

interface AppRow { id: string; client_id: string; name: string; status: string; trust_class: string; redirect_uri: string;
  backchannel_logout_uri: string | null; origin_verified_at: Date | null; origin_verified_host: string | null; signals_recorded_since: Date;
  owner_person_id: string; owner_organization_id: string | null }

export class ApplicationConnectionStore {
  constructor(private readonly pool: Pool) {}

  async detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    if (!validId(manager) || !validId(appId)) throw new ApplicationError(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<AppRow>(`SELECT id,client_id,name,status,trust_class,redirect_uri,backchannel_logout_uri,origin_verified_at,
        origin_verified_host,signals_recorded_since,owner_person_id,owner_organization_id
        FROM applications WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR SHARE`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) throw new ApplicationError(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      const rows = (await db.query<{ signal: ConnectionSignal; last_accepted_at: Date | null; last_refused_at: Date | null; last_refused_code: string | null }>(
        'SELECT signal,last_accepted_at,last_refused_at,last_refused_code FROM application_connection_signals WHERE application_id=$1', [app.id])).rows;
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      const signals: SignalRecord = {};
      for (const row of rows) signals[row.signal] = { accepted: row.last_accepted_at, refused: row.last_refused_at, code: row.last_refused_code };
      let proved: Date | null = null;
      try { if (app.origin_verified_host === proofHost(app.redirect_uri)) proved = app.origin_verified_at; } catch { /* An invalid stored address has no matching proof. */ }
      const now = Date.now();
      return { contract: applicationConnectionContract, application: { id: app.id, clientId: app.client_id, name: app.name },
        checkedAt: new Date(now).toISOString(), recordedSince: app.signals_recorded_since.toISOString(),
        checks: connectionChecks({ active: app.status === 'active' && app.trust_class === 'first_party', domainProvedAt: proved,
          signOutNotice: app.backchannel_logout_uri !== null }, signals, now) };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
