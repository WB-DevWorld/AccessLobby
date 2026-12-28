/** The whole of AccessLobby on this machine, for the signed-in journeys: the caller's
 * disposable Keycloak, set up by the real reconcile-realm.sh, a private PostgreSQL
 * schema made by the real migration job, and the built API, activation worker and
 * website with the settings staging uses (email proof, open sign-up, operator second
 * step, least-privilege database role). Loopback only: never staging or production.
 *
 * Only three things are stand-ins: a mailbox, a DNS server for the domain proof, and
 * plain HTTP instead of the gateway, so the gateway's limits are not part of it.
 * Needs `pnpm build` in apps/api and apps/web, port 3000 and port 3001 free. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createMailServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cleanupFixtureResources, stopOwnedFixtureProcess } from './fixture-process-cleanup.mjs';

const execute = promisify(execFile);
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const api = resolve(root, 'apps/api'), web = resolve(root, 'apps/web');
const { Pool } = createRequire(resolve(api, 'package.json'))('pg');
const realm = 'accesslobby-first-party';
export const origin = 'http://localhost:3000', apiOrigin = 'http://localhost:3001';

/** Just enough SMTP to receive messages on this machine. Nothing is relayed. */
function mailbox() {
  const mails = [];
  const server = createMailServer(socket => {
    let received = '', message = false;
    socket.on('error', () => {}).write('220 journeys\r\n');
    socket.on('data', data => {
      received += data;
      for (;;) {
        const mark = message ? '\r\n.\r\n' : '\r\n', end = received.indexOf(mark);
        if (end < 0) return;
        const part = received.slice(0, end);
        received = received.slice(end + mark.length);
        if (message) mails.push(part.replaceAll('\r\n..', '\r\n.'));
        message = !message && /^DATA/i.test(part);
        socket.write(message ? '354 go\r\n' : /^QUIT/i.test(part) ? '221 bye\r\n' : '250 ok\r\n');
      }
    });
  });
  return { server, mails };
}

/** Answers TXT questions from `records` and says "no such name" to everything else. */
function dnsServer(records) {
  const socket = createSocket('udp4');
  socket.on('message', (query, from) => {
    const labels = [];
    let at = 12;
    while (query[at]) { labels.push(query.subarray(at + 1, at + 1 + query[at]).toString()); at += query[at] + 1; }
    const question = query.subarray(12, at + 5), value = records.get(labels.join('.').toLowerCase());
    const found = value !== undefined && query.readUInt16BE(at + 1) === 16;
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(found ? 0x8580 : 0x8583, 2); header.writeUInt16BE(1, 4); header.writeUInt16BE(found ? 1 : 0, 6);
    const answer = Buffer.alloc(12);
    if (found) {
      answer.writeUInt16BE(0xc00c, 0); answer.writeUInt16BE(16, 2); answer.writeUInt16BE(1, 4);
      answer.writeUInt32BE(0, 6); answer.writeUInt16BE(value.length + 1, 10);
    }
    socket.send(Buffer.concat([header, question, ...(found ? [answer, Buffer.from([value.length]), Buffer.from(value)] : [])]), from.port, from.address);
  });
  return socket;
}
const listening = (server, listen) => new Promise((done, reject) => { server.once('error', reject); listen(done); });

export async function startStack({ apiEnv = {} } = {}) {
  const base = process.env.IAM_SIGN_IN_SMOKE_BASE ?? 'http://localhost:8080';
  const adminUser = process.env.IAM_SIGN_IN_SMOKE_ADMIN_USERNAME, adminPassword = process.env.IAM_SIGN_IN_SMOKE_ADMIN_PASSWORD;
  if (process.env.CI !== 'true' && process.env.SIGNED_IN_JOURNEYS_LOCAL !== '1') {
    throw new Error('Run against a disposable engine only: set CI=true or SIGNED_IN_JOURNEYS_LOCAL=1');
  }
  if (!adminUser || !adminPassword || !process.env.TEST_DATABASE_URL) throw new Error('A disposable engine administrator and TEST_DATABASE_URL are required');
  const database = new URL(process.env.TEST_DATABASE_URL);
  if (new URL(base).hostname !== 'localhost') throw new Error('Use a loopback engine on http://localhost');
  if (!['127.0.0.1', 'localhost'].includes(database.hostname)) throw new Error('TEST_DATABASE_URL must be on this machine');
  // Where the engine reaches this machine; a container needs its host's address.
  const host = process.env.JOURNEYS_HOST_FROM_IAM ?? '127.0.0.1';
  const issuer = `${base}/realms/${realm}`;
  const schema = `aljourney_${randomBytes(8).toString('hex')}`, runtimeRole = `${schema}_api`;
  const private_ = mkdtempSync(join(tmpdir(), 'accesslobby-journeys-'));
  const owner = new Pool({ connectionString: database.href, max: 1 });
  database.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new Pool({ connectionString: database.href, max: 2 });
  const children = [], records = new Map(), { server: mail, mails } = mailbox(), dns = dnsServer(records);
  let schemaCreated = false, before, token, tokenUntil = 0;

  async function admin(path, method = 'GET', body) {
    if (Date.now() > tokenUntil) {
      const response = await fetch(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST',
        body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: adminUser, password: adminPassword }) });
      assert.equal(response.status, 200, 'administrator token');
      token = (await response.json()).access_token; tokenUntil = Date.now() + 30_000;
    }
    const response = await fetch(`${base}/admin/realms/${realm}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`admin ${method} ${path.split('?')[0].split('/')[1] ?? ''} returned ${response.status}`);
    return method === 'GET' ? response.json() : response;
  }
  async function reconcile(settings) {
    const env = { IAM_REALM: realm, IAM_ADMIN_USERNAME: adminUser, IAM_ADMIN_PASSWORD: adminPassword, ...settings };
    const script = resolve(root, 'infra/keycloak/reconcile-realm.sh');
    // The image has the engine's own admin tools; without Docker the engine is unpacked in /opt/keycloak.
    if (process.env.IAM_IMAGE) {
      await execute('docker', ['run', '--rm', '--network', 'host', '--user', '0', '-v', `${script}:/reconcile-realm.sh:ro`, '-v', `${private_}:${private_}:ro`,
        ...Object.keys(env).flatMap(name => ['-e', name]), '-e', 'IAM_INTERNAL_URL=http://127.0.0.1:8080',
        '--entrypoint', '/bin/bash', process.env.IAM_IMAGE, '/reconcile-realm.sh'], { env: { ...process.env, ...env }, timeout: 180_000 });
    } else {
      await execute('bash', [script], { env: { PATH: process.env.PATH, HOME: private_, ...env, IAM_INTERNAL_URL: base }, timeout: 180_000 });
    }
  }
  async function start(name, script, cwd, env, ready) {
    const child = spawn(process.execPath, [script], { cwd, env: { PATH: process.env.PATH, HOME: private_, TZ: 'UTC', NODE_ENV: 'production', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    child.log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { child.log = (child.log + data).slice(-20_000); });
    for (let attempt = 0; attempt < 300; attempt++) {
      if (child.exitCode !== null) throw new Error(`${name} stopped before it was ready: ${child.log.slice(-500)}`);
      if (!ready) return child;
      try { if ((await fetch(ready, { signal: AbortSignal.timeout(1000) })).ok) return child; } catch { /* starting */ }
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`${name} was not ready in time`);
  }
  async function stop() {
    const failures = await cleanupFixtureResources([
      ...children.map((child, index) => ({ name: `process ${index}`, run: () => stopOwnedFixtureProcess(child) })),
      { name: 'realm mail', run: async () => { if (before) await admin('', 'PUT', before); } },
      { name: 'mailbox', run: () => mail.close() }, { name: 'dns', run: () => dns.close() },
      { name: 'pool', run: () => pool.end() },
      { name: 'schema', run: async () => {
        if (!schemaCreated) return;
        await owner.query(`DROP SCHEMA ${schema} CASCADE`);
        await owner.query(`DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname='${runtimeRole}') THEN DROP OWNED BY ${runtimeRole}; DROP ROLE ${runtimeRole}; END IF; END $$`);
      } },
      { name: 'owner', run: () => owner.end() },
      { name: 'private files', run: () => rmSync(private_, { recursive: true, force: true }) },
    ]);
    if (failures.length) throw new Error(`Clean-up was incomplete: ${failures.map(item => item.name).join(', ')}`);
  }

  try {
    await listening(mail, done => mail.listen(0, done));
    await listening(dns, done => dns.bind(0, '127.0.0.1', done));
    await owner.query(`CREATE SCHEMA ${schema}`); schemaCreated = true;
    const secretFile = join(private_, 'worker-secret'), urlFile = join(private_, 'api-url');
    await execute(process.execPath, ['dist/migrate.js'], { cwd: api, env: { PATH: process.env.PATH, DATABASE_URL: database.href,
      RUNTIME_DATABASE_USER: runtimeRole, RUNTIME_DATABASE_URL_FILE: urlFile, ACTIVATION_WORKER_SECRET_FILE: secretFile } });
    const current = await admin('');
    before = { smtpServer: current.smtpServer ?? {} };
    await admin('', 'PUT', { smtpServer: { host, port: String(mail.address().port), from: 'journeys@example.test' } });
    // The settings job refuses email proof before the realm can send mail.
    await reconcile({ PUBLIC_REGISTRATION_ENABLED: 'true', IAM_VERIFY_EMAIL: 'true', IAM_RESET_PASSWORD_ENABLED: 'true',
      OPERATOR_MFA_REQUIRED: 'true', ACTIVATION_WORKER_SECRET_FILE: secretFile });
    const [client] = await admin('/clients?clientId=accesslobby-web');
    await admin(`/clients/${client.id}`, 'PUT', { ...client, attributes: { ...client.attributes, 'backchannel.logout.url': `http://${host}:3001/v1/backchannel-logout`,
      // Empty means the realm's own 15 minutes, also when an earlier run was stopped halfway.
      'access.token.lifespan': '' } });

    // The API and worker look up the domain proof with Node's own resolver, pointed at our server.
    const resolver = join(private_, 'resolver.mjs');
    writeFileSync(resolver, `import dns from 'node:dns'; dns.setServers(['127.0.0.1:${dns.address().port}']);\n`);
    const common = { NODE_OPTIONS: `--import=${resolver}`, DATABASE_URL_FILE: urlFile, OIDC_ISSUER: issuer };
    const apiChild = await start('API', resolve(api, 'dist/main.js'), api, { ...common, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web',
      PORT: '3001', OPERATOR_MFA_REQUIRED: 'true', PUBLIC_REGISTRATION_ENABLED: 'true', WEB_BASE_URL: origin, IAM_METRICS_URL: 'http://127.0.0.1:9/metrics', ...apiEnv }, `${apiOrigin}/health/ready`);
    const worker = await start('Activation worker', resolve(api, 'dist/activation-service.js'), api, { ...common, IAM_INTERNAL_URL: base, ACTIVATION_WORKER_SECRET_FILE: secretFile });
    const standalone = resolve(web, '.next/standalone/apps/web');
    cpSync(resolve(web, '.next/static'), resolve(standalone, '.next/static'), { recursive: true });
    cpSync(resolve(web, 'public'), resolve(standalone, 'public'), { recursive: true });
    const webChild = await start('Website', resolve(standalone, 'server.js'), root, { WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web',
      SESSION_SECRET: randomBytes(32).toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'true', HOSTNAME: '0.0.0.0', PORT: '3000' }, `${origin}/help`);
    /** The protected command an operator's first role comes from: nobody can give it to themselves on the website. */
    const grantRole = (personId, role) => execute(process.execPath, ['dist/manage-operator.js', personId, 'grant', role, 'journeys-local'],
      { cwd: api, env: { PATH: process.env.PATH, DATABASE_URL: database.href } });
    return { issuer, pool, admin, grantRole, mails, dnsRecords: records, stop, webClient: client.id, logs: { api: apiChild, worker, web: webChild } };
  } catch (error) { await stop().catch(() => {}); throw error; }
}
