import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Pool, PoolClient } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { AuthorityEventPublisher, type AuthorityNotice, type AuthorityTransport, type DeliveryOutcome } from './authority-events.js';
import { validId } from './organizations.js';

/**
 * DLV-001. Delivers recorded authority changes (EVT-001) to the address an
 * app's managers give, built switched off:
 *
 * - An app's managers set one https address, or clear it. Setting one enrols
 *   the app as a recipient, so its notices queue from then on.
 * - Nothing is sent unless the deployment sets AUTHORITY_NOTICES_ENABLED to
 *   exactly `true`. No deployment does.
 * - A notice asks the app to re-read current authority through its own
 *   authenticated checks; it is never a grant, so it carries no signature
 *   and no personal data. Confirmation from each app is audit EX13, parked.
 * - The sender refuses addresses that resolve to private, loopback or
 *   link-local networks, follows no redirects, and waits at most 5 s.
 */
export const authorityNoticeEndpointContract = 'accesslobby.authority-notice-endpoint.v0.1' as const;
export const authorityNoticesEnabled = (value = process.env.AUTHORITY_NOTICES_ENABLED) => value === 'true';

const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const urlPattern = /^https:\/\/[^/?#@:\s]+(\/[^\s#]*)?$/;

/** The address, if it is one AccessLobby will send to; otherwise null. */
export function parseNoticeAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 12 || value.length > 500 || !urlPattern.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost')
    || host.endsWith('.local') || host.endsWith('.internal')) return null;
  return value;
}

const blocked = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::', 127], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const)
  blocked.addSubnet(network, prefix, 'ipv6');
/** True for any address the sender must never reach. */
export function isBlockedAddress(address: string, family: 4 | 6): boolean {
  // An IPv4 address written inside IPv6 is judged as the IPv4 address it is.
  const mapped = family === 6 ? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] : undefined;
  if (mapped) return blocked.check(mapped, 'ipv4');
  return blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

type Lookup = (host: string, options: { all: true }, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/** Resolves a name for a connection and refuses it if any answer is private, so a name cannot point both ways.
 * Node asks for the whole list (`all`) when it may try several addresses, and for a single one otherwise. */
export function publicAddressesOnly(resolve: Lookup = dnsLookup as unknown as Lookup): LookupFunction {
  return (host, options, callback) => resolve(host, { all: true }, (error, addresses) => {
    if (error || !addresses.length) return callback(error ?? new Error('no address'), '', 4);
    if (addresses.some(a => isBlockedAddress(a.address, a.family as 4 | 6))) return callback(Object.assign(new Error('blocked'), { code: 'EBLOCKED' }), '', 4);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

/** Sends each notice as JSON to the app's open address. */
export class HttpsAuthorityTransport implements AuthorityTransport {
  constructor(private readonly pool: Pool, private readonly options: { timeoutMs?: number; lookup?: Lookup } = {}) {}

  async send(applicationId: string, notice: AuthorityNotice): Promise<DeliveryOutcome> {
    const url = (await this.pool.query<{ url: string }>('SELECT url FROM authority_notice_endpoints WHERE application_id=$1 AND ended_at IS NULL',
      [applicationId])).rows[0]?.url;
    if (!url || !parseNoticeAddress(url)) return { status: 'failed', reason: 'no_address' };
    const body = JSON.stringify(notice);
    return new Promise<DeliveryOutcome>(done => {
      let settled = false;
      const finish = (outcome: DeliveryOutcome) => { if (!settled) { settled = true; done(outcome); } };
      const req = request(url, {
        method: 'POST', timeout: this.options.timeoutMs ?? 5000,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'user-agent': 'AccessLobby-authority-notice/0.1' },
        lookup: publicAddressesOnly(this.options.lookup),
      }, response => {
        response.resume();
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 300) finish({ status: 'accepted' });
        else if (status === 404 || status === 410) finish({ status: 'refused', reason: 'address_gone' });
        else if (status >= 300 && status < 400) finish({ status: 'refused', reason: 'redirect_refused' });
        else finish({ status: 'failed', reason: status === 429 ? 'recipient_busy' : 'recipient_error' });
      });
      req.on('timeout', () => { req.destroy(); finish({ status: 'failed', reason: 'recipient_timeout' }); });
      req.on('error', (error: NodeJS.ErrnoException) => finish({ status: 'failed', reason: error.code === 'EBLOCKED' ? 'address_blocked' : 'recipient_unavailable' }));
      req.end(body);
    });
  }
}

/** Starts sending only when the deployment says so. */
export function startAuthorityNoticeDelivery(pool: Pool, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!authorityNoticesEnabled(env.AUTHORITY_NOTICES_ENABLED)) return false;
  const publisher = new AuthorityEventPublisher(pool, new HttpsAuthorityTransport(pool));
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    publisher.runOnce().catch(() => {}).finally(() => { running = false; });
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, 15_000).unref();
  return true;
}

type AppRow = { id: string; client_id: string; name: string; status: string; owner_person_id: string; owner_organization_id: string | null };
type EndpointRow = { url: string; set_at: Date };

/** An app's managers set or clear where its notices go. */
export class AuthorityNoticeEndpointStore {
  constructor(private readonly pool: Pool, private readonly enabled: () => boolean = () => authorityNoticesEnabled()) {}

  private async transaction<T>(manager: string, appId: string, actor: AuthenticatedSubject, write: boolean,
    work: (db: PoolClient, app: AppRow) => Promise<T>): Promise<T> {
    if (!validId(manager) || !validId(appId)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<AppRow>(`SELECT id,client_id,name,status,owner_person_id,owner_organization_id FROM applications
        WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR ${write ? 'UPDATE' : 'SHARE'}`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) return fail(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      const result = await work(db, app);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async view(db: PoolClient, app: AppRow) {
    const open = (await db.query<EndpointRow>('SELECT url,set_at FROM authority_notice_endpoints WHERE application_id=$1 AND ended_at IS NULL', [app.id])).rows[0];
    const counts = (await db.query<{ waiting: number; delivered: number; stopped: number; last_failure: string | null }>(
      `SELECT count(*) FILTER (WHERE status='pending')::int AS waiting, count(*) FILTER (WHERE status='delivered')::int AS delivered,
         count(*) FILTER (WHERE status IN ('refused','escalated'))::int AS stopped,
         (SELECT last_failure FROM authority_event_deliveries WHERE application_id=$1 AND last_failure IS NOT NULL
           ORDER BY next_attempt_at DESC LIMIT 1) AS last_failure
       FROM authority_event_deliveries WHERE application_id=$1`, [app.id])).rows[0]
      ?? { waiting: 0, delivered: 0, stopped: 0, last_failure: null };
    return { contract: authorityNoticeEndpointContract, application: { id: app.id, clientId: app.client_id, name: app.name },
      sending: this.enabled(), address: open ? { url: open.url, setAt: open.set_at.toISOString() } : null,
      deliveries: { waiting: counts.waiting, delivered: counts.delivered, stopped: counts.stopped, lastProblem: counts.last_failure } };
  }

  detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    return this.transaction(manager, appId, actor, false, (db, app) => this.view(db, app));
  }

  /** Body { url } sets the address; { url: null } clears it. */
  async set(manager: string, appId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join() !== 'url') return fail(400, 'invalid_notice_address');
    const raw = (input as { url: unknown }).url;
    const url = raw === null ? null : parseNoticeAddress(raw) ?? fail(400, 'invalid_notice_address');
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      if (url && app.status !== 'active') return fail(409, 'application_not_active');
      const open = (await db.query<{ id: string; url: string }>('SELECT id,url FROM authority_notice_endpoints WHERE application_id=$1 AND ended_at IS NULL FOR UPDATE',
        [app.id])).rows[0];
      if ((open?.url ?? null) !== url) {
        if (open) await db.query('UPDATE authority_notice_endpoints SET ended_at=clock_timestamp(),ended_by=$2 WHERE id=$1', [open.id, manager]);
        if (url) {
          await db.query('INSERT INTO authority_notice_endpoints(id,application_id,url,set_by) VALUES($1,$2,$3,$4)', [randomUUID(), app.id, url, manager]);
          await db.query('INSERT INTO authority_event_recipients(application_id,enrolled_by) VALUES($1,$2) ON CONFLICT (application_id) DO NOTHING', [app.id, manager]);
        }
        await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)',
          [app.id, manager, url ? 'application.notice_address_set' : 'application.notice_address_cleared']);
      }
      return this.view(db, app);
    });
  }
}
