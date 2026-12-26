import type { Pool, PoolClient } from 'pg';
import { changeStillStands, putChangeInPlace, reopenForReview, type ApplicationChangeRow, type ChangeProblem } from './application-changes.js';
import type { ReviewApplicationRow } from './application-reviews.js';
import { originProofPresent, proofHost } from './origin-proof.js';
import { internalBase } from './provision-app.js';

/**
 * CHG-001. The private activation worker moves an approved app to its new
 * address, in the sign-in service first and then in the register. It changes
 * only the client's addresses: its name, keys, secret and on/off state stay.
 * A request leaves "switching" only when both sides agree again.
 */
const realm = 'accesslobby-first-party';
export interface ClientAddresses { redirectUri: string; logoutUri: string; backchannelLogoutUri: string | null }
interface Client { id?: string; clientId?: string; redirectUris?: string[]; webOrigins?: string[]; attributes?: Record<string, string> }

/** The client has neither the old nor the new addresses: somebody set it by hand. */
export class ClientAddressesDiffer extends Error {}

const has = (client: Client, at: ClientAddresses) => client.redirectUris?.length === 1 && client.redirectUris[0] === at.redirectUri &&
  client.attributes?.['post.logout.redirect.uris'] === at.logoutUri && (client.attributes?.['backchannel.logout.url'] ?? '') === (at.backchannelLogoutUri ?? '');

/** Moves the client from one set of addresses to another. Repeating it is harmless. */
export async function moveClient(base: string, token: string, clientId: string, from: ClientAddresses, to: ClientAddresses, fetcher: typeof fetch = fetch): Promise<void> {
  const endpoint = `${internalBase(base)}/admin/realms/${realm}/clients`;
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(endpoint + path, { ...init, headers: { authorization: `Bearer ${token}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}) }, redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Sign-in service refused an address change (${response.status})`);
    return response;
  };
  const found = (await (await call(`?clientId=${encodeURIComponent(clientId)}`)).json() as Client[]).filter(client => client.clientId === clientId);
  if (found.length !== 1 || !found[0]!.id) throw new ClientAddressesDiffer();
  const path = `/${encodeURIComponent(found[0]!.id)}`, read = async () => await (await call(path)).json() as Client;
  const client = await read();
  if (has(client, to)) return;
  if (!has(client, from)) throw new ClientAddressesDiffer();
  // Only the fields that change: anything left out stays as it is, also if an operator switches the client off now.
  await call(path, { method: 'PUT', body: JSON.stringify({ clientId, redirectUris: [to.redirectUri], webOrigins: [new URL(to.redirectUri).origin],
    attributes: { 'post.logout.redirect.uris': to.logoutUri, 'backchannel.logout.url': to.backchannelLogoutUri ?? '',
      ...(to.backchannelLogoutUri ? { 'backchannel.logout.session.required': 'true' } : {}) } }) });
  if (!has(await read(), to)) throw new Error('Client addresses differ after the change');
}

export type ChangesTickResult = { change: 'idle' } | { change: 'in_place' | 'stopped' | 'waiting'; applicationId: string; problem?: ChangeProblem };

/** At most one app per pass. A failure is retried later, from two minutes up to an hour apart. */
export async function applicationChangesTick(config: { pool: Pool; base: string; fetcher?: typeof fetch; lookupTxt?: (host: string) => Promise<string[][]> },
  token: () => Promise<string>): Promise<ChangesTickResult> {
  const { pool } = config;
  // Claiming moves the next attempt ahead, so a crash or a second worker cannot repeat it at once.
  // No lock is held while the app's domain or the sign-in service is asked: people keep signing in.
  const change = (await pool.query<ApplicationChangeRow>(`WITH due AS (SELECT id FROM application_change_requests
      WHERE status='switching' AND next_attempt_at<=clock_timestamp() ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE application_change_requests c SET attempts=c.attempts+1,
      next_attempt_at=clock_timestamp()+make_interval(mins => least(60,power(2,least(c.attempts+1,6))::int))
    FROM due WHERE c.id=due.id RETURNING c.*`)).rows[0];
  if (!change) return { change: 'idle' };
  const applicationId = change.application_id;
  const old = { redirectUri: change.from_redirect_uri, logoutUri: change.from_logout_uri, backchannelLogoutUri: change.from_backchannel_logout_uri };
  const next = { redirectUri: change.redirect_uri, logoutUri: change.logout_uri, backchannelLogoutUri: change.backchannel_logout_uri };
  const locked = async <T>(work: (db: PoolClient, app: ReviewApplicationRow | undefined) => Promise<T>): Promise<T> => {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const app = (await db.query<ReviewApplicationRow>('SELECT * FROM applications WHERE id=$1 FOR UPDATE', [applicationId])).rows[0];
      await db.query('SELECT 1 FROM application_change_requests WHERE id=$1 FOR UPDATE', [change.id]);
      const result = await work(db, app);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  };
  const later = async (problem: ChangeProblem): Promise<ChangesTickResult> => {
    await pool.query("UPDATE application_change_requests SET problem=$2 WHERE id=$1 AND status='switching'", [change.id, problem]);
    return { change: 'waiting', applicationId, problem };
  };
  try {
    const clientId = (await pool.query<{ client_id: string }>('SELECT client_id FROM applications WHERE id=$1', [applicationId])).rows[0]!.client_id;
    let problem = await locked((db, app) => changeStillStands(db, app, change));
    if (!problem) {
      try { if (!await originProofPresent(proofHost(change.redirect_uri), change.origin_challenge, config.lookupTxt)) problem = 'address_proof_missing'; }
      catch {
        // Give a passing DNS fault a few tries, then let the owner decide.
        if (change.attempts < 4) return await later('address_proof_unavailable');
        problem = 'address_proof_unavailable';
      }
    }
    const access = await token();
    if (!problem) {
      try { await moveClient(config.base, access, clientId, old, next, config.fetcher); }
      catch (error) { if (!(error instanceof ClientAddressesDiffer)) throw error; problem = 'sign_in_settings_differ'; }
    }
    if (!problem) {
      problem = await locked(async (db, app) => {
        // The app may have been suspended, or its reviewer removed, while its client was being written.
        const found = await changeStillStands(db, app, change);
        if (!found) await putChangeInPlace(db, app!, change);
        return found;
      });
      if (!problem) return { change: 'in_place', applicationId };
    }
    // It cannot go on. An earlier pass may have moved the client, so put it back before the request leaves "switching".
    try { await moveClient(config.base, access, clientId, next, old, config.fetcher); }
    catch (error) { if (!(error instanceof ClientAddressesDiffer)) throw error; }
    const reason = problem;
    await locked(async db => {
      if (reason === 'review_not_current') return reopenForReview(db, change.id);
      return db.query(`UPDATE application_change_requests SET status='approved',problem=$2,revision=revision+1 WHERE id=$1`, [change.id, reason]);
    });
    return { change: 'stopped', applicationId, problem: reason };
  } catch { return later('sign_in_service_unavailable'); }
}
