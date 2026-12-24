/**
 * EXT-002: the process that runs "Sign in with AccessLobby" for outside apps.
 *
 * It refuses to start unless OUTSIDE_APPS_ENABLED is exactly `true`, which no
 * environment sets. Its container is a file of its own (EXT-003), so a release
 * never starts it.
 *
 * Run one instance: the keys file and the request limits belong to one process.
 */
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import type { Pool } from 'pg';
import { createDatabasePool } from './database.js';
import { databaseUrl } from './database-url.js';
import { pageHeaders, tooManyPage } from './external-pages.js';
import { externalSignIn, signInPurpose, type Release } from './external-sign-in.js';
import { signInKeys } from './external-sign-in-keys.js';
import { OperatorError, OperatorStore } from './operators.js';
import { RequestBudgets, type AnonymousBudgetClass } from './request-budget.js';
import { outsideAppsEnabled, SharingPermissionStore } from './sharing-permissions.js';

export const upstreamClientId = 'accesslobby-external';
const endingsEveryMs = 5000;

export interface ServiceConfig { databaseUrl: string; issuer: string; upstreamIssuer: string; webOrigin: string; keysFile: string; port: number }

function address(name: string, value: string | undefined, originOnly: boolean): string {
  if (!value || !URL.canParse(value)) throw new Error(`Missing or invalid ${name}`);
  const url = new URL(value), local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((url.protocol !== 'https:' && !local) || value.endsWith('/') || (originOnly ? url.origin !== value : url.href !== value)) throw new Error(`Missing or invalid ${name}`);
  return value;
}

export function serviceConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  if (!outsideAppsEnabled(env.OUTSIDE_APPS_ENABLED ?? '')) throw new Error('Sign-in for outside apps is switched off');
  const database = databaseUrl(env), port = env.PORT ?? '3002';
  if (!database) throw new Error('Missing DATABASE_URL');
  if (!env.OUTSIDE_SIGN_IN_KEYS_FILE) throw new Error('Missing OUTSIDE_SIGN_IN_KEYS_FILE');
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('Invalid PORT');
  return { databaseUrl: database, issuer: address('OUTSIDE_SIGN_IN_ORIGIN', env.OUTSIDE_SIGN_IN_ORIGIN, true),
    upstreamIssuer: address('OIDC_ISSUER', env.OIDC_ISSUER, false), webOrigin: address('WEB_BASE_URL', env.WEB_BASE_URL, true),
    keysFile: env.OUTSIDE_SIGN_IN_KEYS_FILE, port: Number(port) };
}

/** Through the website's own sign-in, which passes straight on for someone who
 * just signed in. So nobody is asked to sign in twice, and the answer is always
 * recorded for the person this sign-in is about, not for an older website session. */
export const permissionUrl = (webOrigin: string) => (applicationId: string, interaction: string) =>
  `${webOrigin}/auth/login?${new URLSearchParams({ returnTo: `/apps/sharing/${applicationId}/${signInPurpose}?continue=${interaction}` })}`;

const nothing = { state: 'app_unavailable', name: false, email: false };
/** The person's recorded decision, read live. A refusal by the store releases nothing; a failure stays a failure. */
export function recordedPermission(store: Pick<SharingPermissionStore, 'release'>): Release {
  return async (personId, applicationId) => {
    try { return await store.release(personId, applicationId, signInPurpose); }
    catch (error) {
      if (error instanceof OperatorError && (error.status === 403 || error.status === 404)) return nothing;
      throw error;
    }
  };
}

/** Where a request came from, for limits only. Cloudflare names the browser. A
 * caller that goes around Cloudflare can forge the header, which only spreads
 * its own requests over more buckets. */
function caller(request: IncomingMessage): string | undefined {
  const named = request.headers['cf-connecting-ip'];
  if (typeof named === 'string') return named;
  return String(request.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() || request.socket.remoteAddress;
}

const unlimited = new Set(['/jwks', '/.well-known/openid-configuration', '/accesslobby-signed-out']);
/** Steps a browser takes, and calls an app's server makes, are counted apart.
 * The public keys and AccessLobby's own signed sign-out messages are never
 * limited; anything else is, including addresses that lead nowhere. The library
 * also answers /ME, /me/ and http://name/me, so the address is made plain first. */
export function limitClass(target: string): AnonymousBudgetClass | null {
  const path = URL.canParse(target, 'http://service') ? new URL(target, 'http://service').pathname.toLowerCase().replace(/\/$/, '') : '';
  if (path === '/token' || path.startsWith('/token/') || path === '/me') return 'capability';
  return unlimited.has(path) ? null : 'auth-resolution';
}

export function limited(inner: RequestListener, pool: Pool, budgets = new RequestBudgets()): RequestListener {
  return (request, response) => {
    const path = (request.url ?? '/').split('?')[0]!;
    const headers = { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' };
    if (path === '/health') {
      pool.query('SELECT 1').then(() => response.writeHead(200, headers).end('ok'), () => response.writeHead(503, headers).end('unavailable'));
      return;
    }
    const name = limitClass(request.url ?? '/'), decision = name && budgets.decideAnonymous(name, caller(request));
    if (decision && !decision.allowed) {
      response.writeHead(429, { ...pageHeaders, 'retry-after': String(decision.retryAfterSeconds) }).end(tooManyPage);
      return;
    }
    return inner(request, response);
  };
}

export async function startService(config: ServiceConfig): Promise<{ server: Server; stop(): Promise<void> }> {
  const pool = createDatabasePool(config.databaseUrl, failure => console.error(JSON.stringify(failure)));
  const { handler, endings } = externalSignIn(pool, { issuer: config.issuer, ...await signInKeys(config.keysFile),
    upstream: { issuer: config.upstreamIssuer, clientId: upstreamClientId },
    release: recordedPermission(new SharingPermissionStore(pool, new OperatorStore(pool))),
    permissionUrl: permissionUrl(config.webOrigin),
    trustProxy: config.issuer.startsWith('https:') });
  const server = createServer(limited(handler, pool));
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(config.port, resolve); });
  let stopping = false, pass = Promise.resolve(), timer: NodeJS.Timeout;
  const next = () => {
    timer = setTimeout(() => {
      pass = endings.run().then(() => {}, () => console.error(JSON.stringify({ event: 'external.sign_outs_failed' }))).then(() => { if (!stopping) next(); });
    }, endingsEveryMs);
  };
  next();
  return { server, async stop() {
    stopping = true;
    clearTimeout(timer);
    await Promise.all([new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }), pass]);
    await pool.end();
  } };
}

async function main() {
  const service = await startService(serviceConfig());
  console.info(JSON.stringify({ service: 'outside-sign-in', started: true }));
  const stop = () => { void service.stop(); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}

if (process.argv[1]?.endsWith('/external-sign-in-service.js') || process.argv[1]?.endsWith('/external-sign-in-service.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'The outside sign-in service failed to start'); process.exitCode = 1; });
}
